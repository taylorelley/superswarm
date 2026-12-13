import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveSettings,
  loadSettings,
  withPackDefaults,
  stripJsonc,
  DEFAULTS,
} from '../../swarm/config.js';
import { migrate } from '../../swarm/migrate.js';
import { needsStateMigration } from '../../swarm/paths.js';
import { globMatches } from '../../swarm/globs.js';
import superagent from '#superagent-pack/index.js';
import { tmpDir, makeRepo } from './helpers/git-fixture.mjs';

const noWarn = () => assert.fail('no warning expected');

test('engine defaults resolve', () => {
  const s = resolveSettings({});
  assert.equal(s.swarm.enabled, true);
  assert.equal(s.swarm.workflow, 'superagent');
  assert.equal(s.swarm.verify, null);
  assert.equal(s.swarm.leaseMs, 90000);
  assert.equal(s.swarm.heartbeatMs, 30000);
  assert.equal(s.swarm.maxAgentJobs, 4);
  assert.equal(s.swarm.runner, 'opencode');
  assert.deepEqual(s.swarm.opencode, { url: null, headers: {} });
  assert.deepEqual(s.swarm.budget, { usd: null, tokens: null });
  assert.deepEqual(s.agents, { prefix: '' });
});

test('the superagent pack brings its own settings under the files', () => {
  const s = withPackDefaults(resolveSettings({}).swarm, superagent);
  assert.equal(s.adjudicate, true);
  assert.equal(s.maxAdjudications, 2);
  assert.equal(s.planRounds, 3);
  assert.equal(s.deadlines.REVIEW, 15);
  assert.equal(s.deadlines.PLAN_EPIC, 30);
  assert.equal(s.deadlines.ARCHITECT_DECISION, 20);
  const mine = withPackDefaults(
    resolveSettings({ project: { planRounds: 5, deadlines: { REVIEW: 5 } } }).swarm,
    superagent,
  );
  assert.equal(mine.planRounds, 5);
  assert.equal(mine.deadlines.REVIEW, 5);
  assert.equal(mine.deadlines.IMPLEMENT, 45, 'other kinds keep the pack default');
});

test('the project overrides the user, keeping the rest', () => {
  const s = resolveSettings({
    user: { verify: 'make check', maxAgentJobs: 8, agentPrefix: 'sa-' },
    project: { verify: 'npm test', budget: { usd: 5 } },
  });
  assert.equal(s.swarm.verify, 'npm test');
  assert.equal(s.swarm.maxAgentJobs, 8);
  assert.deepEqual(s.swarm.budget, { usd: 5, tokens: null });
  assert.equal(s.swarm.leaseMs, DEFAULTS.leaseMs);
  assert.deepEqual(s.agents, { prefix: 'sa-' });
});

test('a value that must be an object falls back to the default, with a warning', () => {
  const warnings = [];
  const s = resolveSettings({
    project: { budget: 'lots', opencode: null },
    warn: (m) => warnings.push(m),
  });
  assert.deepEqual(s.swarm.budget, { usd: null, tokens: null });
  assert.deepEqual(s.swarm.opencode, { url: null, headers: {} });
  assert.equal(warnings.length, 2);
});

test('SUPERSWARM_DISABLE turns the swarm off', () => {
  assert.equal(resolveSettings({ env: { SUPERSWARM_DISABLE: '1' } }).swarm.enabled, false);
  assert.equal(resolveSettings({ env: { SUPERSWARM_DISABLE: '0' } }).swarm.enabled, true);
});

test('JSON with comments and trailing commas parses', () => {
  const text = '{\n  // a note\n  "verify": "a // not a comment", /* gone */\n  "x": [1, 2,],\n}\n';
  assert.deepEqual(JSON.parse(stripJsonc(text)), { verify: 'a // not a comment', x: [1, 2] });
});

test('loadSettings reads superswarm.json, the user file under the project file', () => {
  const repo = tmpDir('cfg-repo');
  const userDir = tmpDir('cfg-user');
  fs.writeFileSync(path.join(userDir, 'superswarm.json'), '{ "maxAgentJobs": 2, "verify": "a" }');
  fs.writeFileSync(path.join(repo, 'superswarm.jsonc'), '{ "verify": "b", // project\n}');
  const s = loadSettings({ repoRoot: repo, env: { SUPERSWARM_CONFIG_DIR: userDir }, warn: noWarn });
  assert.equal(s.swarm.maxAgentJobs, 2);
  assert.equal(s.swarm.verify, 'b');
  assert.deepEqual(s.legacy, []);
  assert.equal(s.sources.length, 2);
});

