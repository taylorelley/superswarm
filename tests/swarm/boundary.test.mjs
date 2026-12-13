// The engine/pack boundary (phase A of
// docs/specs/2026-12-13-standalone-superswarm-design.md): the engine in
// swarm/ imports no workflow code and nothing from superagent's tree, and a
// pack imports nothing from superswarm: it reads the engine API superswarm
// publishes (swarm/engine-api.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import superagent from '../../packs/superagent/index.js';
import { loadWorkflow, packProblems, PackError } from '../../swarm/workflows.js';
import { ENGINE_API } from '../../swarm/pack-api.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Every .js file under `dir`, relative to the repository root. */
const jsFiles = (dir) =>
  fs
    .readdirSync(path.join(ROOT, dir), { recursive: true })
    .filter((f) => f.endsWith('.js'))
    .map((f) => path.join(dir, f));

/** What a module imports or re-exports, resolved to repository-relative paths. */
const importsOf = (file) =>
  [
    ...fs
      .readFileSync(path.join(ROOT, file), 'utf8')
      .matchAll(/^\s*(?:import|export)\b[^'"]*?\bfrom\s+'([^']+)'/gm),
  ]
    .map((m) => m[1])
    .filter((spec) => spec.startsWith('.'))
    .map((spec) => path.relative(ROOT, path.resolve(path.dirname(path.join(ROOT, file)), spec)));

test('the engine imports no workflow pack and nothing from superagent', () => {
  const bad = [];
  for (const file of jsFiles('swarm')) {
    for (const target of importsOf(file)) {
      if (target.startsWith('swarm/')) continue;
      bad.push(`${file} imports ${target}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('the superagent pack imports nothing from superswarm (it reads the engine API at load)', () => {
  const bad = [];
  for (const file of jsFiles('packs/superagent')) {
    for (const target of importsOf(file)) {
      if (target.startsWith('packs/superagent/')) continue;
      bad.push(`${file} imports ${target}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('the superagent pack meets the engine interface and loads by default', async () => {
  assert.deepEqual(packProblems(superagent), []);
  assert.equal(superagent.engine, ENGINE_API);
  assert.equal(await loadWorkflow({}), superagent);
  assert.equal(await loadWorkflow({ workflow: 'superagent' }), superagent);
});

test('a pack for another engine API, or an unknown pack, is refused with a reason', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'future.js'),
      `import p from ${JSON.stringify(path.join(ROOT, 'packs/superagent/index.js'))};\nexport default { ...p, id: 'future', engine: ${ENGINE_API + 1} };\n`,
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
