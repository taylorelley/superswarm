// @ts-check
/**
 * Superswarm's settings: `superswarm.json` (or `.jsonc`), layered, later
 * winning:
 *
 *   defaults        below (the workflow pack adds its own: `withPackDefaults`)
 *   user            $SUPERSWARM_CONFIG_DIR, else ~/.config/superswarm
 *   project         <repository>/superswarm.json
 *   environment     SUPERSWARM_DISABLE=1 turns the swarm off
 *
 * Every key is top level; `agentPrefix` is the prefix the hosts put on agent
 * names. A level with no superswarm.json still reads the `swarm` section of
 * superagent.json (and its `agents.prefix`) from where superagent kept it,
 * and says so in `legacy`, so a repository set up before superswarm stood
 * alone keeps working until `superswarm migrate` copies it over.
 *
 * The result has the shape the engine has always read: `{ swarm, agents }`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CONFIG_FILE = 'superswarm.json';

export const DEFAULTS = Object.freeze({
  /** Offer `/swarm` and the swarm skill. */
  enabled: true,
  /** The workflow pack runs use (swarm/workflows.js). */
  workflow: 'superagent',
  /** Where a pack's module is, by id, when it is not where superswarm looks. */
  packs: {},
  /** Prefix the host puts on agent names (superagent's `agents.prefix`). */
  agentPrefix: '',
  /** Run-wide check run on every task and every merged tree, e.g. "npm test". null: none. */
  verify: null,
  /** Run once in each new worktree before any check, e.g. "npm ci". null: none. */
  setup: null,
  /** Directories `setup` produces that can be reused between worktrees, e.g. ["node_modules"]. */
  setupCache: [],
  /** Files whose contents key the setup cache. */
  setupKeyFiles: [
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'bun.lock',
    'bun.lockb',
    'requirements.txt',
    'poetry.lock',
    'uv.lock',
    'Cargo.lock',
    'go.sum',
  ],
  /** Paths no task may change, on top of the state directories. */
  protected: ['.github/**'],
  /** A job that changes more files than this fails its scope check. */
  maxChangedFiles: 100,
  /** Concurrent agent jobs on the local node. */
  maxAgentJobs: 4,
  /** Concurrent check commands; null means half the CPU cores (at least 1). */
  maxVerify: null,
  /** In-job retries after a failed check, before the job ends as a fix round. */
  gateRetries: 2,
  leaseMs: 90000,
  heartbeatMs: 30000,
  restartGraceMs: 120000,
  /** The broker exits after this many minutes with no run executing. */
  idleExitMinutes: 15,
  /** Wall-clock cap per job kind, in minutes, over the pack's own. */
  deadlines: {},
  /** Default spend cap per run; `superswarm start --budget-usd/--budget-tokens` overrides. null: no cap. */
  budget: { usd: null, tokens: null },
  /** `opencode`, or a path to a module exporting `createRunner(settings)` (used by tests). */
  runner: 'opencode',
  /** The OpenCode server worker sessions run on. See docs/swarm.md. */
  opencode: { url: null, headers: {} },
  /** Where node caches and worktrees live; null means $SUPERSWARM_HOME or ~/.superswarm. */
  home: null,
});

/** Keys whose value must be an object, restored from the defaults when not. */
const OBJECT_KEYS = ['packs', 'deadlines', 'budget', 'opencode'];

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A deep copy of plain JSON data. @param {any} v */
const clone = (v) => JSON.parse(JSON.stringify(v));

/** Remove // /* *\/ comments outside strings, then trailing commas. @param {string} text */
export const stripJsonc = (text) => {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === '\\') {
        out += next ?? '';
        i += 1;
      } else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 1;
    } else out += ch;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
};

/** @param {Record<string, any>} a @param {Record<string, any>} b @returns {Record<string, any>} */
const merge = (a, b) => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b))
    out[k] = isObject(v) && isObject(a[k]) ? merge(a[k], v) : v;
  return out;
};

/**
 * Read `file` or `file`c as JSON with comments: the object, or null when
 * absent. A broken file is reported through `warn` and ignored.
 * @param {string} file @param {(msg: string) => void} warn
 */
export const readJsonc = (file, warn) => {
  for (const candidate of [file, `${file}c`]) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const value = JSON.parse(stripJsonc(fs.readFileSync(candidate, 'utf8')));
      if (isObject(value)) return { path: candidate, value };
      warn(`ignoring ${candidate}: expected a JSON object at the top level`);
    } catch (error) {
      warn(`ignoring ${candidate}: ${/** @type {Error} */ (error).message}`);
    }
    return null;
  }
  return null;
};

/** The user config directory. @param {Record<string, string | undefined>} env */
export const userConfigDir = (env = process.env) =>
  env.SUPERSWARM_CONFIG_DIR || path.join(os.homedir(), '.config', 'superswarm');

/** Where superagent kept its user config (for the legacy fallback). @param {Record<string, string | undefined>} env */
const legacyUserDir = (env) =>
  env.OPENCODE_CONFIG_DIR || path.join(os.homedir(), '.config', 'opencode');

/**
 * One level's settings: superswarm.json, else the `swarm` section of
 * superagent.json.
 * @param {string} dir @param {string} legacyFile @param {(msg: string) => void} warn
 */
