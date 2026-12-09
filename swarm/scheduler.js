// @ts-check
/**
 * The scheduler: runs, leases, write locks, fencing and the reaper. Every
 * method is one synchronous SQLite transaction; the broker is the only caller.
 * What a finished job *means* is not decided here but in `applyResult`
 * (swarm/transitions.js).
 */
import path from 'node:path';
import crypto from 'node:crypto';
import { globsOverlap } from '../core/ownership.js';
import { criticalPathLengths } from './plan.js';
import { newId } from './ids.js';
import { runBranch, epicBranch } from './exchange.js';
import {
  AGENT_FOR,
  WRITE_KINDS,
  UNMERGED_WORK,
  emit,
  insertJob,
  setTask,
  setRun,
  getTask,
  getEpic,
  getRun,
  readJob,
  escalateTask,
  escalateEpic,
  checkRunStall,
} from './records.js';

export const LOCAL_NODE_ID = 'local';

export class StaleLeaseError extends Error {
  /** @param {string} jobId @param {number} epoch */
  constructor(jobId, epoch) {
    super(`job ${jobId} lease epoch ${epoch} is no longer held`);
    this.name = 'StaleLeaseError';
    this.status = 409;
  }
}

/** A ref-safe run id from the plan's file name. */
export const newRunId = (/** @type {string} */ planPath) => {
  const slug =
    path
      .basename(planPath, '.md')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'run';
  return `${slug}-${crypto.randomBytes(3).toString('hex')}`;
};

/**
 * @typedef {{ id: string, epoch: number, kind: string, agent: string, runId: string, epicId: string | null, taskId: string | null, input: any, deadlineAt: number }} LeasedJob
 * @param {{ store: import('./store.js').Store, now?: () => number, leaseMs: number, deadlinesMin: Record<string, number>, maxInfraRetries?: number, affinityMs?: number, applyResult?: (o: { store: any, at: number, job: any, result: any }) => void }} opts
 */
