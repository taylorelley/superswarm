// @ts-check
/**
 * The superswarm engine API this pack uses. The pack never imports
 * superswarm: superswarm publishes its API on \`globalThis\` before it loads
 * a pack (swarm/engine-api.js in superswarm), and this module reads it from
 * there. Every other module of the pack imports the engine from here only.
 */

/** The engine API major version this pack is written for. */
export const ENGINE = 1;

const api = /** @type {any} */ (globalThis)[Symbol.for('superswarm.engine-api')];
if (!api)
  throw new Error(
    'the superagent swarm pack runs inside superswarm: load it with superswarm, which provides the engine API',
  );
if (api.ENGINE_API !== ENGINE)
  throw new Error(
    `the superagent swarm pack needs superswarm engine API ${ENGINE}; this superswarm provides ${api.ENGINE_API}`,
  );

export const {
  budgetUse,
  casRef,
  casRefs,
  commitFiles,
  createRunRefs,
  emit,
  ensureRef,
  epicBranch,
  formatUsd,
  getRun,
  git,
  gitOut,
  globMatches,
  globsOverlap,
  insertJob,
  isAncestor,
  jobRef,
  newId,
  publishStack,
  readJob,
  runCheckTwice,
  runSetup,
  scopeGuard,
  setRun,
  stackBranch,
  updater,
} = api;
