// @ts-check
/**
 * Row helpers shared by the scheduler and the transitions. Every function
 * here runs inside a caller's `store.tx` and never opens one itself.
 */
import { newId } from './ids.js';

/** @typedef {import('./store.js').Store} Store */

export const AGENT_FOR = {
  IMPLEMENT: 'implementer',
  FIX: 'implementer',
  FIX_DEEP: 'implementer-deep',
  REVIEW: 'task-reviewer',
  RE_REVIEW: 're-reviewer',
  FINAL_REVIEW: 'code-reviewer',
  FINAL_RE_REVIEW: 're-reviewer',
  FINAL_FIX: 'implementer-deep',
  // The lead and the architect are judgment roles with no edit tool: they
  // answer in a block the node parses. Both use the roster's oracle until a
  // separate lead slot is worth its configuration (see docs/swarm.md).
  PLAN_EPIC: 'oracle',
  PLAN_REVIEW: 'plan-reviewer',
  ADJUDICATE: 'oracle',
  ARCHITECT_DECISION: 'oracle',
};
export const WRITE_KINDS = new Set(['IMPLEMENT', 'FIX', 'FINAL_FIX']);
export const REVIEW_BOOST = 1000;
/** Planning and rulings unblock whole epics, so they go before reviews. */
export const JUDGMENT_PRIORITY = REVIEW_BOOST * 2;
/** Tasks of an epic that more epics wait on lease first. */
export const EPIC_WEIGHT = 100;
/** Task states that hold their write globs locked. */
export const UNMERGED_WORK = ['IMPLEMENTING', 'IN_REVIEW', 'FIXING', 'QUEUED'];

/**
 * @param {Store} store @param {number} at @param {string} runId @param {string} entity
 * @param {string} entityId @param {string} type @param {unknown} [payload]
 */
export const emit = (store, at, runId, entity, entityId, type, payload) =>
  store.run(
    'INSERT INTO events (run_id, entity, entity_id, type, payload, at) VALUES (?, ?, ?, ?, ?, ?)',
    runId,
    entity,
    entityId,
    type,
    payload === undefined ? null : JSON.stringify(payload),
    at,
  );

/**
 * @param {Store} store @param {number} at
 * @param {{ runId: string, epicId?: string | null, taskId?: string | null, kind: string, agent: string, priority?: number, input?: object }} job
 */
export const insertJob = (
  store,
  at,
  { runId, epicId = null, taskId = null, kind, agent, priority = 0, input = {} },
) => {
  const id = newId('job');
  store.run(
    `INSERT INTO jobs (id, run_id, epic_id, task_id, kind, agent, status, priority, input_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'READY', ?, ?, ?, ?)`,
    id,
    runId,
    epicId,
    taskId,
    kind,
    agent,
    priority,
    JSON.stringify(input),
    at,
    at,
  );
  emit(store, at, runId, 'JOB', id, 'CREATED', { kind, taskId });
  return id;
};