export const createScheduler = ({
  store,
  now = Date.now,
  leaseMs,
  deadlinesMin,
  maxInfraRetries = 3,
  affinityMs = 60_000,
  applyResult = () => {},
}) => {
  /** @param {{ runId?: string, planPath: string, plan: import('./plan.js').Plan, baseSha: string }} o */
  const createRun = ({ planPath, plan, baseSha, runId = newRunId(planPath) }) =>
    store.tx(() => {
      const at = now();
      store.run(
        `INSERT INTO runs (id, plan_path, base_sha, run_branch, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'EXECUTING', ?, ?)`,
        runId,
        planPath,
        baseSha,
        runBranch(runId),
        at,
        at,
      );
      const epicId = newId('epic');
      store.run(
        `INSERT INTO epics (id, run_id, slug, title, branch, fork_sha, tip_sha, status, updated_at)
         VALUES (?, ?, 'main', ?, ?, ?, ?, 'EXECUTING', ?)`,
        epicId,
        runId,
        plan.title,
        epicBranch(runId, 'main'),
        baseSha,
        baseSha,
        at,
      );
      const lengths = criticalPathLengths(plan.tasks);
      /** @type {Map<number, string>} */
      const ids = new Map();
      for (const t of plan.tasks) {
        const id = newId('task');
        ids.set(t.n, id);
        store.run(
          `INSERT INTO tasks (id, run_id, epic_id, n, title, brief, write_globs, read_globs, verify_cmd, priority, status, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id,
          runId,
          epicId,
          t.n,
          t.title,
          t.brief,
          JSON.stringify(t.writeGlobs),
          JSON.stringify(t.readGlobs),
          t.verify,
          lengths.get(t.n) ?? 1,
          t.deps.length ? 'BLOCKED' : 'READY',
          at,
        );
      }
      for (const t of plan.tasks) {
        for (const d of t.deps)
          store.run('INSERT INTO task_deps VALUES (?, ?)', ids.get(t.n), ids.get(d));
      }
      for (const t of plan.tasks.filter((x) => !x.deps.length)) {
        insertJob(store, at, {
          runId,
          epicId,
          taskId: ids.get(t.n),
          kind: 'IMPLEMENT',
          agent: AGENT_FOR.IMPLEMENT,
          priority: lengths.get(t.n) ?? 1,
          input: {
            n: t.n,
            title: t.title,
            brief: t.brief,
            writeGlobs: t.writeGlobs,
            verify: t.verify,
          },
        });
      }
      emit(store, at, runId, 'RUN', runId, 'CREATED', { planPath, tasks: plan.tasks.length });
      return runId;
    });

  /** Write globs held by unmerged tasks (other than `exceptTaskId`) and running final fixes. */
  const heldLocks = (/** @type {string | null} */ exceptTaskId) => [
    ...store
      .all(
        `SELECT id, write_globs FROM tasks WHERE status IN (${UNMERGED_WORK.map(() => '?').join(', ')})`,
        ...UNMERGED_WORK,
      )
      .filter((row) => row.id !== exceptTaskId)
      .flatMap((row) => JSON.parse(row.write_globs)),
    ...store
      .all("SELECT input_json FROM jobs WHERE status = 'LEASED' AND kind = 'FINAL_FIX'")
      .flatMap((row) => JSON.parse(row.input_json).writeGlobs ?? []),
  ];

  /** @param {string} nodeId @param {number} capacity @returns {LeasedJob[]} */
  const lease = (nodeId, capacity) =>
    store.tx(() => {
      if (capacity <= 0) return [];
      const at = now();
      const rows = store.all(
        `SELECT j.* FROM jobs j JOIN runs r ON r.id = j.run_id
         WHERE j.status = 'READY' AND r.status = 'EXECUTING'
         ORDER BY j.priority DESC, j.created_at ASC, j.id ASC LIMIT 200`,
      );
      /** @type {LeasedJob[]} */
      const granted = [];
      for (const row of rows) {
        if (granted.length >= capacity) break;
        const job = readJob(row);
        const prefer = job.input.preferNode;
        if (prefer && prefer !== nodeId && at - job.created_at < affinityMs) continue;
        if (WRITE_KINDS.has(job.kind)) {
          const held = heldLocks(job.task_id);
          const globs = job.input.writeGlobs ?? [];
          if (globs.some((/** @type {string} */ g) => held.some((h) => globsOverlap(g, h))))
            continue;
        }
        let input = job.input;
        if (job.kind === 'IMPLEMENT') {
          const task = getTask(store, job.task_id);
          const fork = task.fork_sha ?? getEpic(store, job.epic_id).tip_sha;
          input = { ...input, startSha: fork, forkSha: fork };
          setTask(store, at, task.id, {
            status: 'IMPLEMENTING',
            fork_sha: fork,
            agent_node: nodeId,
          });
        }
        const epoch = job.lease_epoch + 1;
        const deadlineAt = at + (deadlinesMin[job.kind] ?? 45) * 60_000;
        store.run(
          `UPDATE jobs SET status = 'LEASED', lease_node = ?, lease_epoch = ?, lease_expires_at = ?,
             deadline_at = ?, input_json = ?, updated_at = ? WHERE id = ?`,
          nodeId,
          epoch,
          at + leaseMs,
          deadlineAt,
          JSON.stringify(input),
          at,
          job.id,
        );
        emit(store, at, job.run_id, 'JOB', job.id, 'LEASED', { nodeId, epoch, kind: job.kind });
        granted.push({
          id: job.id,
          epoch,
          kind: job.kind,
          agent: job.agent,
          runId: job.run_id,
          epicId: job.epic_id,
          taskId: job.task_id,
          input,
          deadlineAt,
        });
      }
      return granted;
    });

  /** @param {string} nodeId @param {{ id: string, epoch: number }[]} leases */
  const heartbeat = (nodeId, leases) =>
    store.tx(() => {
      const at = now();
      /** @type {string[]} */
      const renewed = [];
      /** @type {string[]} */
      const lost = [];
      for (const { id, epoch } of leases) {
        const r = store.run(
          `UPDATE jobs SET lease_expires_at = ?, updated_at = ?
           WHERE id = ? AND status = 'LEASED' AND lease_node = ? AND lease_epoch = ?`,
          at + leaseMs,
          at,
          id,
          nodeId,
          epoch,
        );
        (Number(r.changes) ? renewed : lost).push(id);
      }
      store.run('UPDATE nodes SET last_seen_at = ? WHERE id = ?', at, nodeId);
      return { renewed, lost };
    });

  /** The job row if `nodeId` still holds this lease epoch; otherwise StaleLeaseError. */
  const holdLease = (
    /** @type {string} */ nodeId,
    /** @type {string} */ jobId,
    /** @type {number} */ epoch,
  ) => {
    const row = store.get(
      "SELECT * FROM jobs WHERE id = ? AND status = 'LEASED' AND lease_node = ? AND lease_epoch = ?",
      jobId,
      nodeId,
      epoch,
    );
    if (!row) throw new StaleLeaseError(jobId, epoch);
    return readJob(row);
  };

  /** @param {any} job @param {number} at @param {string} reason */
  const infraRetry = (job, at, reason) => {
    const retries = job.infra_retries + 1;
    if (retries > maxInfraRetries) {
      store.run(
        "UPDATE jobs SET status = 'FAILED', infra_retries = ?, updated_at = ? WHERE id = ?",
        retries,
        at,
        job.id,
      );
      emit(store, at, job.run_id, 'JOB', job.id, 'FAILED', { reason });
      const why = `infrastructure: ${reason} (${retries} attempts)`;
      if (job.task_id) escalateTask(store, at, job.task_id, why);
      else if (job.epic_id) escalateEpic(store, at, job.epic_id, why);
      return;
    }
    store.run(
      `UPDATE jobs SET status = 'READY', lease_node = NULL, lease_expires_at = NULL, deadline_at = NULL,
         infra_retries = ?, updated_at = ? WHERE id = ?`,
      retries,
      at,
      job.id,
    );
    emit(store, at, job.run_id, 'JOB', job.id, 'REQUEUED', { reason, retries });
  };

  /** @param {string} nodeId @param {string} jobId @param {number} epoch @param {any} result */
  const complete = (nodeId, jobId, epoch, result) =>
    store.tx(() => {
      const at = now();
      const job = holdLease(nodeId, jobId, epoch);
      store.run(
        "UPDATE jobs SET status = 'DONE', output_json = ?, result_ref = ?, updated_at = ? WHERE id = ?",
        JSON.stringify(result),
        result.ref ?? null,
        at,
        jobId,
      );
      const usage = result.usage;
      if (usage) {
        const micros = Math.round((usage.costUsd ?? 0) * 1_000_000);
        const tokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
        store.run(
          `INSERT INTO usage (job_id, node_id, model, input_tokens, output_tokens, cost_micros, at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          jobId,
          nodeId,
          usage.model ?? 'unknown',
          usage.inputTokens ?? 0,
          usage.outputTokens ?? 0,
          micros,
          at,
        );
        store.run(
          'UPDATE runs SET spent_micros = spent_micros + ?, spent_tokens = spent_tokens + ? WHERE id = ?',
          micros,
          tokens,
          job.run_id,
        );
      }
      emit(store, at, job.run_id, 'JOB', jobId, 'DONE', { outcome: result.outcome });
      applyResult({ store, at, job: { ...job, status: 'DONE' }, result });
    });

  /** A node could not run the job (runner crash, setup failure): retry elsewhere or escalate. */
  const failJob = (
    /** @type {string} */ nodeId,
    /** @type {string} */ jobId,
    /** @type {number} */ epoch,
    /** @type {string} */ error,
  ) =>
    store.tx(() => {
      const at = now();
      const job = holdLease(nodeId, jobId, epoch);
      infraRetry(job, at, `node reported: ${String(error).split('\n')[0].slice(0, 300)}`);
    });

  /** Requeue jobs whose lease expired or whose deadline passed a lease period ago. */
  const reap = () =>
    store.tx(() => {
      const at = now();
      const rows = store.all(
        "SELECT * FROM jobs WHERE status = 'LEASED' AND (lease_expires_at < ? OR deadline_at < ?)",
        at,
        at - leaseMs,
      );
      for (const row of rows) {
        emit(store, at, row.run_id, 'JOB', row.id, 'LEASE_EXPIRED', { node: row.lease_node });
        infraRetry(
          readJob(row),
          at,
          row.lease_expires_at < at ? 'lease expired' : 'deadline passed',
        );
      }
      return rows.length;
    });

  /** The local node died with the broker; remote nodes get time to reconnect. */
  const recoverAfterRestart = (/** @type {number} */ graceMs) =>
    store.tx(() => {
      const at = now();
      const local = store.all(
        "SELECT * FROM jobs WHERE status = 'LEASED' AND lease_node = ?",
        LOCAL_NODE_ID,
      );
      for (const row of local) infraRetry(readJob(row), at, 'broker restarted');
      const extended = store.run(
        "UPDATE jobs SET lease_expires_at = ? WHERE status = 'LEASED' AND lease_node != ?",
        at + graceMs,
        LOCAL_NODE_ID,
      );
      return { requeued: local.length, extended: Number(extended.changes) };
    });

  /** @param {{ id?: string, name: string, isLocal: boolean, maxAgentJobs: number, maxVerify: number, versions: object }} info */
  const registerNode = ({ id = newId('node'), name, isLocal, maxAgentJobs, maxVerify, versions }) =>
    store.tx(() => {
      store.run(
        `INSERT INTO nodes (id, name, is_local, trusted_integrator, max_agent_jobs, max_verify, versions_json, last_seen_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ONLINE')
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, max_agent_jobs = excluded.max_agent_jobs,
           max_verify = excluded.max_verify, versions_json = excluded.versions_json,
           last_seen_at = excluded.last_seen_at, status = 'ONLINE'`,
        id,
        name,
        isLocal ? 1 : 0,
        isLocal ? 1 : 0,
        maxAgentJobs,
        maxVerify,
        JSON.stringify(versions ?? {}),
        now(),
      );
      return id;
    });

  const pauseRun = (/** @type {string} */ runId) =>
    store.tx(() => {
      const at = now();
      if (getRun(store, runId)?.status !== 'EXECUTING') return false;
      setRun(store, at, runId, { status: 'PAUSED', reason: 'paused by a human' });
      emit(store, at, runId, 'RUN', runId, 'PAUSED', { reason: 'paused by a human' });
      return true;
    });

  const resumeRun = (/** @type {string} */ runId) =>
    store.tx(() => {
      const at = now();
      if (getRun(store, runId)?.status !== 'PAUSED') return false;
      setRun(store, at, runId, { status: 'EXECUTING', reason: null });
      emit(store, at, runId, 'RUN', runId, 'RESUMED');
      checkRunStall(store, at, runId);
      return true;
    });

  const cancelRun = (/** @type {string} */ runId) =>
    store.tx(() => {
      const at = now();
      const run = getRun(store, runId);
      if (!run || ['DONE', 'CANCELLED'].includes(run.status)) return false;
      setRun(store, at, runId, { status: 'CANCELLED', reason: 'cancelled by a human' });
      store.run(
        `UPDATE jobs SET status = 'CANCELLED', updated_at = ?
         WHERE run_id = ? AND status IN ('BLOCKED', 'READY', 'LEASED')`,
        at,
        runId,
      );
      store.run(
        "UPDATE tasks SET status = 'CANCELLED', updated_at = ? WHERE run_id = ? AND status != 'MERGED'",
        at,
        runId,
      );
      store.run(
        "UPDATE epics SET status = 'ABORTED', updated_at = ? WHERE run_id = ? AND status != 'INTEGRATED'",
        at,
        runId,
      );
      emit(store, at, runId, 'RUN', runId, 'CANCELLED');
      return true;
    });

  /** A snapshot of the ten most recent runs, for `/swarm status`. */
  const status = () =>
    store
      .all(
        `SELECT id, plan_path, status, reason, run_branch, spent_micros, spent_tokens, created_at, updated_at
         FROM runs ORDER BY created_at DESC LIMIT 10`,
      )
      .map((run) => ({
        ...run,
        tasks: store.all(
          'SELECT id, n, title, status, reason, fix_round FROM tasks WHERE run_id = ? ORDER BY n',
          run.id,
        ),
        epics: store.all('SELECT id, slug, status, reason FROM epics WHERE run_id = ?', run.id),
        leased: store.all(
          `SELECT j.id, j.kind, j.lease_node, j.lease_epoch, j.updated_at, t.n
           FROM jobs j LEFT JOIN tasks t ON t.id = j.task_id
           WHERE j.run_id = ? AND j.status = 'LEASED' ORDER BY j.updated_at`,
          run.id,
        ),
        events: store.all(
          'SELECT type, entity, entity_id, payload, at FROM events WHERE run_id = ? ORDER BY seq DESC LIMIT 15',
          run.id,
        ),
      }));

  return {
    createRun,
    lease,
    heartbeat,
    complete,
    failJob,
    reap,
    recoverAfterRestart,
    registerNode,
    pauseRun,
    resumeRun,
    cancelRun,
    status,
  };
};
