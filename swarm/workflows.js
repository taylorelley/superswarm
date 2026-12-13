// @ts-check
/**
 * Workflow packs: what a pack must provide, and where the engine finds one.
 * The engine knows no workflow of its own; a pack says which jobs exist,
 * what they mean, and how they run. See
 * docs/specs/2026-12-13-standalone-superswarm-design.md §3.2.
 *
 * Packs are found by id. `packs.<id>` in superswarm.json may name a
 * module path; otherwise a pack this package knows how to find is used.
 * That is only `superagent`, whose pack ships with the separately installed
 * superagent (`swarm-pack/` there), so it is always the version that
 * matches the user's superagent: see `superagentCandidates`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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

/**
 * Where a superagent install with its swarm pack may be, in the order they
 * are tried: an environment override, superagent installed for OpenCode
 * (the npm fallback in its install guide, then OpenCode's plugin cache),
 * and a checkout in this package's own `.deps/superagent/` (how the tests
 * find it, and a manual install). Each is a superagent package directory or a
 * pack module.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]}
 */
export const superagentCandidates = (env = process.env) => {
  const home = env.HOME || os.homedir();
  const config = env.OPENCODE_CONFIG_DIR || path.join(home, '.config', 'opencode');
  const cache = path.join(env.XDG_CACHE_HOME || path.join(home, '.cache'), 'opencode');
  return [
    ...(env.SUPERSWARM_SUPERAGENT_PACK ? [env.SUPERSWARM_SUPERAGENT_PACK] : []),
    path.join(config, 'node_modules', 'superagent'),
    path.join(cache, 'node_modules', 'superagent'),
    fileURLToPath(new URL('../.deps/superagent', import.meta.url)),
  ];
};

/**
 * The pack module a path names: a module file as it is, or a superagent
 * package directory's `swarm-pack/index.js`. Null when there is none.
 * @param {string} where
 */
const packModule = (where) => {
  try {
    if (fs.statSync(where).isFile()) return where;
    const index = path.join(where, 'swarm-pack', 'index.js');
    return fs.statSync(index).isFile() ? index : null;
  } catch {
    return null;
  }
};

/**
 * Find a pack by id: `packs.<id>` if set (resolved against `baseDir`), else
 * for `superagent` the first of `superagentCandidates` that has one.
 * @param {string} id @param {any} swarm @param {string} baseDir @param {NodeJS.ProcessEnv} env
 * @returns {{ module: string | null, searched: string[] }}
 */
export const findPack = (id, swarm, baseDir, env = process.env) => {
  const configured = swarm.packs?.[id];
  if (typeof configured === 'string') {
    const where = path.resolve(baseDir, configured);
    return { module: packModule(where), searched: [where] };
  }
  if (id !== 'superagent') return { module: null, searched: [] };
  const searched = superagentCandidates(env);
  for (const where of searched) {
    const module = packModule(where);
    if (module) return { module, searched };
  }
  return { module: null, searched };
};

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

/** Where a pack was loaded from, by pack object (for doctor). */
const loadedFrom = new WeakMap();

/** The module a loaded pack came from, if `loadWorkflow` loaded it. @param {any} pack */
export const packSource = (pack) => loadedFrom.get(pack) ?? null;

/**
 * Load the workflow pack a repository uses: `workflow` (default
 * `superagent`), found by `findPack`.
 * @param {any} swarm the `swarm` settings @param {string} [baseDir]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<WorkflowPack>}
 */
export const loadWorkflow = async (swarm = {}, baseDir = process.cwd(), env = process.env) => {
  const id = swarm.workflow ?? 'superagent';
  const { module, searched } = findPack(id, swarm, baseDir, env);
  if (!module) {
    const looked = searched.length ? ` Looked in: ${searched.join(', ')}.` : '';
    throw new PackError(
      id === 'superagent'
        ? `the superagent workflow pack was not found: install superagent (a separate install), or set packs.superagent in superswarm.json or SUPERSWARM_SUPERAGENT_PACK to its directory.${looked}`
        : `no workflow pack "${id}": set packs.${id} in superswarm.json to its module.${looked}`,
    );
  }
  installEngineApi();
  const pack = (await import(pathToFileURL(module).href)).default;
  const problems = packProblems(pack);
  if (problems.length)
    throw new PackError(
      `workflow pack "${id}" (${module}) cannot run here: ${problems.join('; ')}`,
    );
  loadedFrom.set(pack, module);
  return pack;
};
