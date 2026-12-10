import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveSettings, DEFAULTS } from '../../core/config.js';
import { globMatches } from '../../core/ownership.js';

test('swarm defaults resolve', () => {
  const s = resolveSettings({});
  assert.equal(s.swarm.enabled, true);
  assert.equal(s.swarm.verify, null);
  assert.equal(s.swarm.leaseMs, 90000);
  assert.equal(s.swarm.heartbeatMs, 30000);
  assert.equal(s.swarm.maxAgentJobs, 4);
  assert.equal(s.swarm.deadlines.REVIEW, 15);
  assert.equal(s.swarm.runner, 'opencode');
  assert.deepEqual(s.swarm.opencode, { url: null, headers: {} });
});

test('phase 2 swarm defaults: budget, adjudication, planning rounds, judgment deadlines', () => {
  const s = resolveSettings({});
  assert.deepEqual(s.swarm.budget, { usd: null, tokens: null });
  assert.equal(s.swarm.adjudicate, true);
  assert.equal(s.swarm.maxAdjudications, 2);
  assert.equal(s.swarm.planRounds, 3);
  assert.equal(s.swarm.deadlines.PLAN_EPIC, 30);
  assert.equal(s.swarm.deadlines.ADJUDICATE, 20);
  assert.equal(s.swarm.deadlines.ARCHITECT_DECISION, 20);
  const partial = resolveSettings({ projectFile: { swarm: { budget: { usd: 5 } } } });
  assert.deepEqual(partial.swarm.budget, { usd: 5, tokens: null });
  const broken = resolveSettings({ projectFile: { swarm: { budget: 'lots' } } });
  assert.deepEqual(broken.swarm.budget, { usd: null, tokens: null });
});

test('a project file overrides swarm settings and keeps the rest', () => {
  const s = resolveSettings({ projectFile: { swarm: { verify: 'npm test', maxAgentJobs: 2 } } });
  assert.equal(s.swarm.verify, 'npm test');
  assert.equal(s.swarm.maxAgentJobs, 2);
  assert.equal(s.swarm.leaseMs, DEFAULTS.swarm.leaseMs);
});

test('a non-object swarm section falls back to the defaults', () => {
  const s = resolveSettings({ projectFile: { swarm: 'yes' } });
  assert.equal(s.swarm.enabled, true);
  assert.equal(s.swarm.maxAgentJobs, 4);
});

test('the solo preset turns the swarm off', () => {
  const s = resolveSettings({ projectFile: { preset: 'solo' } });
  assert.equal(s.swarm.enabled, false);
});

test('globMatches uses the ownership glob dialect', () => {
  assert.ok(globMatches('src/**', 'src/a/b.js'));
  assert.ok(globMatches('src/*.js', 'src/a.js'));
  assert.ok(!globMatches('src/*.js', 'src/a/b.js'));
  assert.ok(globMatches('src/a.js', 'src/a.js'));
  assert.ok(!globMatches('src/a.js', 'src/a.jsx'));
  assert.ok(globMatches('.github/**', '.github/workflows/ci.yml'));
});
