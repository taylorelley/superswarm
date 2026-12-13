// @ts-check
/**
 * The engine API a workflow pack may use, version `ENGINE_API`. A pack
 * imports engine code from this module only, never from the rest of
 * `swarm/`, so the engine can change behind it. Adding an export is a
 * minor change; removing or changing one needs a new `ENGINE_API`.
 *
 * A pack in another package cannot import this file, so the engine also
 * publishes it on `globalThis` under `ENGINE_API_KEY` (see
 * `installEngineApi`), where a pack's own `engine.js` reads it.
 *
 * Everything here that takes a `store` runs inside a caller's transaction.
 * See docs/specs/2026-12-13-standalone-superswarm-design.md §3.2.
 */

/** The engine API version this module provides. Packs declare `engine: 1`. */
export const ENGINE_API = 1;

/**
 * The types a pack is written against. They live here, with the values
 * below, so a pack never reaches past this facade for a type: the engine
 * may reference its own internals to define them (the workspace a node's
 * jobs run in), but a pack may not.
 * @typedef {import('./store.js').Store} Store
 * @typedef {object} WorkflowPack
 * @property {string} id
 * @property {string} version
 * @property {number} engine the engine API major version the pack was built for
 * @property {'git' | 'files'} artifacts
 * @property {string[]} agents agents a node must offer for this pack's jobs
 * @property {Record<string, any>} [defaults] settings this pack reads, under superswarm.json (`withPackDefaults`)
 * @property {(abs: string, o: { insideRepo: (p: string) => string }) => any} readPlan
 * @property {(o: { exchange: string, runId: string, baseSha: string, plan: any }) => Promise<{ runSha: string, init: object, summary: Record<string, unknown> }>} prepareRun
 * @property {(summary: any) => string} describeStart
 * @property {(swarm: any) => object} runOptions
 * @property {(store: Store, at: number, o: any) => void} initRun
 * @property {(store: Store, job: any) => boolean} claimConflict
 * @property {(store: Store, at: number, job: any, nodeId: string) => any} prepareLease
 * @property {(o: { store: Store, at: number, job: any, result: any }) => void} applyResult
 * @property {(store: Store, at: number, job: any, why: string) => void} onJobFailed
 * @property {(store: Store, at: number, runId: string) => void} cancelRun
 * @property {(store: Store, at: number, runId: string) => void} afterResume
 * @property {(store: Store, run: any) => { leased: any[] } & Record<string, unknown>} describeRun
 * @property {(store: Store, at: number, id: string) => any} retry
 * @property {(o: any) => { kick: () => Promise<void>, idle: () => Promise<unknown>, whenIdle: <T>(fn: () => T) => Promise<T> }} createIntegrator
 * @property {(o: { store: Store, repoRoot: string, exchange: string, runId: string }) => Promise<any>} stack
 * @property {(run: any, at: number, version: number) => any} panelSnapshot
 * @property {(job: any, ctx: any, signal?: AbortSignal) => Promise<any>} runJob
 * @property {{ status: (status: any, o?: any) => string, rulings: (run: any) => string, stack: (stack: any) => string, started: (r: any) => string, retried: (r: any) => string }} render
 * @typedef {ReturnType<typeof import('./node/workspace.js').createWorkspace>} Workspace
 */

// Rows the engine owns: runs, jobs and events.
export {
  emit,
  insertJob,
  updater,
  setRun,
  getRun,
  readJob,
  checkBudget,
  budgetUse,
  formatUsd,
} from './records.js';
export { newId } from './ids.js';

// Path globs, for claims and scope rules.
export { globMatches, globsOverlap } from './globs.js';

// The git artifact store: the exchange repository and its refs.
export { git, gitOut, isAncestor } from './git.js';
export {
  runBranch,
  epicBranch,
  stackBranch,
  jobRef,
  fetchBase,
  createRunRefs,
  ensureRef,
  commitFiles,
  casRef,
  casRefs,
  publishStack,
} from './exchange.js';

// Deterministic gates and worktree setup.
export { scopeGuard, runCheckTwice } from './gate.js';
export { runSetup } from './setup.js';

/** The global key the engine API is published under, for packs in other packages. */
export const ENGINE_API_KEY = Symbol.for('superswarm.engine-api');
