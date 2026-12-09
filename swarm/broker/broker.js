// @ts-check
/**
 * The broker: owns the blackboard, the scheduler, the merge queue and the
 * built-in local node, for one repository. `swarm/cli.js broker` runs one
 * per repository; everything else talks to it over loopback HTTP.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gitOut } from '../git.js';
import { openStore } from '../store.js';
import { parsePlan } from '../plan.js';
import { createScheduler, newRunId, LOCAL_NODE_ID } from '../scheduler.js';
import { applyJobResult, retryEntity } from '../transitions.js';
import { ensureExchange, fetchBase, createRunRefs, syncBack, runBranch } from '../exchange.js';
import { createSemaphore } from '../semaphore.js';
import { createLocalClient } from '../client-local.js';
import { createNodeDaemon } from '../node/daemon.js';
import { createWorkspace, repoKeyFor } from '../node/workspace.js';
import { runJob } from '../node/jobs.js';
import { createIntegrator } from './integrator.js';
import { ensureSwarmDir, homeDir, packageVersion } from '../paths.js';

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

  const onChange = () => {
    daemon?.wake();
    void integrator
      .kick()
      .then(() => daemon?.wake())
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
      if (executing()) idleSince = now();
      else if (now() - idleSince > swarm.idleExitMinutes * 60_000) onIdle();
    } catch (error) {
      log(`tick: ${/** @type {Error} */ (error).message}`);
    }
  }, tickMs);
  timer.unref?.();

  /** @param {{ planPath: string }} o */
  const startRun = async ({ planPath }) => {
    const abs = path.resolve(repoRoot, planPath);
    const plan = parsePlan(fs.readFileSync(abs, 'utf8'));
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
    await createRunRefs({ exchange, runId, baseSha, epicSlug: 'main' });
    scheduler.createRun({ runId, planPath: rel, plan, baseSha });
    idleSince = now();
    onChange();
    log(`run ${runId} started from ${baseSha.slice(0, 10)}: ${plan.tasks.length} tasks`);
    return { runId, branch: runBranch(runId), tasks: plan.tasks.length, warnings };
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
      nodes: store.all('SELECT id, name, status, max_agent_jobs, last_seen_at FROM nodes'),
      activeJobs: daemon?.activeCount() ?? 0,
    }),
    /** @param {string} runId */
    pause: (runId) => scheduler.pauseRun(latest(runId)),
    /** @param {string} runId */
    resume: async (runId) => {
      await ensureNode();
      const ok = scheduler.resumeRun(latest(runId));
      onChange();
      return ok;
    },
    /** @param {string} runId */
    cancel: (runId) => scheduler.cancelRun(latest(runId)),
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
    /** Let the merge queue drain (tests). */
    settle: () => integrator.idle(),
    stop: async () => {
      clearInterval(timer);
      await daemon?.stop();
      await integrator.idle();
      store.close();
    },
  };
};