/** @param {'tasks' | 'epics' | 'runs'} table */
const updater =
  (table) =>
  (
    /** @type {Store} */ store,
    /** @type {number} */ at,
    /** @type {string} */ id,
    /** @type {Record<string, unknown>} */ fields,
  ) => {
    const keys = Object.keys(fields);
    store.run(
      `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
      ...keys.map((k) => fields[k] ?? null),
      at,
      id,
    );
  };
export const setTask = updater('tasks');
export const setEpic = updater('epics');
export const setRun = updater('runs');

export const getTask = (/** @type {Store} */ store, /** @type {string} */ id) =>
  store.get('SELECT * FROM tasks WHERE id = ?', id);
export const getEpic = (/** @type {Store} */ store, /** @type {string} */ id) =>
  store.get('SELECT * FROM epics WHERE id = ?', id);
export const getRun = (/** @type {Store} */ store, /** @type {string} */ id) =>
  store.get('SELECT * FROM runs WHERE id = ?', id);

/** A job row with its JSON columns parsed. */
export const readJob = (/** @type {any} */ row) =>
  row && {
    ...row,
    input: JSON.parse(row.input_json),
    output: row.output_json ? JSON.parse(row.output_json) : null,
  };

/** The run's contract paths: no task may write them. @param {Store} store @param {string} runId */
export const runContracts = (store, runId) =>
  store.all('SELECT glob FROM contracts WHERE run_id = ? ORDER BY glob', runId).map((r) => r.glob);

/**
 * What a final fix may write: the union of the write globs of the epic's
 * merged tasks.
 * @param {Store} store @param {string} epicId
 */
export const finalFixGlobs = (store, epicId) => [
  ...new Set(
    store
      .all("SELECT write_globs FROM tasks WHERE epic_id = ? AND status = 'MERGED'", epicId)
      .flatMap((t) => JSON.parse(t.write_globs)),
  ),
];

/** The run's policy, fixed when it started. @param {Store} store @param {string} runId */
export const runOptions = (store, runId) => ({
  adjudicate: false,
  maxAdjudications: 2,
  ...JSON.parse(getRun(store, runId)?.options_json ?? '{}'),
});

/** The input of a task's IMPLEMENT job: everything a node needs, no DB access. @param {Store} store @param {any} task */
export const implementInput = (store, task) => ({
  n: task.n,
  title: task.title,
  brief: task.brief,
  writeGlobs: JSON.parse(task.write_globs),
  protectedGlobs: runContracts(store, task.run_id),
  verify: task.verify_cmd,
  epicVerify: getEpic(store, task.epic_id)?.verify_cmd ?? null,
});

/**
 * Insert an epic's tasks, all BLOCKED; `releaseReadyTasks` starts them.
 * @param {Store} store @param {number} at
 * @param {{ runId: string, epicId: string, tasks: import('./plan.js').PlanTask[], basePriority: number, lengths: Map<number, number> }} o
 */
export const insertTasks = (store, at, { runId, epicId, tasks, basePriority, lengths }) => {
  /** @type {Map<number, string>} */
  const ids = new Map();
  for (const t of tasks) {
    const id = newId('task');
    ids.set(t.n, id);
    store.run(
      `INSERT INTO tasks (id, run_id, epic_id, n, title, brief, write_globs, read_globs, verify_cmd, priority, status, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BLOCKED', ?)`,
      id,
      runId,
      epicId,
      t.n,
      t.title,
      t.brief,
      JSON.stringify(t.writeGlobs),
      JSON.stringify(t.readGlobs),
      t.verify,
      basePriority + (lengths.get(t.n) ?? 1),
      at,
    );
  }
  for (const t of tasks) {
    for (const d of t.deps)
      store.run('INSERT INTO task_deps VALUES (?, ?)', ids.get(t.n), ids.get(d));
  }
  return ids;
};

/**
 * Make every BLOCKED task of an executing epic whose dependencies have all
 * merged READY, with its IMPLEMENT job.
 * @param {Store} store @param {number} at @param {string} epicId
 */
export const releaseReadyTasks = (store, at, epicId) => {
  if (getEpic(store, epicId)?.status !== 'EXECUTING') return;
  const ready = store.all(
    `SELECT t.* FROM tasks t WHERE t.epic_id = ? AND t.status = 'BLOCKED'
       AND NOT EXISTS (SELECT 1 FROM task_deps d JOIN tasks u ON u.id = d.depends_on_task_id
                       WHERE d.task_id = t.id AND u.status != 'MERGED')
     ORDER BY t.n`,
    epicId,
  );
  for (const task of ready) {
    setTask(store, at, task.id, { status: 'READY' });
    insertJob(store, at, {
      runId: task.run_id,
      epicId,
      taskId: task.id,
      kind: 'IMPLEMENT',
      agent: AGENT_FOR.IMPLEMENT,
      priority: task.priority,
      input: implementInput(store, task),
    });
  }
};

/**
 * Fork an epic from `forkSha` (the run branch once its dependencies are in)
 * and start it: its tasks if it has them, otherwise a PLAN_EPIC job.
 * @param {Store} store @param {number} at @param {string} epicId @param {string} forkSha
 */
export const startEpic = (store, at, epicId, forkSha) => {
  const epic = getEpic(store, epicId);
  const tasks = store.get('SELECT COUNT(*) AS c FROM tasks WHERE epic_id = ?', epicId).c;
  setEpic(store, at, epicId, {
    fork_sha: forkSha,
    tip_sha: forkSha,
    status: tasks ? 'EXECUTING' : 'PLANNING',
  });
  emit(store, at, epic.run_id, 'EPIC', epicId, 'STARTED', { forkSha, planned: tasks > 0 });
  if (tasks) {
    releaseReadyTasks(store, at, epicId);
    return;
  }
  insertJob(store, at, planEpicJob(store, { ...epic, fork_sha: forkSha, tip_sha: forkSha }));
};

