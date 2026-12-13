// @ts-check
/**
 * The scheduler: runs, leases, claims, fencing and the reaper. Every
 * method is one synchronous SQLite transaction; the broker is the only caller.
 * What a run holds and what a finished job *means* are not decided here but
 * by the run's workflow pack (swarm/workflows.js).
 */
import path from 'node:path';
import crypto from 'node:crypto';
import { newId } from './ids.js';
import { newCredential, hashCredential } from './remote/tokens.js';
import { runBranch } from './exchange.js';
import { emit, setRun, getRun, readJob, checkBudget, budgetUse } from './records.js';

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
 * @param {{ store: import('./store.js').Store, workflow: import('./pack-api.js').WorkflowPack, now?: () => number, leaseMs: number, deadlinesMin: Record<string, number>, maxInfraRetries?: number, affinityMs?: number, applyResult?: (o: { store: any, at: number, job: any, result: any }) => void }} opts
 */
export const createScheduler = ({
  store,
  workflow,
  now = Date.now,
  leaseMs,
  deadlinesMin,
  maxInfraRetries = 3,
  affinityMs = 60_000,
  applyResult = workflow.applyResult,
}) => {
  /**
   * Create a run: its row here, the rest by the workflow (`initRun` gets
   * `runId`, `planPath`, `runSha` and every other field given, such as the
   * plan). `runSha` is the run branch's first commit: `baseSha`, or one the
   * workflow made on top of it.
   * @param {{
   *   runId?: string, planPath: string, baseSha: string, runSha?: string, baseRef?: string | null,
   *   budget?: { usd?: number | null, tokens?: number | null },
   *   options?: object,
   *   [field: string]: unknown,
   * }} o
   */
  const createRun = ({
    planPath,
    baseSha,
    runSha = baseSha,
    baseRef = null,
    budget = {},
    options = {},
    runId = newRunId(planPath),
    ...rest
  }) =>
    store.tx(() => {
      const at = now();
      store.run(
        `INSERT INTO runs (id, plan_path, base_sha, base_ref, run_branch, status, budget_json, options_json,
           workflow, workflow_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'EXECUTING', ?, ?, ?, ?, ?, ?)`,
        runId,
        planPath,
        baseSha,
        baseRef,
        runBranch(runId),
        JSON.stringify({ usd: budget.usd ?? null, tokens: budget.tokens ?? null }),
        JSON.stringify(options),
        workflow.id,
        workflow.version,
        at,
        at,
      );
      workflow.initRun(store, at, { ...rest, runId, planPath, runSha });
      // A zero budget pauses the run before anything is leased.
      checkBudget(store, at, runId);
      return runId;
    });

  /**
   * False when the node reports a different version of this broker's pack:
   * its job runner might not produce what this pack's transitions read. A
   * node that reports no pack version (a superswarm from before packs) is
   * trusted, as before.
   * @param {string} nodeId
   */
  const runsSamePack = (nodeId) => {
    const row = store.get('SELECT versions_json FROM nodes WHERE id = ?', nodeId);
    const theirs = row ? JSON.parse(row.versions_json)?.packs?.[workflow.id] : undefined;
    return theirs === undefined || theirs === workflow.version;
  };

  /**
   * Move every unfinished run of this pack that has nothing leased to the
   * pack version this broker runs, recording the change. A run with jobs out
   * moves at a later call, once they are back.
   */
  const adoptPackVersion = () =>
    store.tx(() => {
      const at = now();
      const runs = store.all(
        `SELECT id, workflow_version FROM runs r
         WHERE workflow = ? AND (workflow_version IS NULL OR workflow_version != ?)
           AND status NOT IN ('DONE', 'FAILED', 'CANCELLED')
           AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.run_id = r.id AND j.status = 'LEASED')`,
        workflow.id,
        workflow.version,
      );
      for (const run of runs) {
        setRun(store, at, run.id, { workflow_version: workflow.version });
        emit(store, at, run.id, 'RUN', run.id, 'WORKFLOW_UPDATED', {
          workflow: workflow.id,
          from: run.workflow_version,
          to: workflow.version,
        });
      }
      return runs.length;
    });

  /** @param {string} nodeId @param {number} capacity @returns {LeasedJob[]} */
  const lease = (nodeId, capacity) =>
    store.tx(() => {
      const at = now();
      // A poll is a sign of life even with nothing to lease.
      store.run('UPDATE nodes SET last_seen_at = ? WHERE id = ?', at, nodeId);
      if (capacity <= 0 || !runsSamePack(nodeId)) return [];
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
        if (workflow.claimConflict(store, job)) continue;
        const input = workflow.prepareLease(store, at, job, nodeId);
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
      workflow.onJobFailed(store, at, job, `infrastructure: ${reason} (${retries} attempts)`);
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

  /** Add a job's spend to its run. @param {any} job @param {string} nodeId @param {number} at @param {any} usage */
  const recordUsage = (job, nodeId, at, usage) => {
    const micros = Math.round((usage.costUsd ?? 0) * 1_000_000);
    const tokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
    store.run(
      `INSERT INTO usage (job_id, node_id, model, input_tokens, output_tokens, cost_micros, at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      job.id,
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
  };

  /**
   * Accept a job's result. `publish`, if given, runs inside the transaction
   * once the lease is confirmed and before anything is recorded: the remote
   * server creates the job's result ref there, so the ref exists only for a
   * result accepted under its lease. It must be synchronous; if it throws,
   * nothing is recorded.
   * @param {string} nodeId @param {string} jobId @param {number} epoch @param {any} result
   * @param {(job: any) => void} [publish]
   */
  const complete = (nodeId, jobId, epoch, result, publish) =>
    store.tx(() => {
      const at = now();
      const job = holdLease(nodeId, jobId, epoch);
      publish?.(job);
      store.run(
        "UPDATE jobs SET status = 'DONE', output_json = ?, result_ref = ?, updated_at = ? WHERE id = ?",
        JSON.stringify(result),
        result.ref ?? null,
        at,
        jobId,
      );
      const usage = result.usage;
      if (usage) recordUsage(job, nodeId, at, usage);
      emit(store, at, job.run_id, 'JOB', jobId, 'DONE', { outcome: result.outcome });
      applyResult({ store, at, job: { ...job, status: 'DONE' }, result });
      if (usage) checkBudget(store, at, job.run_id);
    });

  /** A node could not run the job (runner crash, setup failure): retry elsewhere or escalate. */
  const failJob = (
    /** @type {string} */ nodeId,
    /** @type {string} */ jobId,
    /** @type {number} */ epoch,
    /** @type {string} */ error,
    /** @type {any} */ usage = undefined,
  ) =>
    store.tx(() => {
      const at = now();
      const job = holdLease(nodeId, jobId, epoch);
      if (usage) recordUsage(job, nodeId, at, usage);
      infraRetry(job, at, `node reported: ${String(error).split('\n')[0].slice(0, 300)}`);
      if (usage) checkBudget(store, at, job.run_id);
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

  /**
   * Record an invite: a join token with this id may enroll `uses` nodes
   * until `expiresAt`.
   * @param {{ ttlMs: number, uses: number }} o
   */
  const createInvite = ({ ttlMs, uses }) =>
    store.tx(() => {
      const at = now();
      const id = newId('inv');
      store.run(
        'INSERT INTO invites (id, expires_at, max_uses, created_at) VALUES (?, ?, ?, ?)',
        id,
        at + ttlMs,
        uses,
        at,
      );
      return { id, expiresAt: at + ttlMs };
    });

  /**
   * Revoke one node row inside a transaction: its credential stops working
   * and the jobs it holds go back to the queue. Returns how many.
   * @param {any} node @param {number} at
   */
  const revokeRow = (node, at) => {
    store.run("UPDATE nodes SET status = 'REVOKED', credential_hash = NULL WHERE id = ?", node.id);
    const held = store.all(
      "SELECT * FROM jobs WHERE status = 'LEASED' AND lease_node = ?",
      node.id,
    );
    for (const row of held) infraRetry(readJob(row), at, `node ${node.name} was revoked`);
    return held.length;
  };

  /**
   * Enroll a remote node with a verified invite: one use of the invite,
   * a new node row, and a credential returned once and stored hashed.
   * With `replace`, an unrevoked node of the same name is revoked in the
   * same transaction (its jobs go back to the queue), which is how a node
   * joins again after the broker's certificate changed.
   * @param {{ inviteId: string, name: string, maxAgentJobs: number, maxVerify: number, versions: object, replace?: boolean }} o
   */
  const enrollNode = ({ inviteId, name, maxAgentJobs, maxVerify, versions, replace = false }) =>
    store.tx(() => {
      const at = now();
      const invite = store.get('SELECT * FROM invites WHERE id = ?', inviteId);
      if (!invite || invite.expires_at <= at)
        throw Object.assign(new Error('the join token has expired; ask for a new invite'), {
          status: 401,
        });
      if (invite.used >= invite.max_uses)
        throw Object.assign(new Error('the join token has been used up; ask for a new invite'), {
          status: 401,
        });
      if (!/^[\w.-]{1,64}$/.test(name))
        throw Object.assign(new Error(`node name "${name}" may use letters, digits, . _ and -`), {
          status: 400,
        });
      const same = store.all(
        "SELECT * FROM nodes WHERE name = ? AND status != 'REVOKED' AND is_local = 0",
        name,
      );
      if (same.length && !replace)
        throw Object.assign(
          new Error(
            `a node named ${name} has already joined; join again with --replace to take its place, or pick another --name`,
          ),
          { status: 409 },
        );
      for (const old of same) revokeRow(old, at);
      store.run('UPDATE invites SET used = used + 1 WHERE id = ?', inviteId);
      const id = newId('node');
      const credential = newCredential();
      store.run(
        `INSERT INTO nodes (id, name, is_local, trusted_integrator, max_agent_jobs, max_verify,
           versions_json, last_seen_at, status, credential_hash, joined_at)
         VALUES (?, ?, 0, 0, ?, ?, ?, ?, 'ONLINE', ?, ?)`,
        id,
        name,
        maxAgentJobs,
        maxVerify,
        JSON.stringify(versions ?? {}),
        at,
        hashCredential(credential),
        at,
      );
      return { nodeId: id, credential, replaced: same.map((n) => n.id) };
    });

  /**
   * The enrolled, unrevoked node an `Authorization: Bearer <id>.<credential>`
   * header names, or null.
   * @param {string | undefined} header
   */
  const authenticateNode = (header) => {
    const m = String(header ?? '').match(/^Bearer (node_[0-9a-f]+)\.([\w-]+)$/);
    if (!m) return null;
    const row = store.get(
      "SELECT * FROM nodes WHERE id = ? AND status != 'REVOKED' AND credential_hash IS NOT NULL",
      m[1],
    );
    if (!row) return null;
    const want = Buffer.from(row.credential_hash);
    const got = Buffer.from(hashCredential(m[2]));
    return want.length === got.length && crypto.timingSafeEqual(want, got) ? row : null;
  };

  /**
   * Revoke every remote node with this id or name: its credential stops
   * working at once and the jobs it holds go back to the queue.
   * @param {string} idOrName
   */
  const revokeNode = (idOrName) =>
    store.tx(() => {
      const at = now();
      const nodes = store.all(
        "SELECT * FROM nodes WHERE (id = ? OR name = ?) AND is_local = 0 AND status != 'REVOKED'",
        idOrName,
        idOrName,
      );
      let requeued = 0;
      for (const node of nodes) requeued += revokeRow(node, at);
      return { revoked: nodes.map((n) => n.name), requeued };
    });

  /** Every node, with `OFFLINE` for one not heard from in a lease period. */
  const listNodes = () => {
    const at = now();
    return store
      .all(
        `SELECT n.id, n.name, n.is_local, n.status, n.max_agent_jobs, n.versions_json, n.last_seen_at,
           n.joined_at, (SELECT COUNT(*) FROM jobs j WHERE j.status = 'LEASED' AND j.lease_node = n.id) AS leased
         FROM nodes n ORDER BY n.is_local DESC, n.name`,
      )
      .map(({ versions_json, ...n }) => ({
        ...n,
        versions: JSON.parse(versions_json),
        status:
          n.status === 'ONLINE' && !n.is_local && at - n.last_seen_at > leaseMs
            ? 'OFFLINE'
            : n.status,
      }));
  };

  const pauseRun = (/** @type {string} */ runId) =>
    store.tx(() => {
      const at = now();
      if (getRun(store, runId)?.status !== 'EXECUTING') return false;
      setRun(store, at, runId, { status: 'PAUSED', reason: 'paused by a human' });
      emit(store, at, runId, 'RUN', runId, 'PAUSED', { reason: 'paused by a human' });
      return true;
    });

  /**
   * Resume a paused run, first adding `addUsd`/`addTokens` to its budget.
   * Refuses while the run is still over budget. A running run only has its
   * budget raised (returns `'raised'`); a finished run is left alone.
   * @param {string} runId @param {{ addUsd?: number, addTokens?: number }} [raise]
   * @returns {boolean | 'raised'}
   */
  const resumeRun = (runId, { addUsd = 0, addTokens = 0 } = {}) =>
    store.tx(() => {
      const at = now();
      const run = getRun(store, runId);
      if (!run || ['DONE', 'FAILED', 'CANCELLED'].includes(run.status)) return false;
      const raising = Boolean(addUsd || addTokens);
      if (raising) {
        const budget = JSON.parse(run.budget_json);
        if (addUsd) budget.usd = (budget.usd ?? run.spent_micros / 1e6) + addUsd;
        if (addTokens) budget.tokens = (budget.tokens ?? run.spent_tokens) + addTokens;
        setRun(store, at, runId, { budget_json: JSON.stringify(budget) });
        emit(store, at, runId, 'RUN', runId, 'BUDGET_RAISED', { budget });
      }
      const used = budgetUse(getRun(store, runId));
      if (used && used.fraction < 0.8) setRun(store, at, runId, { budget_warned: 0 });
      if (run.status !== 'PAUSED') return raising ? 'raised' : false;
      if (used && used.fraction >= 1) {
        throw Object.assign(
          new Error(
            `run ${runId} is over budget (${used.label}); resume with --budget-usd +N or --budget-tokens +N`,
          ),
          { status: 409 },
        );
      }
      setRun(store, at, runId, { status: 'EXECUTING', reason: null });
      emit(store, at, runId, 'RUN', runId, 'RESUMED');
      workflow.afterResume(store, at, runId);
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
      workflow.cancelRun(store, at, runId);
      emit(store, at, runId, 'RUN', runId, 'CANCELLED');
      return true;
    });

  /** The ten newest runs, or just run `runId`, for `/swarm status`. @param {string} [runId] */
  const status = (runId) =>
    store
      .all(
        `SELECT id, plan_path, status, reason, run_branch, base_ref, budget_json, spent_micros, spent_tokens,
           created_at, updated_at
         FROM runs ${runId === undefined ? 'ORDER BY created_at DESC LIMIT 10' : 'WHERE id = ?'}`,
        ...(runId === undefined ? [] : [runId]),
      )
      .map((run) => {
        // The workflow's view (e.g. tasks and epics) first, so it cannot
        // overwrite the engine-owned run columns; the budget is parsed from
        // the stored row, and rulings, leased and events stay explicit last.
        // (The superagent pack's detail keys — tasks, epics, leased — do not
        // collide with the run columns.)
        const { leased, ...detail } = workflow.describeRun(store, run);
        return {
          ...detail,
          ...run,
          budget: JSON.parse(run.budget_json),
          rulings: store
            .all(
              "SELECT entity, entity_id, payload, at FROM events WHERE run_id = ? AND type = 'RULING' ORDER BY seq",
              run.id,
            )
            .map((e) => ({ ...e, payload: JSON.parse(e.payload) })),
          leased,
          events: store.all(
            'SELECT type, entity, entity_id, payload, at FROM events WHERE run_id = ? ORDER BY seq DESC LIMIT 15',
            run.id,
          ),
        };
      });

  return {
    createRun,
    adoptPackVersion,
    lease,
    heartbeat,
    complete,
    failJob,
    reap,
    recoverAfterRestart,
    registerNode,
    createInvite,
    enrollNode,
    authenticateNode,
    revokeNode,
    listNodes,
    pauseRun,
    resumeRun,
    cancelRun,
    status,
  };
};
