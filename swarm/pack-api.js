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
