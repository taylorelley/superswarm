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
};
export const WRITE_KINDS = new Set(['IMPLEMENT', 'FIX', 'FINAL_FIX']);
export const REVIEW_BOOST = 1000;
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

/** The input of a task's IMPLEMENT job: everything a node needs, no DB access. */
export const implementInput = (/** @type {any} */ task) => ({
  n: task.n,
  title: task.title,
  brief: task.brief,
  writeGlobs: JSON.parse(task.write_globs),
  verify: task.verify_cmd,
});

/** @param {Store} store @param {number} at @param {string} taskId @param {string} reason */
export const escalateTask = (store, at, taskId, reason) => {
  const task = getTask(store, taskId);
  setTask(store, at, taskId, { status: 'ESCALATED', reason });
  store.run(
    `UPDATE jobs SET status = 'CANCELLED', updated_at = ?
     WHERE task_id = ? AND status IN ('BLOCKED', 'READY', 'LEASED')`,
    at,
    taskId,
  );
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
          + (SELECT COUNT(*) FROM epics WHERE run_id = ? AND status = 'INTEGRATING') AS c`,
    runId,
    runId,
    runId,
  ).c;
  if (active > 0) return;
  const stuck = store.all(
    `SELECT 'task ' || n AS what, id, reason FROM tasks WHERE run_id = ? AND status = 'ESCALATED'
     UNION ALL
     SELECT 'epic ' || slug AS what, id, reason FROM epics WHERE run_id = ? AND status = 'ESCALATED'`,
    runId,
    runId,
  );
  if (!stuck.length) return;
  const reason = `waiting on a human: ${stuck.map((s) => `${s.what} (${s.id}): ${s.reason}`).join('; ')}`;
  setRun(store, at, runId, { status: 'PAUSED', reason });
  emit(store, at, runId, 'RUN', runId, 'PAUSED', { reason });
};
