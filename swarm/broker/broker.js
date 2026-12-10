// @ts-check
/**
 * The broker: owns the blackboard, the scheduler, the merge queue and the
 * built-in local node, for one repository. `swarm/cli.js broker` runs one
 * per repository; everything else talks to it over loopback HTTP.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, gitOut } from '../git.js';
import { openStore } from '../store.js';
import { parsePlan } from '../plan.js';
import { isRunPlan, parseRunPlan, flatRunPlan, checkEpicPlan } from '../run-plan.js';
import { panelSnapshot, writePanelSnapshot } from '../panel.js';
import { createScheduler, newRunId, LOCAL_NODE_ID } from '../scheduler.js';
import { applyJobResult, retryEntity } from '../transitions.js';
import {
  ensureExchange,
  fetchBase,
  createRunRefs,
  commitFiles,
  syncBack,
  runBranch,
  stackBranch,
  publishStack,
} from '../exchange.js';
import { createSemaphore } from '../semaphore.js';
import { createLocalClient } from '../client-local.js';
import { createNodeDaemon } from '../node/daemon.js';
import { createWorkspace, repoKeyFor } from '../node/workspace.js';
import { runJob } from '../node/jobs.js';
import { createIntegrator } from './integrator.js';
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
  log = () => {},
  now = Date.now,
  tickMs = 5000,
  onIdle = () => {},
}) => {
  const swarm = settings.swarm;
  const swarmDir = ensureSwarmDir(repoRoot);
  const store = openStore(path.join(swarmDir, 'swarm.db'));
  const scheduler = createScheduler({
    store,
    now,
    leaseMs: swarm.leaseMs,
    deadlinesMin: swarm.deadlines,
    applyResult: applyJobResult,
  });
  const recovered = scheduler.recoverAfterRestart(swarm.restartGraceMs);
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

  const integrator = createIntegrator({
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
    if (latestRun) writePanelSnapshot(swarmDir, panelSnapshot(latestRun, now()));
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
        versions: { superswarm: packageVersion(), node: process.version },
      },
      maxAgentJobs: swarm.maxAgentJobs,
      heartbeatMs: swarm.heartbeatMs,
      execute: (job, signal) => runJob(job, ctx, signal),
      log,
    });
    await daemon.start();
  };

  /** The job settings a remote node gets at register: the repository's, not its own. */
  const jobSettings = () => ({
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
      if (scheduler.reap() > 0) onChange();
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

  /**
   * Read a plan: a run plan of epics (with any task plans it names), or a
   * flat plan, which runs as one epic.
   * @param {string} abs
   */
  const readPlan = (abs) => {
    const text = fs.readFileSync(abs, 'utf8');
    if (!isRunPlan(text)) {
      const plan = parsePlan(text);
      return { runPlan: flatRunPlan(plan), epicPlans: { main: plan }, flat: true };
    }
    const runPlan = parseRunPlan(text);
    /** @type {Record<string, import('../plan.js').Plan>} */
    const epicPlans = {};
    const contracts = runPlan.contracts.map((c) => c.path);
    for (const e of runPlan.epics) {
      if (!e.planPath) continue;
      const plan = parsePlan(fs.readFileSync(insideRepo(e.planPath), 'utf8'));
      const problems = checkEpicPlan(plan, { writeGlobs: e.writeGlobs, contracts });
      if (problems.length)
        throw new Error(`epic ${e.slug} (${e.planPath}): ${problems.join('; ')}`);
      epicPlans[e.slug] = plan;
    }
    return { runPlan, epicPlans, flat: false };
  };

  /** @param {{ planPath: string, budget?: { usd?: number | null, tokens?: number | null } }} o */
  const startRun = async ({ planPath, budget = {} }) => {
    // A cap that is not a number would leave the run silently uncapped: fail closed.
    checkAmounts({ usd: swarm.budget?.usd, tokens: swarm.budget?.tokens }, 'swarm.budget.');
    checkAmounts({ usd: budget?.usd, tokens: budget?.tokens });
    const abs = insideRepo(planPath);
    const { runPlan, epicPlans, flat } = readPlan(abs);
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
    const runSha = runPlan.contracts.length
      ? await commitFiles({
          repo: exchange,
          parent: baseSha,
          files: runPlan.contracts,
          message: `superswarm: contracts for ${runId}`,
        })
      : baseSha;
    await createRunRefs({ exchange, runId, baseSha, runSha, epicSlug: flat ? 'main' : null });
    const baseRef =
      (
        await git(repoRoot, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFail: true })
      ).stdout.trim() || null;
    scheduler.createRun({
      runId,
      planPath: rel,
      runPlan,
      epicPlans,
      baseSha,
      runSha,
      baseRef,
      budget: {
        usd: budget.usd ?? swarm.budget?.usd ?? null,
        tokens: budget.tokens ?? swarm.budget?.tokens ?? null,
      },
      options: {
        adjudicate: swarm.adjudicate !== false,
        maxAdjudications: swarm.maxAdjudications ?? 2,
      },
    });
    idleSince = now();
    onChange();
    const tasks = Object.values(epicPlans).reduce((n, p) => n + p.tasks.length, 0);
    log(
      `run ${runId} started from ${baseSha.slice(0, 10)}: ${runPlan.epics.length} epic(s), ${tasks} task(s) planned`,
    );
    return {
      runId,
      branch: runBranch(runId),
      epics: runPlan.epics.length,
      tasks,
      contracts: runPlan.contracts.length,
      warnings,
    };
  };

  /** @param {string} runId */
  const latest = (runId) =>
    runId === 'latest'
      ? store.get('SELECT id FROM runs ORDER BY created_at DESC LIMIT 1')?.id
      : runId;

  return {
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
      const r = retryEntity(store, now(), id);
      onChange();
      return r;
    },
    /** Copy the run branch into the repository now, finished or not. @param {string} runId */
    sync: async (runId) => {
      const id = latest(runId);
      await syncBack({ repoRoot, exchange, runId: id });
      return { branch: runBranch(id) };
    },
    /**
     * One branch per integrated epic, in the order they reached the run
     * branch, each at the run-branch commit that merged it: a stack of
     * PRs whose diffs are one epic each. Copied into the repository.
     * @param {string} runId
     */
    stack: async (runId) => {
      const id = latest(runId);
      const run = store.get('SELECT * FROM runs WHERE id = ?', id);
      if (!run) throw new Error(`no run ${runId}`);
      const integrated = store.all(
        `SELECT slug, title, run_sha FROM epics WHERE run_id = ? AND status = 'INTEGRATED'
         ORDER BY integrated_at, id`,
        id,
      );
      if (!integrated.length) throw new Error(`no epic of run ${id} has been integrated yet`);
      /** @type {{ branch: string, slug: string, title: string, sha: string }[]} */
      const layers = [];
      for (const e of integrated) {
        if (layers.at(-1)?.sha === e.run_sha) continue;
        layers.push({
          branch: stackBranch(id, layers.length + 1, e.slug),
          slug: e.slug,
          title: e.title,
          sha: e.run_sha,
        });
      }
      await publishStack({ repoRoot, exchange, runId: id, layers });
      return { runId: id, status: run.status, base: run.base_ref ?? run.base_sha, layers };
    },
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
