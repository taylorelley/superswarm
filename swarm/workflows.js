// @ts-check
/**
 * Workflow packs: what a pack must provide, and where the engine finds one.
 * The engine knows no workflow of its own; a pack says which jobs exist,
 * what they mean, and how they run. See
 * docs/specs/2026-12-13-standalone-superswarm-design.md §3.2.
 *
 * Packs are found by id. `packs.<id>` in superswarm.json may name a
 * module path; otherwise a pack this package knows about is used. In
 * phase A that is only `superagent`, built under `packs/superagent/`; in
 * phase B it is found in the separately installed superagent.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ENGINE_API } from './pack-api.js';
import { installEngineApi } from './engine-api.js';

/**
 * @typedef {any} Store
 * @typedef {object} WorkflowPack
 * @property {string} id
 * @property {string} version
 * @property {number} engine the engine API major version the pack was built for
 * @property {'git' | 'files'} artifacts
 * @property {string[]} agents agents a node must offer for this pack's jobs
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
 */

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
  if (!Array.isArray(pack.agents)) problems.push('it lists no agents');
  return problems;
};

/**
 * Load the workflow pack a repository uses: `workflow` (default
 * `superagent`), from `packs.<id>` if that names a module (resolved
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
      `no workflow pack "${id}": set packs.${id} in superswarm.json to its module, or use one of ${Object.keys(KNOWN).join(', ')}`,
    );
  installEngineApi();
  const pack = (await import(where.href)).default;
  const problems = packProblems(pack);
  if (problems.length)
    throw new PackError(`workflow pack "${id}" cannot run here: ${problems.join('; ')}`);
  return pack;
};