/** A PLAN_EPIC job for `epic`. @param {Store} store @param {any} epic */
export const planEpicJob = (store, epic) => {
  const run = getRun(store, epic.run_id);
  return {
    runId: epic.run_id,
    epicId: epic.id,
    kind: 'PLAN_EPIC',
    agent: AGENT_FOR.PLAN_EPIC,
    priority: JUDGMENT_PRIORITY + epic.priority,
    input: {
      slug: epic.slug,
      title: epic.title,
      goal: epic.goal ?? '',
      writeGlobs: JSON.parse(epic.write_globs),
      contracts: runContracts(store, epic.run_id),
      verify: epic.verify_cmd,
      runPlan: run.plan_path,
      startSha: epic.tip_sha,
      reviewAgent: AGENT_FOR.PLAN_REVIEW,
      others: store
        .all(
          'SELECT slug, title, write_globs, status FROM epics WHERE run_id = ? AND id != ?',
          epic.run_id,
          epic.id,
        )
        .map((e) => ({
          slug: e.slug,
          title: e.title,
          writeGlobs: JSON.parse(e.write_globs),
          status: e.status,
        })),
    },
  };
};

/**
 * What the lead reads before ruling on an escalated task.
 * @param {Store} store @param {any} task @param {string} reason
 */
export const adjudicationPacket = (store, task, reason) => {
  const epic = getEpic(store, task.epic_id);
  return {
    taskId: task.id,
    n: task.n,
    title: task.title,
    brief: task.brief,
    writeGlobs: JSON.parse(task.write_globs),
    verify: task.verify_cmd,
    reason,
    fixRound: task.fix_round,
    findings: task.findings,
    report: task.report,
    headSha: task.head_sha,
    adjudications: task.adjudications,
    epic: {
      slug: epic.slug,
      title: epic.title,
      goal: epic.goal ?? '',
      writeGlobs: JSON.parse(epic.write_globs),
    },
    contracts: runContracts(store, task.run_id),
    siblings: store
      .all(
        'SELECT n, title, status, write_globs FROM tasks WHERE epic_id = ? AND id != ? ORDER BY n',
        task.epic_id,
        task.id,
      )
      .map((t) => ({ n: t.n, title: t.title, status: t.status, files: JSON.parse(t.write_globs) })),
    rulings: store
      .all(
        "SELECT payload FROM events WHERE type = 'RULING' AND entity = 'TASK' AND entity_id = ? ORDER BY seq",
        task.id,
      )
      .map((e) => JSON.parse(e.payload)),
    startSha: epic.tip_sha,
  };
};

/**
 * Stop work on a task. Unless `adjudicate` is false (infrastructure
 * failures, a lead's own decision), the run's lead rules on it first, up to
 * the run's `maxAdjudications`; after that a human does.
 * @param {Store} store @param {number} at @param {string} taskId @param {string} reason
 * @param {{ adjudicate?: boolean }} [o]
 */
export const escalateTask = (store, at, taskId, reason, { adjudicate = true } = {}) => {
  const task = getTask(store, taskId);
  setTask(store, at, taskId, { status: 'ESCALATED', reason });
  store.run(
    `UPDATE jobs SET status = 'CANCELLED', updated_at = ?
     WHERE task_id = ? AND status IN ('BLOCKED', 'READY', 'LEASED')`,
    at,
    taskId,
  );
  const options = runOptions(store, task.run_id);
  if (adjudicate && options.adjudicate && task.adjudications < options.maxAdjudications) {
    setTask(store, at, taskId, {
      adjudications: task.adjudications + 1,
      reason: `${reason} (the lead is ruling)`,
    });
    insertJob(store, at, {
      runId: task.run_id,
      epicId: task.epic_id,
      taskId,
      kind: 'ADJUDICATE',
      agent: AGENT_FOR.ADJUDICATE,
      priority: JUDGMENT_PRIORITY,
      input: adjudicationPacket(store, { ...task, reason }, reason),
    });
    emit(store, at, task.run_id, 'TASK', taskId, 'ADJUDICATING', { reason });
    return;
  }
  emit(store, at, task.run_id, 'TASK', taskId, 'ESCALATED', { reason });
  checkRunStall(store, at, task.run_id);
};