test('with no superswarm.json, the swarm section of superagent.json is read and marked legacy', () => {
  const repo = tmpDir('cfg-legacy');
  fs.mkdirSync(path.join(repo, '.opencode'));
  fs.writeFileSync(
    path.join(repo, '.opencode', 'superagent.json'),
    JSON.stringify({ swarm: { verify: 'npm test' }, agents: { prefix: 'x-' }, council: {} }),
  );
  const env = { SUPERSWARM_CONFIG_DIR: tmpDir('cfg-u'), OPENCODE_CONFIG_DIR: tmpDir('cfg-oc') };
  const s = loadSettings({ repoRoot: repo, env, warn: noWarn });
  assert.equal(s.swarm.verify, 'npm test');
  assert.equal(s.agents.prefix, 'x-');
  assert.deepEqual(s.legacy, [path.join(repo, '.opencode', 'superagent.json')]);
  // superswarm.json, once there, wins and the old file is no longer read.
  fs.writeFileSync(path.join(repo, 'superswarm.json'), '{}');
  const after = loadSettings({ repoRoot: repo, env, warn: noWarn });
  assert.equal(after.swarm.verify, null);
  assert.deepEqual(after.legacy, []);
});

test('a superagent preset that turned the swarm off still does, until superswarm.json says', async () => {
  const repo = tmpDir('cfg-preset');
  const ocDir = tmpDir('cfg-oc');
  const env = { SUPERSWARM_CONFIG_DIR: tmpDir('cfg-u'), OPENCODE_CONFIG_DIR: ocDir };
  // persisted with /preset --persist, and nothing else configured
  fs.writeFileSync(path.join(ocDir, 'superagent.state.json'), '{ "preset": "solo" }');
  let s = loadSettings({ repoRoot: repo, env, warn: noWarn });
  assert.equal(s.swarm.enabled, false);
  assert.deepEqual(s.legacy, ['preset "solo"']);
  // the environment beats the state file
  s = loadSettings({ repoRoot: repo, env: { ...env, SUPERAGENT_PRESET: 'team' }, warn: noWarn });
  assert.equal(s.swarm.enabled, true);
  // an explicit swarm.enabled in superagent.json beats the preset
  fs.mkdirSync(path.join(repo, '.opencode'));
  fs.writeFileSync(
    path.join(repo, '.opencode', 'superagent.json'),
    '{ "swarm": { "enabled": true } }',
  );
  assert.equal(loadSettings({ repoRoot: repo, env, warn: noWarn }).swarm.enabled, true);
  // a custom preset in superagent.json can turn it off too
  fs.rmSync(path.join(ocDir, 'superagent.state.json'));
  fs.writeFileSync(
    path.join(repo, '.opencode', 'superagent.json'),
    '{ "preset": "quiet", "presets": { "quiet": { "swarm": { "enabled": false } } } }',
  );
  assert.equal(loadSettings({ repoRoot: repo, env, warn: noWarn }).swarm.enabled, false);
  // migrate carries it over, and superswarm.json then decides
  const done = await migrate({ repoRoot: repo, env, warn: noWarn });
  assert.equal(done.length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(repo, 'superswarm.json'), 'utf8')), {
    enabled: false,
  });
  fs.writeFileSync(path.join(repo, 'superswarm.json'), '{}');
  assert.equal(loadSettings({ repoRoot: repo, env, warn: noWarn }).swarm.enabled, true);
});

test('migrate moves .swarm/ and copies the settings, once', async () => {
  const repo = await makeRepo();
  fs.mkdirSync(path.join(repo, '.swarm'));
  fs.writeFileSync(path.join(repo, '.swarm', 'swarm.db'), 'db');
  fs.writeFileSync(path.join(repo, '.swarm', '.gitignore'), '*\n');
  fs.mkdirSync(path.join(repo, '.opencode'));
  const legacy = JSON.stringify({ swarm: { verify: 'npm test' }, agents: { prefix: 'p-' } });
  fs.writeFileSync(path.join(repo, '.opencode', 'superagent.json'), legacy);
  assert.ok(needsStateMigration(repo));

  const done = await migrate({ repoRoot: repo, warn: noWarn });
  assert.equal(done.length, 2);
  assert.ok(!fs.existsSync(path.join(repo, '.swarm')));
  assert.equal(fs.readFileSync(path.join(repo, '.superswarm', 'swarm.db'), 'utf8'), 'db');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(repo, 'superswarm.json'), 'utf8')), {
    verify: 'npm test',
    agentPrefix: 'p-',
  });
  assert.equal(
    fs.readFileSync(path.join(repo, '.opencode', 'superagent.json'), 'utf8'),
    legacy,
    'superagent.json is left alone',
  );
  assert.ok(!needsStateMigration(repo));
  assert.deepEqual(await migrate({ repoRoot: repo, warn: noWarn }), []);
});

test('globMatches uses the ownership glob dialect', () => {
  assert.ok(globMatches('src/**', 'src/a/b.js'));
  assert.ok(globMatches('src/*.js', 'src/a.js'));
  assert.ok(!globMatches('src/*.js', 'src/a/b.js'));
  assert.ok(globMatches('src/a.js', 'src/a.js'));
  assert.ok(!globMatches('src/a.js', 'src/a.jsx'));
  assert.ok(globMatches('.github/**', '.github/workflows/ci.yml'));
});
