import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gitOut } from '../../swarm/git.js';
import { cliRepo } from './helpers/cli-env.mjs';

const PLAN = `# CLI Plan

### Task 1: One

**Files:**
- Create: \`one.txt\`

### Task 2: Two

**Files:**
- Create: \`two.txt\`
`;

test('start, wait, status and stop drive a run through a background broker', async (t) => {
  const { repo, cli } = await cliRepo({ plan: PLAN });
  t.after(() => cli(['stop']));
  const start = await cli(['start', 'docs/plan.md']);
  assert.equal(start.code, 0, start.stderr);
  const [, runId] = start.stdout.match(/started run (\S+): 2 tasks/);
  const info = JSON.parse(fs.readFileSync(path.join(repo, '.swarm', 'broker.json'), 'utf8'));
  assert.equal(
    (fs.statSync(path.join(repo, '.swarm', 'broker.json')).mode & 0o777).toString(8),
    '600',
  );
  const wait = await cli(['wait', '--timeout', '60']);
  assert.equal(wait.code, 0, wait.stdout + wait.stderr);
  assert.match(wait.stdout, /DONE — 2\/2 merged/);
  const status = JSON.parse((await cli(['status', '--json'])).stdout);
  assert.equal(status.runs[0].id, runId);
  assert.equal(await gitOut(repo, ['show', `swarm/${runId}:one.txt`]), '// written for task 1');
  assert.equal(fs.readFileSync(path.join(repo, '.swarm', '.gitignore'), 'utf8'), '*\n');
  const stop = await cli(['stop']);
  assert.match(stop.stdout, new RegExp(`broker ${info.pid} is stopping`));
  for (let i = 0; i < 50 && fs.existsSync(path.join(repo, '.swarm', 'broker.json')); i += 1) {
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(!fs.existsSync(path.join(repo, '.swarm', 'broker.json')), 'the broker cleaned up');
});

test('a bad plan path is reported, and the broker keeps running', async (t) => {
  const { cli } = await cliRepo({ plan: PLAN });
  t.after(() => cli(['stop']));
  const r = await cli(['start', 'docs/nope.md']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /superswarm: .*nope\.md/);
  assert.equal((await cli(['status'])).code, 0);
});

test('status in a repository without runs does not start a broker', async () => {
  const { repo, cli } = await cliRepo({ plan: PLAN });
  const r = await cli(['status']);
  assert.match(r.stdout, /No swarm runs yet/);
  assert.ok(!fs.existsSync(path.join(repo, '.swarm')));
});

test('a disabled swarm refuses to start', async () => {
  const { cli } = await cliRepo({ plan: PLAN, swarm: { enabled: false } });
  const r = await cli(['start', 'docs/plan.md']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /the swarm is disabled/);
});

test('doctor passes with a runner module and fails without an OpenCode URL', async () => {
  const fake = await cliRepo({ plan: PLAN });
  const ok = await fake.cli(['doctor']);
  assert.equal(ok.code, 0, ok.stdout);
  assert.match(ok.stdout, /^ok {3}runner: test runner module/m);
  const real = await cliRepo({ plan: PLAN, swarm: { runner: 'opencode' } });
  const bad = await real.cli(['doctor']);
  assert.equal(bad.code, 1);
  assert.match(bad.stdout, /^FAIL opencode: swarm\.opencode\.url is not set/m);
});

test('budget flags take --flag=value, and unknown or empty flags fail closed', async (t) => {
  const { cli } = await cliRepo({ plan: PLAN });
  t.after(() => cli(['stop']));
  const unknown = await cli(['start', 'docs/plan.md', '--budget-usdd', '5']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /unknown flag --budget-usdd/);
  const empty = await cli(['start', 'docs/plan.md', '--budget-usd=']);
  assert.notEqual(empty.code, 0);
  assert.match(empty.stderr, /--budget-usd needs a number/);
  const blank = await cli(['start', 'docs/plan.md', '--budget-usd', ' ']);
  assert.notEqual(blank.code, 0);
  assert.match(blank.stderr, /--budget-usd needs a number/);
  const capped = await cli(['start', 'docs/plan.md', '--budget-usd=0.5']);
  assert.equal(capped.code, 0, capped.stderr);
  const status = JSON.parse((await cli(['status', '--json'])).stdout);
  assert.equal(status.runs[0].budget.usd, 0.5);
});
