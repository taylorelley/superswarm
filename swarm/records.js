// @ts-check
/**
 * Row helpers for the engine's own tables: runs, jobs and events. Every
 * function here runs inside a caller's `store.tx` and never opens one
 * itself. Workflow packs keep the helpers for their own rows.
 */
import { newId } from './ids.js';

/** @typedef {import('./store.js').Store} Store */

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

/** @param {string} table */
export const updater =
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
export const setRun = updater('runs');

export const getRun = (/** @type {Store} */ store, /** @type {string} */ id) =>
  store.get('SELECT * FROM runs WHERE id = ?', id);

/** A job row with its JSON columns parsed. */
export const readJob = (/** @type {any} */ row) =>
  row && {
    ...row,
    input: JSON.parse(row.input_json),
    output: row.output_json ? JSON.parse(row.output_json) : null,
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
