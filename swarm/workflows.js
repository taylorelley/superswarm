// @ts-check
/**
 * Workflow packs: what a pack must provide, and where the engine finds one.
 * The engine knows no workflow of its own; a pack says which jobs exist,
 * what they mean, and how they run. See
 * docs/specs/2026-12-13-standalone-superswarm-design.md §3.2.
 *
 * Packs are found by id. `swarm.packs.<id>` in the settings may name a
 * module path; otherwise a pack this package knows about is used. In
 * phase A that is only `superagent`, built under `packs/superagent/`; in
 * phase B it is found in the separately installed superagent.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ENGINE_API } from './pack-api.js';

/** The pack interface, defined once in the facade packs import. @typedef {import('./pack-api.js').WorkflowPack} WorkflowPack */

/** Packs this package can load by id alone. */
const KNOWN = /** @type {Record<string, URL>} */ ({
  superagent: new URL('../packs/superagent/index.js', import.meta.url),
});

/** The hooks every pack must have, and their kind. */
const REQUIRED = [
  'readPlan',
  'prepareRun',
  'describeStart',
  'runOptions',
  'initRun',
  'claimConflict',
  'prepareLease',
  'applyResult',
  'onJobFailed',
  'cancelRun',
  'afterResume',
  'describeRun',
  'retry',
  'createIntegrator',
  'stack',
  'panelSnapshot',
  'runJob',
];

/** The render hooks every pack must have (the CLI calls these). */
const RENDER = ['status', 'rulings', 'stack', 'started', 'retried'];

export class PackError extends Error {}

/**
 * Why `pack` cannot run on this engine, or an empty list.
 * @param {any} pack
 */
export const packProblems = (pack) => {
  if (!pack || typeof pack !== 'object') return ['the module has no default export'];
  const problems = [];
  if (typeof pack.id !== 'string' || !pack.id) problems.push('it has no id');
  if (pack.engine !== ENGINE_API)
    problems.push(
      `it was built for engine API ${pack.engine ?? '(none)'}; this superswarm provides ${ENGINE_API}. ` +
        (Number(pack.engine) > ENGINE_API ? 'Update superswarm.' : 'Update the pack.'),
    );
  for (const name of REQUIRED)
    if (typeof pack[name] !== 'function') problems.push(`it has no ${name}()`);
  for (const name of RENDER)
    if (typeof pack.render?.[name] !== 'function') problems.push(`it has no render.${name}()`);
  if (!Array.isArray(pack.agents)) problems.push('it lists no agents');
  return problems;
};

/**
 * Load the workflow pack a repository uses: `swarm.workflow` (default
 * `superagent`), from `swarm.packs.<id>` if that names a module (resolved
 * against `baseDir`), else from the packs this package knows.
 * @param {any} swarm the `swarm` settings @param {string} [baseDir]
 * @returns {Promise<WorkflowPack>}
 */
export const loadWorkflow = async (swarm = {}, baseDir = process.cwd()) => {
  const id = swarm.workflow ?? 'superagent';
  const configured = swarm.packs?.[id];
  const where =
    typeof configured === 'string' ? pathToFileURL(path.resolve(baseDir, configured)) : KNOWN[id];
  if (!where)
    throw new PackError(
      `no workflow pack "${id}": set swarm.packs.${id} to its module, or use one of ${Object.keys(KNOWN).join(', ')}`,
    );
  const pack = (await import(where.href)).default;
  const problems = packProblems(pack);
  if (problems.length)
    throw new PackError(`workflow pack "${id}" cannot run here: ${problems.join('; ')}`);
  return pack;
};
