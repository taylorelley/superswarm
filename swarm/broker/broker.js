// @ts-check
/**
 * The broker: owns the blackboard, the scheduler, the workflow's merge
 * queue and the built-in local node, for one repository. `swarm/cli.js
 * broker` runs one per repository; everything else talks to it over
 * loopback HTTP. What a run means comes from its workflow pack.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, gitOut } from '../git.js';
import { openStore } from '../store.js';
import { writePanelSnapshot, PANEL_VERSION } from '../panel.js';
import { createScheduler, newRunId, LOCAL_NODE_ID } from '../scheduler.js';
import { loadWorkflow } from '../workflows.js';
import { withPackDefaults } from '../config.js';
import { ensureExchange, fetchBase, syncBack, runBranch } from '../exchange.js';
import { createSemaphore } from '../semaphore.js';
import { createLocalClient } from '../client-local.js';
import { createNodeDaemon } from '../node/daemon.js';
import { createWorkspace, repoKeyFor } from '../node/workspace.js';
import { ensureSwarmDir, homeDir, packageVersion } from '../paths.js';
import { startRemoteServer } from '../remote/server.js';
import { ensureCert } from '../remote/tls.js';
import { ensureSecret, signToken } from '../remote/tokens.js';
import { DEFAULT_PORT } from '../remote/protocol.js';

/** This machine's first non-loopback IPv4 address, or 127.0.0.1. */
export const defaultHost = () => {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return '127.0.0.1';
};

/**
 * Remove `*.lock` files a killed git process left in a repository's
 * metadata. Only safe while nothing else uses the repository: the broker
 * calls it at startup, holding the broker lock.
 * @param {string} gitDir
 */
export const clearStaleGitLocks = (gitDir) => {
  if (!fs.existsSync(gitDir)) return 0;
  let removed = 0;
  /** @param {string} dir @param {number} depth */
  const walk = (dir, depth) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'objects' && depth < 8) walk(full, depth + 1);
      } else if (entry.name.endsWith('.lock')) {
        fs.rmSync(full, { force: true });
        removed += 1;
      }
    }
  };
  walk(gitDir, 0);
  return removed;
};

/**
 * @param {{
 *   repoRoot: string,
 *   settings: any,
 *   runnerFactory: (swarm: any) => { run: (req: any) => Promise<any> },
 *   workflow?: import('../pack-api.js').WorkflowPack,
 *   log?: (msg: string) => void,
 *   now?: () => number,
 *   tickMs?: number,
 *   onIdle?: () => void,
 * }} o
 */
