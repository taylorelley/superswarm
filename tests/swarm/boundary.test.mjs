// The engine/pack boundary (docs/specs/2026-12-13-standalone-superswarm-design.md):
// the engine in swarm/ imports no workflow code and nothing from superagent's
// tree, and a pack imports nothing from superswarm: it reads the engine API
// superswarm publishes (swarm/engine-api.js). The superagent pack lives in
// superagent; run-tests.sh puts a checkout in .deps/superagent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import superagent from '#superagent-pack/index.js';
import {
  loadWorkflow,
  packProblems,
  packSource,
  findPack,
  superagentCandidates,
  PackError,
} from '../../swarm/workflows.js';
import { ENGINE_API } from '../../swarm/pack-api.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PACK_DIR = fs.realpathSync(path.join(ROOT, '.deps/superagent/swarm-pack'));

/** Every .js file under `dir` (absolute), relative to `root`. */
const jsFiles = (root, dir) =>
  fs
    .readdirSync(path.join(root, dir), { recursive: true })
    .filter((f) => f.endsWith('.js'))
    .map((f) => path.join(dir, f));

/** What a module imports or re-exports, resolved to `root`-relative paths. */
const importsOf = (root, file) =>
  [
    ...fs
      .readFileSync(path.join(root, file), 'utf8')
      .matchAll(/^\s*(?:import|export)\b[^'"]*?\bfrom\s+'([^']+)'/gm),
  ]
    .map((m) => m[1])
    .filter((spec) => spec.startsWith('.'))
    .map((spec) => path.relative(root, path.resolve(path.dirname(path.join(root, file)), spec)));

/** What a module references in JSDoc `import('...')` types, likewise resolved to `root`-relative paths. */
const jsDocImportsOf = (root, file) =>
  [...fs.readFileSync(path.join(root, file), 'utf8').matchAll(/import\(\s*'([^']+)'\s*\)/g)]
    .map((m) => m[1])
    .filter((spec) => spec.startsWith('.'))
    .map((spec) => path.relative(root, path.resolve(path.dirname(path.join(root, file)), spec)));

/** An environment in which only `.deps/superagent` can be found. */
const isolated = () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
  return { HOME: home, XDG_CACHE_HOME: path.join(home, 'cache') };
};

test('the engine imports no workflow pack and nothing from superagent', () => {
  const bad = [];
  for (const file of jsFiles(ROOT, 'swarm')) {
    for (const target of importsOf(ROOT, file)) {
      if (target.startsWith('swarm/')) continue;
      bad.push(`${file} imports ${target}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('the superagent pack imports nothing from superswarm (it reads the engine API at load)', () => {
  const bad = [];
  for (const file of jsFiles(PACK_DIR, '.')) {
    for (const target of [...importsOf(PACK_DIR, file), ...jsDocImportsOf(PACK_DIR, file)]) {
      if (!target.startsWith('..')) continue;
      bad.push(`${file} imports ${target}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('packProblems names every missing render hook', () => {
  for (const name of ['status', 'rulings', 'stack', 'started', 'retried']) {
    const render = { ...superagent.render };
    delete render[name];
    assert.ok(packProblems({ ...superagent, render }).includes(`it has no render.${name}()`), name);
  }
  assert.match(packProblems({}).join('\n'), /it has no render\.status\(\)/);
});

test('the superagent pack meets the engine interface and loads by default', async () => {
  assert.deepEqual(packProblems(superagent), []);
  assert.equal(superagent.engine, ENGINE_API);
  const env = isolated();
  try {
    assert.equal(await loadWorkflow({}, ROOT, env), superagent);
    assert.equal(await loadWorkflow({ workflow: 'superagent' }, ROOT, env), superagent);
    assert.equal(fs.realpathSync(packSource(superagent)), path.join(PACK_DIR, 'index.js'));
    // superagent's own version
    const pkg = JSON.parse(fs.readFileSync(path.join(PACK_DIR, '../package.json'), 'utf8'));
    assert.equal(superagent.version, pkg.version);
  } finally {
    fs.rmSync(env.HOME, { recursive: true, force: true });
  }
});

test('the superagent pack is found in the installed superagent, in order', () => {
  const env = isolated();
  try {
    const installed = path.join(env.HOME, '.config/opencode/node_modules/superagent');
    const cached = path.join(env.HOME, 'cache/opencode/node_modules/superagent');
    assert.deepEqual(superagentCandidates(env), [
      installed,
      cached,
      path.join(ROOT, '.deps/superagent'),
    ]);
    // the checkout is the last resort
    assert.equal(
      fs.realpathSync(/** @type {string} */ (findPack('superagent', {}, ROOT, env).module)),
      path.join(PACK_DIR, 'index.js'),
    );
    // an OpenCode plugin cache install wins over it, and the npm install over that
    for (const dir of [cached, installed]) {
      fs.mkdirSync(path.join(dir, 'swarm-pack'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'swarm-pack/index.js'), '');
      assert.equal(
        findPack('superagent', {}, ROOT, env).module,
        path.join(dir, 'swarm-pack/index.js'),
      );
    }
    // the environment override and then packs.superagent win over all of them
    const env2 = { ...env, SUPERSWARM_SUPERAGENT_PACK: path.join(ROOT, '.deps/superagent') };
    assert.equal(
      findPack('superagent', {}, ROOT, env2).module,
      path.join(ROOT, '.deps/superagent/swarm-pack/index.js'),
    );
    assert.deepEqual(findPack('superagent', { packs: { superagent: 'nowhere' } }, ROOT, env2), {
      module: null,
      searched: [path.join(ROOT, 'nowhere')],
    });
  } finally {
    fs.rmSync(env.HOME, { recursive: true, force: true });
  }
});

test('a missing superagent says where it looked and how to fix it', async () => {
  const env = isolated();
  try {
    await assert.rejects(
      loadWorkflow({ packs: { superagent: 'nowhere' } }, env.HOME, env),
      (e) =>
        e instanceof PackError &&
        /superagent workflow pack was not found/.test(e.message) &&
        e.message.includes(path.join(env.HOME, 'nowhere')),
    );
  } finally {
    fs.rmSync(env.HOME, { recursive: true, force: true });
  }
});

test('a pack for another engine API, or an unknown pack, is refused with a reason', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'future.js'),
      `import p from ${JSON.stringify(path.join(PACK_DIR, 'index.js'))};\nexport default { ...p, id: 'future', engine: ${ENGINE_API + 1} };\n`,
    );
    await assert.rejects(
      loadWorkflow({ workflow: 'future', packs: { future: 'future.js' } }, dir),
      (e) =>
        e instanceof PackError &&
        /engine API 2/.test(e.message) &&
        /Update superswarm/.test(e.message),
    );
    await assert.rejects(loadWorkflow({ workflow: 'nope' }), /no workflow pack "nope"/);
    assert.match(
      packProblems({ id: 'x', engine: ENGINE_API, agents: [] }).join('\n'),
      /no runJob\(\)/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