/** @param {Store} store @param {number} at @param {string} epicId @param {string} reason */
export const escalateEpic = (store, at, epicId, reason) => {
  const epic = getEpic(store, epicId);
  setEpic(store, at, epicId, { status: 'ESCALATED', reason });
  store.run(
    `UPDATE jobs SET status = 'CANCELLED', updated_at = ?
     WHERE epic_id = ? AND task_id IS NULL AND status IN ('BLOCKED', 'READY', 'LEASED')`,
    at,
    epicId,
  );
  emit(store, at, epic.run_id, 'EPIC', epicId, 'ESCALATED', { reason });
  checkRunStall(store, at, epic.run_id);
};

/**
 * Pause an executing run that has nothing left to do except escalations,
 * naming each one, so `/swarm status` says what a human must decide.
 * @param {Store} store @param {number} at @param {string} runId
 */
export const checkRunStall = (store, at, runId) => {
  const run = getRun(store, runId);
  if (!run || run.status !== 'EXECUTING') return;
  const active = store.get(
    `SELECT (SELECT COUNT(*) FROM jobs WHERE run_id = ? AND status IN ('READY', 'LEASED'))
          + (SELECT COUNT(*) FROM tasks WHERE run_id = ? AND status = 'QUEUED')
          + (SELECT COUNT(*) FROM epics WHERE run_id = ? AND status = 'INTEGRATING')
          + (SELECT COUNT(*) FROM runs WHERE id = ? AND pending_contract IS NOT NULL) AS c`,
    runId,
    runId,
    runId,
    runId,
  ).c;
  if (active > 0) return;
  const stuck = store.all(
    `SELECT 'task ' || n AS what, id, reason FROM tasks WHERE run_id = ? AND status = 'ESCALATED'
     UNION ALL
     SELECT 'epic ' || slug AS what, id, reason FROM epics WHERE run_id = ? AND status IN ('ESCALATED', 'ABORTED')`,
    runId,
    runId,
  );
  if (!stuck.length) return;
  const reason = `waiting on a human: ${stuck.map((s) => `${s.what} (${s.id}): ${s.reason}`).join('; ')}`;
  setRun(store, at, runId, { status: 'PAUSED', reason });
  emit(store, at, runId, 'RUN', runId, 'PAUSED', { reason });
};

/**
 * Warn at 80% of the run's budget and pause it at 100%. Running jobs
 * finish; nothing new is leased until a human raises the budget.
 * @param {Store} store @param {number} at @param {string} runId
 */
export const checkBudget = (store, at, runId) => {
  const run = getRun(store, runId);
  if (!run) return;
  const used = budgetUse(run);
  if (used === null) return;
  if (used.fraction >= 0.8 && !run.budget_warned) {
    setRun(store, at, runId, { budget_warned: 1 });
    emit(store, at, runId, 'RUN', runId, 'BUDGET_WARNING', { spent: used.label });
  }
  if (used.fraction >= 1 && run.status === 'EXECUTING') {
    const reason = `budget: spent ${used.label}; raise it with superswarm resume --budget-usd +N or --budget-tokens +N`;
    setRun(store, at, runId, { status: 'PAUSED', reason });
    emit(store, at, runId, 'RUN', runId, 'BUDGET_EXHAUSTED', { spent: used.label });
    emit(store, at, runId, 'RUN', runId, 'PAUSED', { reason });
  }
};

/** Dollars, with more places for amounts under a cent. @param {number} usd */
export const formatUsd = (usd) => `$${usd > 0 && usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}`;

/**
 * How much of its budget a run has used: the larger of the USD and token
 * fractions, or null when it has no cap.
 * @param {any} run
 * @returns {{ fraction: number, label: string } | null}
 */
export const budgetUse = (run) => {
  const budget = JSON.parse(run.budget_json ?? '{}');
  /** @type {{ fraction: number, label: string }[]} */
  const parts = [];
  if (typeof budget.usd === 'number') {
    parts.push({
      fraction: budget.usd > 0 ? run.spent_micros / (budget.usd * 1e6) : 1,
      label: `${formatUsd(run.spent_micros / 1e6)} of ${formatUsd(budget.usd)}`,
    });
  }
  if (typeof budget.tokens === 'number') {
    parts.push({
      fraction: budget.tokens > 0 ? run.spent_tokens / budget.tokens : 1,
      label: `${run.spent_tokens} of ${budget.tokens} tokens`,
    });
  }
  if (!parts.length) return null;
  return parts.reduce((a, b) => (b.fraction > a.fraction ? b : a));
};