export const createBroker = async ({
  repoRoot,
  settings,
  runnerFactory,
  workflow: given,
  log = () => {},
  now = Date.now,
  tickMs = 5000,
  onIdle = () => {},
}) => {
  const workflow = given ?? (await loadWorkflow(settings.swarm, repoRoot));
  const swarm = withPackDefaults(settings.swarm, workflow);
  const swarmDir = ensureSwarmDir(repoRoot);
  const store = openStore(path.join(swarmDir, 'swarm.db'));
  const scheduler = createScheduler({
    store,
    workflow,
    now,
    leaseMs: swarm.leaseMs,
    deadlinesMin: swarm.deadlines,
  });
  const recovered = scheduler.recoverAfterRestart(swarm.restartGraceMs);
  const adopted = scheduler.adoptPackVersion();
  if (adopted) log(`${adopted} run(s) moved to workflow pack ${workflow.id} ${workflow.version}`);
  if (recovered.requeued) log(`requeued ${recovered.requeued} job(s) the last broker left running`);

  const exchange = await ensureExchange({ repoRoot, swarmDir });
  const home = homeDir(swarm);
  const workspace = createWorkspace({
    home,
    originUrl: `file://${exchange}`,
    repoKey: repoKeyFor(exchange),
  });
  const stale = clearStaleGitLocks(exchange) + clearStaleGitLocks(workspace.cachePath);
  if (stale) log(`removed ${stale} stale git lock file(s) left by an earlier broker`);
  const setupCacheRoot = path.join(home, 'setup-cache');
  const maxVerify = swarm.maxVerify ?? Math.max(1, Math.floor(os.availableParallelism() / 2));
  const verifySem = createSemaphore(maxVerify);

  /** @type {ReturnType<typeof createNodeDaemon> | null} */
  let daemon = null;

  const integrator = workflow.createIntegrator({
    store,
    exchange,
    swarmDir,
    settings: swarm,
    verifySem,
    setupCacheRoot,
    now,
    log,
    onRunBranch: (runId) => syncBack({ repoRoot, exchange, runId }),
    onRunDone: (runId) =>
      log(`run ${runId} is done: branch ${runBranch(runId)} is in your repository`),
  });

  const writePanel = () => {
    const [latestRun] = scheduler.status();
    if (latestRun)
      writePanelSnapshot(swarmDir, workflow.panelSnapshot(latestRun, now(), PANEL_VERSION));
  };

  const onChange = () => {
    writePanel();
    daemon?.wake();
    void integrator
      .kick()
      .then(() => {
        writePanel();
        daemon?.wake();
      })
      .catch((error) => log(`merge queue: ${error.message}`));
  };

  const ensureNode = async () => {
    if (daemon) return;
    const runner = runnerFactory(swarm);
    const prefix = settings.agents?.prefix ?? '';
    const ctx = {
      runner,
      workspace,
      settings: swarm,
      verifySem,
      agentName: (/** @type {string} */ key) => `${prefix}${key}`,
      setupCacheRoot,
    };
    daemon = createNodeDaemon({
      client: createLocalClient({ scheduler, onChange }),
      info: {
        id: LOCAL_NODE_ID,
        name: os.hostname(),
        isLocal: true,
        maxAgentJobs: swarm.maxAgentJobs,
        maxVerify,
        versions: {
          superswarm: packageVersion(),
          node: process.version,
          packs: { [workflow.id]: workflow.version },
        },
      },
      maxAgentJobs: swarm.maxAgentJobs,
      heartbeatMs: swarm.heartbeatMs,
      execute: (job, signal) => workflow.runJob(job, ctx, signal),
      log,
    });
    await daemon.start();
  };

  /**
   * Why remote nodes must be refused, or null when they may join. A pack
   * configured by module path (`swarm.packs.<id>`) exists only on this
   * machine, and the broker sends a node only the pack's id: the node
   * would run a different pack it finds by id alone (whose version may
   * even match while its code does not), or fail outright. Fail closed
   * instead. The check is on the configured string — the same test
   * `findPack` makes first — so it holds even when the pack was injected
   * programmatically. A pack found by id in the usual places needs no
   * refusal: the node reports its version at register and leases only
   * to a node running the same one (scheduler `runsSamePack`).
   * @returns {string | null}
   */
  const remoteRefusal = () =>
    typeof swarm.packs?.[workflow.id] === 'string'
      ? `remote nodes cannot run workflow pack "${workflow.id}": it is configured by module path in swarm.packs.${workflow.id} on the broker, which a remote node cannot load. Remove swarm.packs.${workflow.id} so the pack is found by id on both machines, and ensure nodes run the same pack version.`
      : null;

  /** Refuse to listen for remote nodes (403) when `remoteRefusal` says why. */
  const refuseRemote = () => {
    const why = remoteRefusal();
    if (why) throw Object.assign(new Error(why), { status: 403 });
  };

  /** The job settings a remote node gets at register: the repository's, not its own. */
  const jobSettings = () => ({
    workflow: workflow.id,
    workflowVersion: workflow.version,
    verify: swarm.verify,
    setup: swarm.setup,
    setupCache: swarm.setupCache,
    setupKeyFiles: swarm.setupKeyFiles,
    protected: swarm.protected,
    maxChangedFiles: swarm.maxChangedFiles,
    gateRetries: swarm.gateRetries,
    planRounds: swarm.planRounds,
    agentsPrefix: settings.agents?.prefix ?? '',
    heartbeatMs: swarm.heartbeatMs,
  });

  const remoteFile = path.join(swarmDir, 'remote.json');
  /** @type {{ host: string, port: number, close: () => Promise<void>, fingerprint: string } | null} */
  let remote = null;
  /** Listen for remote nodes on `host:port`, replacing any earlier listener. @param {string} host @param {number} port */
  const listenRemote = async (host, port) => {
    refuseRemote();
    if (remote && remote.host === host && remote.port === port) return remote;
    const tlsFiles = ensureCert(swarmDir, [host]);
    if (tlsFiles.created && remote)
      log('the broker certificate changed (new host): nodes that joined before must join again');
    await remote?.close();
    remote = null;
    const started = await startRemoteServer({
      scheduler,
      store,
      exchange,
      swarmDir,
      cert: tlsFiles.cert,
      key: tlsFiles.key,
      secret: ensureSecret(swarmDir),
      host,
      port,
      version: packageVersion(),
      jobSettings,
      remoteRefusal,
      onChange: () => onChange(),
      log,
      now,
    });
    remote = { host, port: started.port, close: started.close, fingerprint: tlsFiles.fingerprint };
    fs.writeFileSync(`${remoteFile}.tmp`, JSON.stringify({ host, port: started.port }));
    fs.renameSync(`${remoteFile}.tmp`, remoteFile);
    log(`listening for remote nodes on https://${host}:${started.port}`);
    return remote;
  };
  /** The saved node address, or null when absent or unreadable. */
  const savedRemote = () => {
    try {
      const saved = JSON.parse(fs.readFileSync(remoteFile, 'utf8'));
      return typeof saved?.host === 'string' && Number.isInteger(saved.port) ? saved : null;
    } catch (error) {
      if (/** @type {any} */ (error).code !== 'ENOENT')
        log(`ignoring an unreadable ${remoteFile}: ${/** @type {any} */ (error).message}`);
      return null;
    }
  };
  const saved0 = savedRemote();
  if (saved0)
    await listenRemote(saved0.host, saved0.port).catch((error) =>
      log(`not listening for remote nodes: ${error.message}`),
    );

  /**
   * A join token for remote nodes, listening first if needed.
   * @param {{ host?: string | null, port?: number | null, ttlMs?: number, uses?: number }} o
   */
  const invite = async ({ host, port, ttlMs = 24 * 3_600_000, uses = 1 }) => {
    checkAmounts({ ttlMs, uses }, '');
    if (!Number.isInteger(uses) || uses < 1)
      throw Object.assign(new Error('uses must be a whole number of at least 1'), { status: 400 });
    const saved = remote ?? savedRemote();
    const r = await listenRemote(
      host || saved?.host || defaultHost(),
      port ?? saved?.port ?? DEFAULT_PORT,
    );
    const { id, expiresAt } = scheduler.createInvite({ ttlMs, uses });
    const url = `https://${r.host.includes(':') ? `[${r.host}]` : r.host}:${r.port}`;
    const token = signToken(ensureSecret(swarmDir), {
      v: 1,
      id,
      url,
      fp: r.fingerprint,
      exp: expiresAt,
    });
    return {
      url,
      fingerprint: r.fingerprint,
      expiresAt,
      uses,
      token,
      command: `npx github:taylorelley/superswarm join ${url} --token ${token}`,
    };
  };

  const executing = () =>
    store.get("SELECT COUNT(*) AS c FROM runs WHERE status = 'EXECUTING'").c > 0;

  if (store.get("SELECT COUNT(*) AS c FROM runs WHERE status IN ('EXECUTING', 'PAUSED')").c > 0) {
    await ensureNode().catch((error) => log(`local node not started: ${error.message}`));
    onChange();
  }

  let idleSince = now();
  const timer = setInterval(() => {
    try {
      if (scheduler.reap() + scheduler.adoptPackVersion() > 0) onChange();
      else void integrator.kick().catch((error) => log(`merge queue: ${error.message}`));
      writePanel();
      if (executing()) idleSince = now();
      else if (now() - idleSince > swarm.idleExitMinutes * 60_000) onIdle();
    } catch (error) {
      log(`tick: ${/** @type {Error} */ (error).message}`);
    }
  }, tickMs);
  timer.unref?.();

  /**
   * A plan path, resolved and confined to the repository.
   * @param {string} p
   */
  const insideRepo = (p) => {
    const outside = (/** @type {string} */ root, /** @type {string} */ target) => {
      const rel = path.relative(root, target);
      return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
    };
    const refuse = () =>
      Object.assign(new Error(`plan path ${p} must be inside the repository`), { status: 400 });
    const abs = path.resolve(repoRoot, p);
    if (path.isAbsolute(p) || outside(repoRoot, abs)) throw refuse();
    // A symlink inside the repository must not lead out of it.
    if (fs.existsSync(abs) && outside(fs.realpathSync(repoRoot), fs.realpathSync(abs)))
      throw refuse();
    return abs;
  };

  /**
   * Every amount is absent, null, or a finite number of at least zero.
   * @param {Record<string, unknown>} amounts
   */
  const checkAmounts = (amounts, label = 'budget ') => {
    for (const [name, v] of Object.entries(amounts)) {
      if (v === undefined || v === null) continue;
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
        throw Object.assign(new Error(`${label}${name} must be a number of at least 0`), {
          status: 400,
        });
      }
    }
  };

  /** @param {{ planPath: string, budget?: { usd?: number | null, tokens?: number | null } }} o */
  const startRun = async ({ planPath, budget = {} }) => {
    // A cap that is not a number would leave the run silently uncapped: fail closed.
    checkAmounts({ usd: swarm.budget?.usd, tokens: swarm.budget?.tokens }, 'swarm.budget.');
    checkAmounts({ usd: budget?.usd, tokens: budget?.tokens });
    const abs = insideRepo(planPath);
    const plan = workflow.readPlan(abs, { insideRepo });
    const rel = path.relative(repoRoot, abs);
    await ensureNode();
    /** @type {string[]} */
    const warnings = [];
    if (await gitOut(repoRoot, ['status', '--porcelain', '--untracked-files=no'])) {
      warnings.push(
        'You have uncommitted changes. The run starts from your last commit and does not see them.',
      );
    }
    const runId = newRunId(rel);
    const baseSha = await fetchBase({ exchange, repoRoot, runId });
    const { runSha, init, summary } = await workflow.prepareRun({ exchange, runId, baseSha, plan });
    const baseRef =
      (
        await git(repoRoot, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFail: true })
      ).stdout.trim() || null;
    scheduler.createRun({
      ...init,
      runId,
      planPath: rel,
      baseSha,
      runSha,
      baseRef,
      budget: {
        usd: budget.usd ?? swarm.budget?.usd ?? null,
        tokens: budget.tokens ?? swarm.budget?.tokens ?? null,
      },
      options: workflow.runOptions(swarm),
    });
    idleSince = now();
    onChange();
    log(`run ${runId} started from ${baseSha.slice(0, 10)}: ${workflow.describeStart(summary)}`);
    return { ...summary, runId, branch: runBranch(runId), warnings };
  };

  /** @param {string} runId */
  const latest = (runId) =>
    runId === 'latest'
      ? store.get('SELECT id FROM runs ORDER BY created_at DESC LIMIT 1')?.id
      : runId;

  return {
    workflow,
    startRun,
    status: () => ({
      runs: scheduler.status(),
      nodes: scheduler.listNodes(),
      activeJobs: daemon?.activeCount() ?? 0,
    }),
    /** One run's status, however old. @param {string} runId */
    run: (runId) => {
      const r = scheduler.status(latest(runId))[0];
      if (!r) throw Object.assign(new Error(`no run ${runId}`), { status: 404 });
      return r;
    },
    /** @param {string} runId */
    pause: (runId) => scheduler.pauseRun(latest(runId)),
    /** @param {string} runId @param {{ addUsd?: number, addTokens?: number }} [raise] */
    resume: async (runId, raise = {}) => {
      checkAmounts({ addUsd: raise.addUsd, addTokens: raise.addTokens });
      await ensureNode();
      const ok = scheduler.resumeRun(latest(runId), raise);
      onChange();
      return ok;
    },
    /** @param {string} runId */
    cancel: async (runId) => {
      // Resolve "latest" now: a run started while this waits is not the target.
      const id = latest(runId);
      // Never between the merge queue moving a run's refs and recording it,
      // and never just before a publish starts: whenIdle cancels in the same
      // tick it finds no publish in flight, and a publish that starts after
      // that sees the run cancelled and moves nothing.
      return integrator.whenIdle(() => scheduler.cancelRun(id));
    },
    /** @param {string} id a task or epic id */
    retry: async (id) => {
      await ensureNode();
      const r = workflow.retry(store, now(), id);
      onChange();
      return r;
    },
    /** Copy the run branch into the repository now, finished or not. @param {string} runId */
    sync: async (runId) => {
      const id = latest(runId);
      await syncBack({ repoRoot, exchange, runId: id });
      return { branch: runBranch(id) };
    },
    /** The workflow's stack of branches for a run (one per integrated epic). @param {string} runId */
    stack: async (runId) =>
      workflow.stack({ store, repoRoot, exchange, runId: latest(runId) ?? runId }),
    invite,
    nodes: () => scheduler.listNodes(),
    /** @param {string} idOrName */
    revoke: (idOrName) => {
      const r = scheduler.revokeNode(idOrName);
      if (!r.revoked.length)
        throw Object.assign(new Error(`no remote node ${idOrName} to revoke`), { status: 404 });
      onChange();
      return r;
    },
    /** Where remote nodes connect, or null before the first invite. */
    remote: () =>
      remote ? { host: remote.host, port: remote.port, fingerprint: remote.fingerprint } : null,
    /** Let the merge queue drain (tests). */
    settle: () => integrator.idle(),
    stop: async () => {
      clearInterval(timer);
      await remote?.close();
      await daemon?.stop();
      await integrator.idle();
      store.close();
    },
  };
};