const level = (dir, legacyFile, warn) => {
  const own = readJsonc(path.join(dir, CONFIG_FILE), warn);
  if (own) return { values: own.value, source: own.path, legacy: null };
  const old = readJsonc(legacyFile, warn);
  if (!old || (!isObject(old.value.swarm) && !isObject(old.value.agents))) return null;
  const values = { ...(isObject(old.value.swarm) ? old.value.swarm : {}) };
  if (typeof old.value.agents?.prefix === 'string') values.agentPrefix = old.value.agents.prefix;
  return { values, source: old.path, legacy: old.path };
};

/**
 * The superagent preset that turned the swarm off before superswarm stood
 * alone, if one still applies: superswarm's old `solo` preset, or a custom
 * preset in superagent.json whose `swarm.enabled` is false. The preset name
 * came from `SUPERAGENT_PRESET`, then `/preset --persist`'s state file, then
 * the project's and the user's superagent.json. Null when none applies.
 * @param {{ repoRoot?: string | null, env?: Record<string, string | undefined>, warn?: (msg: string) => void }} o
 */
export const legacyPresetOff = ({ repoRoot = null, env = process.env, warn = () => {} } = {}) => {
  const dir = legacyUserDir(env);
  const user = readJsonc(path.join(dir, 'superagent.json'), warn)?.value ?? {};
  const project = repoRoot
    ? (readJsonc(path.join(repoRoot, '.opencode', 'superagent.json'), warn)?.value ?? {})
    : {};
  const state = readJsonc(path.join(dir, 'superagent.state.json'), warn)?.value ?? {};
  const name = [env.SUPERAGENT_PRESET, state.preset, project.preset, user.preset].find(
    (n) => typeof n === 'string' && n,
  );
  if (!name) return null;
  const custom = {
    ...(isObject(user.presets) ? user.presets : {}),
    ...(isObject(project.presets) ? project.presets : {}),
  }[name];
  const enabled = isObject(custom) && isObject(custom.swarm) ? custom.swarm.enabled : undefined;
  if (enabled === false) return name;
  if (enabled === undefined && name === 'solo') return name;
  return null;
};

/**
 * Resolve settings from already-read layers (pure; used by tests).
 * @param {{ user?: Record<string, any> | null, project?: Record<string, any> | null, env?: Record<string, string | undefined>, warn?: (msg: string) => void }} o
 */
export const resolveSettings = ({
  user = null,
  project = null,
  env = {},
  warn = () => {},
} = {}) => {
  let swarm = clone(DEFAULTS);
  for (const layer of [user, project]) {
    if (layer === null || layer === undefined) continue;
    if (!isObject(layer)) {
      warn('settings: expected an object, using the defaults');
      continue;
    }
    swarm = merge(swarm, layer);
  }
  for (const key of OBJECT_KEYS) {
    if (!isObject(swarm[key])) {
      warn(`${key}: expected an object, using the default`);
      swarm[key] = clone(DEFAULTS)[key];
    }
  }
  if (env.SUPERSWARM_DISABLE === '1' || env.SUPERSWARM_DISABLE === 'true') swarm.enabled = false;
  return {
    swarm,
    agents: { prefix: typeof swarm.agentPrefix === 'string' ? swarm.agentPrefix : '' },
  };
};

/**
 * The `swarm` settings with a workflow pack's defaults under them: the
 * pack's settings (e.g. superagent's `planRounds`) where the files say
 * nothing, and its per-kind deadlines under any the files give.
 * @param {Record<string, any>} swarm @param {{ defaults?: Record<string, any> }} pack
 */
export const withPackDefaults = (swarm, pack) => {
  const defaults = pack.defaults ?? {};
  return {
    ...defaults,
    ...swarm,
    deadlines: { ...(defaults.deadlines ?? {}), ...(swarm.deadlines ?? {}) },
  };
};

/**
 * Read the settings for a repository (or for this machine, with no
 * repository).
 * @param {{ repoRoot?: string | null, env?: Record<string, string | undefined>, warn?: (msg: string) => void }} o
 */
export const loadSettings = ({
  repoRoot = null,
  env = process.env,
  warn = (msg) => console.error(`superswarm: ${msg}`),
} = {}) => {
  const user = level(userConfigDir(env), path.join(legacyUserDir(env), 'superagent.json'), warn);
  const project = repoRoot
    ? level(repoRoot, path.join(repoRoot, '.opencode', 'superagent.json'), warn)
    : null;
  const settings = resolveSettings({
    user: user?.values ?? null,
    project: project?.values ?? null,
    env,
    warn,
  });
  const legacy = [user?.legacy, project?.legacy].filter(Boolean);
  // With no superswarm.json yet, a superagent preset that turned the swarm
  // off still does, unless superagent.json set `swarm.enabled` itself.
  const own = [user, project].some((l) => l && !l.legacy);
  const explicit = [user, project].some((l) => l && 'enabled' in l.values);
  const preset = !own && !explicit ? legacyPresetOff({ repoRoot, env, warn }) : null;
  if (preset) {
    settings.swarm.enabled = false;
    legacy.push(`preset "${preset}"`);
  }
  return {
    ...settings,
    sources: [user?.source, project?.source].filter(Boolean),
    legacy,
  };
};
