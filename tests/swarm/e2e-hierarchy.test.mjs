import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openStore } from '../../swarm/store.js';
import { gitOut } from '../../swarm/git.js';
import { cliRepo } from './helpers/cli-env.mjs';

const RUN_PLAN = `# Shop Run Plan

## Contracts

### Contract: \`src/contract.js\`

\`\`\`js
export const VERSION = 1;
\`\`\`

## Epics

### Epic core: Core

**Depends on:** —
**Writes:** \`src/core/**\`

The core model.

### Epic api: API

**Depends on:** core
**Writes:** \`src/api/**\`

The API on top of the core.

### Epic cli: CLI

**Depends on:** —
**Writes:** \`src/cli/**\`
**Plan:** \`docs/cli-plan.md\`

A command line.
`;

const CLI_PLAN = `# CLI plan

### Task 1: Entry point

- Create: \`src/cli/main.js\`
`;

const read = (repo, fn) => {
  const store = openStore(path.join(repo, '.superswarm', 'swarm.db'));
  try {
    return fn(store);
  } finally {
    store.close();
  }
};

test('a three-epic run plan with a contract finishes as three stacked branches', async (t) => {
  const { repo, cli } = await cliRepo({
    plan: RUN_PLAN,
    files: { 'docs/cli-plan.md': CLI_PLAN },
    swarm: { verify: 'test -f src/contract.js' },
  });
  t.after(() => cli(['stop']));
  const start = await cli(['start', 'docs/plan.md']);
  assert.equal(start.code, 0, start.stderr);
  assert.match(start.stdout, /3 epics, 1 tasks planned so far, 1 contract\(s\)/);
  const wait = await cli(['wait', '--timeout', '120']);
  assert.equal(wait.code, 0, wait.stdout + wait.stderr);
  assert.match(wait.stdout, /epic core: INTEGRATED 2\/2/);
  assert.match(wait.stdout, /stacked PRs: superswarm stack/);

  const facts = read(repo, (store) => ({
    epics: store.all('SELECT * FROM epics ORDER BY integrated_at'),
    planned: store
      .all(
        "SELECT e.slug FROM events v JOIN epics e ON e.id = v.entity_id WHERE v.type = 'PLANNED'",
      )
      .map((r) => r.slug)
      .sort(),
    contractTasks: store.all("SELECT * FROM tasks WHERE write_globs LIKE '%contract%'").length,
  }));
  assert.deepEqual(facts.planned, ['api', 'core'], 'the lead planned the two epics without a plan');
  assert.equal(facts.contractTasks, 0);
  const bySlug = Object.fromEntries(facts.epics.map((e) => [e.slug, e]));
  assert.equal(bySlug.api.fork_sha, bySlug.core.run_sha, 'api forked once core was integrated');
  // cli depends on nothing, so only api-after-core is fixed by the plan.
  const order = facts.epics.map((e) => e.slug);
  assert.ok(order.indexOf('core') < order.indexOf('api'), `core before api: ${order}`);

  const stack = await cli(['stack', '--json']);
  assert.equal(stack.code, 0, stack.stderr);
  const { layers, base } = JSON.parse(stack.stdout);
  assert.equal(base, 'main');
  assert.deepEqual(
    layers.map((l) => l.branch),
    facts.epics.map((e, i) => `swarm-stack/${JSON.parse(stack.stdout).runId}/0${i + 1}-${e.slug}`),
  );
  const expected = {
    core: ['src/core/first.js', 'src/core/second.js'],
    api: ['src/api/first.js', 'src/api/second.js'],
    cli: ['src/cli/main.js'],
  };
  let below = 'main';
  for (const [i, layer] of layers.entries()) {
    assert.equal(await gitOut(repo, ['rev-parse', `refs/heads/${layer.branch}`]), layer.sha);
    const changed = (await gitOut(repo, ['diff', '--name-only', below, layer.branch]))
      .split('\n')
      .sort();
    const want = [...expected[layer.slug], ...(i === 0 ? ['src/contract.js'] : [])].sort();
    assert.deepEqual(changed, want, `layer ${layer.branch} holds exactly its epic`);
    below = layer.branch;
  }
  const top = layers.at(-1).branch;
  assert.equal(await gitOut(repo, ['show', `${top}:src/contract.js`]), 'export const VERSION = 1;');
  const runTip = await gitOut(repo, [
    'rev-parse',
    `refs/heads/swarm/${JSON.parse(stack.stdout).runId}`,
  ]);
  assert.equal(layers.at(-1).sha, runTip, 'the top of the stack is the run branch');
  const panel = JSON.parse(fs.readFileSync(path.join(repo, '.superswarm', 'panel.json'), 'utf8'));
  assert.equal(panel.status, 'DONE');
  assert.deepEqual(panel.epics.map((e) => e.slug).sort(), ['api', 'cli', 'core']);
});

const FLAT = (extra) => `# Flat Plan

### Task 1: One

- Create: \`src/one.js\`

### Task 2: Two

- Create: \`src/two.js\`
${extra}

### Task 3: Three

- Create: \`src/three.js\`
`;

test('a forced escalation is ruled on by the lead and the ruling is recorded', async (t) => {
  const { repo, cli } = await cliRepo({ plan: FLAT('\nFAKE: block\n') });
  t.after(() => cli(['stop']));
  assert.equal((await cli(['start', 'docs/plan.md'])).code, 0);
  const wait = await cli(['wait', '--timeout', '120']);
  assert.equal(wait.code, 0, wait.stdout + wait.stderr);
  assert.match(wait.stdout, /1 ruling\(s\)/);
  const rulings = await cli(['rulings']);
  assert.equal(rulings.code, 0);
  assert.match(rulings.stdout, /lead revise_task \(task 2, epic main\)/);
  assert.match(rulings.stdout, /ruling: the brief told the implementer to stop/);
  assert.match(rulings.stdout, /after: the implementer is blocked/);
  const task = read(repo, (store) => store.get('SELECT * FROM tasks WHERE n = 2'));
  assert.equal(task.status, 'MERGED');
  assert.equal(task.adjudications, 1);
  assert.doesNotMatch(task.brief, /FAKE: block/);
});

test('a budget cap pauses the run until a human raises it', async (t) => {
  const { repo, cli } = await cliRepo({ plan: FLAT(''), swarm: { maxAgentJobs: 1 } });
  t.after(() => cli(['stop']));
  const start = await cli(['start', 'docs/plan.md', '--budget-usd', '0.004']);
  assert.equal(start.code, 0, start.stderr);
  const paused = await cli(['wait', '--timeout', '120']);
  assert.equal(paused.code, 1);
  assert.match(paused.stdout, /PAUSED — \d\/3 merged · \$0\.00[45]0 of \$0\.0040/);
  assert.match(paused.stdout, /budget: spent \$0\.00[45]0 of \$0\.0040; raise it/);
  const refused = await cli(['resume']);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /over budget/);
  const resumed = await cli(['resume', '--budget-usd', '+1']);
  assert.equal(resumed.code, 0, resumed.stderr);
  const done = await cli(['wait', '--timeout', '120']);
  assert.equal(done.code, 0, done.stdout + done.stderr);
  const events = read(repo, (store) =>
    store.all("SELECT type FROM events WHERE type LIKE 'BUDGET_%' ORDER BY seq").map((e) => e.type),
  );
  assert.deepEqual(events, ['BUDGET_WARNING', 'BUDGET_EXHAUSTED', 'BUDGET_RAISED']);
});
