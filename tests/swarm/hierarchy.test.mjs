import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../../swarm/store.js';
import { checkBudget, insertJob } from '../../swarm/records.js';
import { createScheduler } from '../../swarm/scheduler.js';
import superagent from '../../packs/superagent/index.js';
import {
  applyJobResult,
  applyMergeResult,
  applyIntegrateResult,
  applyContractResult,
  nextContractChange,
  retryEntity,
} from '../../packs/superagent/transitions.js';

const SHA = (c) => c.repeat(40);
const task = (n, writeGlobs, deps = []) => ({
  n,
  title: `T${n}`,
  brief: `### Task ${n}`,
  writeGlobs,
  readGlobs: [],
  verify: null,
  deps,
});
const epic = (slug, deps, writeGlobs, extra = {}) => ({
  slug,
  title: `Epic ${slug}`,
  goal: `Build ${slug}.`,
  deps,
  writeGlobs,
  verify: null,
  planPath: null,
  ...extra,
});

/** A three-epic run: core (planned by the lead), cli (plan given), api (waits for core). */
const setup = ({
  options = { adjudicate: true, maxAdjudications: 2 },
  budget = {},
  epicPlans,
} = {}) => {
  const clock = { t: 1_000 };
  const store = openStore(':memory:');
  const s = createScheduler({
    workflow: superagent,
    store,
    now: () => clock.t,
    leaseMs: 90_000,
    deadlinesMin: {},
    applyResult: applyJobResult,
  });
  s.createRun({
    runId: 'r1',
    planPath: 'run.md',
    baseSha: SHA('0'),
    runSha: SHA('c'),
    baseRef: 'main',
    runPlan: {
      title: 'Run',
      contracts: [{ path: 'src/contract.js', content: 'x\n' }],
      epics: [
        epic('core', [], ['src/core/**']),
        epic('api', ['core'], ['src/api/**']),
        epic('cli', [], ['src/cli/**']),
      ],
    },
    epicPlans: epicPlans ?? {
      cli: { title: 'CLI', tasks: [task(1, ['src/cli/a.js']), task(2, ['src/cli/b.js'], [1])] },
    },
    budget,
    options,
  });
  const epicRow = (slug) => store.get('SELECT * FROM epics WHERE slug = ?', slug);
  const taskRow = (slug, n) =>
    store.get(
      'SELECT t.* FROM tasks t JOIN epics e ON e.id = t.epic_id WHERE e.slug = ? AND t.n = ?',
      slug,
      n,
    );
  const pool = [];
  const leaseOne = (kind, pred = () => true) => {
    pool.push(...s.lease('local', 20));
    const i = pool.findIndex((j) => (!kind || j.kind === kind) && pred(j));
    assert.ok(i >= 0, `expected a ${kind ?? 'any'} job; pool: ${pool.map((j) => j.kind)}`);
    return pool.splice(i, 1)[0];
  };
  const finish = (job, result) => s.complete('local', job.id, job.epoch, result);
  const events = (type) =>
    store
      .all('SELECT * FROM events WHERE type = ? ORDER BY seq', type)
      .map((e) => ({ ...e, payload: e.payload && JSON.parse(e.payload) }));
  return { store, s, clock, epicRow, taskRow, leaseOne, finish, events };
};

const CORE_PLAN = `# Core

### Task 1: Model

- Create: \`src/core/model.js\`

### Task 2: Store

- Create: \`src/core/store.js\`

## Task Order & Dependencies

| Task | Agent | Depends on |
|---|---|---|
| 1 | implementer | — |
| 2 | implementer | 1 |
`;

/** Take a task from READY to MERGED with a fake head and merge commit. */
const landTask = (h, slug, n, mergeSha) => {
  const id = h.taskRow(slug, n).id;
  h.finish(
    h.leaseOne(null, (j) => j.taskId === id && ['IMPLEMENT', 'FIX'].includes(j.kind)),
    {
      outcome: 'done',
      headSha: SHA('h'),
      sessionID: `ses_${slug}_${n}`,
      report: 'r',
    },
  );
  h.finish(
    h.leaseOne(null, (j) => j.taskId === id && ['REVIEW', 'RE_REVIEW'].includes(j.kind)),
    {
      outcome: 'approve',
    },
  );
  applyMergeResult(h.store, 2_000, id, { ok: true, mergeSha });
};

const finishEpic = (h, slug, runSha) => {
  const e = h.epicRow(slug);
  h.finish(
    h.leaseOne('FINAL_REVIEW', (j) => j.epicId === e.id),
    { outcome: 'approve' },
  );
  return applyIntegrateResult(h.store, 3_000, e.id, { ok: true, tipSha: e.tip_sha, runSha });
};

test('a run plan starts its root epics and holds the rest', () => {
  const h = setup();
  assert.equal(h.epicRow('core').status, 'PLANNING');
  assert.equal(h.epicRow('cli').status, 'EXECUTING');
  assert.equal(h.epicRow('api').status, 'BLOCKED');
  assert.equal(h.epicRow('core').fork_sha, SHA('c'), 'epics fork from the contract commit');
  assert.deepEqual(
    h.store.all('SELECT glob FROM contracts').map((r) => r.glob),
    ['src/contract.js'],
  );
  assert.equal(h.store.get('SELECT base_ref FROM runs').base_ref, 'main');
  const plan = h.leaseOne('PLAN_EPIC');
  assert.equal(plan.agent, 'oracle');
  assert.equal(plan.input.slug, 'core');
  assert.deepEqual(plan.input.writeGlobs, ['src/core/**']);
  assert.deepEqual(plan.input.contracts, ['src/contract.js']);
  assert.equal(plan.input.startSha, SHA('c'));
  assert.equal(plan.input.reviewAgent, 'plan-reviewer');
  const impl = h.leaseOne('IMPLEMENT');
  assert.equal(impl.input.n, 1);
  assert.deepEqual(impl.input.protectedGlobs, ['src/contract.js']);
  assert.equal(h.taskRow('cli', 2).status, 'BLOCKED');
});

test('an approved epic plan becomes tasks weighted by the epics that wait on it', () => {
  const h = setup();
  h.finish(h.leaseOne('PLAN_EPIC'), { outcome: 'approved', planText: CORE_PLAN, rounds: 2 });
  const core = h.epicRow('core');
  assert.equal(core.status, 'EXECUTING');
  assert.equal(core.plan_text, CORE_PLAN);
  assert.equal(h.taskRow('core', 1).status, 'READY');
  assert.equal(h.taskRow('core', 2).status, 'BLOCKED');
  assert.ok(
    h.taskRow('core', 1).priority > h.taskRow('cli', 1).priority,
    'core has a dependent epic, so its tasks go first',
  );
  assert.equal(h.events('PLANNED')[0].payload.rounds, 2);
});

test('an epic plan that writes outside the epic escalates; retry plans again', () => {
  const h = setup();
  h.finish(h.leaseOne('PLAN_EPIC'), {
    outcome: 'approved',
    planText: '# Core\n\n### Task 1: x\n\n- Create: `src/api/x.js`\n',
  });
  const core = h.epicRow('core');
  assert.equal(core.status, 'ESCALATED');
  assert.match(core.reason, /outside this epic's paths/);
  assert.deepEqual(retryEntity(h.store, 5_000, core.id), { kind: 'epic', replanned: true });
  assert.equal(h.epicRow('core').status, 'PLANNING');
  assert.equal(h.leaseOne('PLAN_EPIC').input.slug, 'core');
});

test('a rejected epic plan waits for a human', () => {
  const h = setup();
  h.finish(h.leaseOne('PLAN_EPIC'), {
    outcome: 'rejected',
    rounds: 3,
    findings: 'Tasks overlap.\nmore',
  });
  assert.equal(h.epicRow('core').status, 'ESCALATED');
  assert.equal(
    h.epicRow('core').reason,
    'its task plan was not approved after 3 round(s): Tasks overlap.',
  );
});

test('integrating an epic starts the epics that waited for it, forked from the run branch', () => {
  const h = setup();
  h.finish(h.leaseOne('PLAN_EPIC'), { outcome: 'approved', planText: CORE_PLAN });
  landTask(h, 'core', 1, SHA('1'));
  landTask(h, 'core', 2, SHA('2'));
  assert.equal(h.epicRow('core').status, 'FINAL_REVIEW');
  assert.deepEqual(finishEpic(h, 'core', SHA('r')), { runDone: false });
  const core = h.epicRow('core');
  assert.equal(core.run_sha, SHA('r'));
  assert.equal(core.integrated_at, 3_000);
  const api = h.epicRow('api');
  assert.equal(api.status, 'PLANNING');
  assert.equal(api.fork_sha, SHA('r'));
  assert.equal(h.leaseOne('PLAN_EPIC').input.startSha, SHA('r'));
});

test('the run is done when every epic is integrated', () => {
  const h = setup({
    epicPlans: {
      core: { title: 'c', tasks: [task(1, ['src/core/a.js'])] },
      api: { title: 'a', tasks: [task(1, ['src/api/a.js'])] },
      cli: { title: 'c', tasks: [task(1, ['src/cli/a.js'])] },
    },
  });
  assert.equal(h.epicRow('api').status, 'BLOCKED');
  assert.equal(h.taskRow('api', 1).status, 'BLOCKED', 'a waiting epic has no jobs');
  landTask(h, 'cli', 1, SHA('3'));
  finishEpic(h, 'cli', SHA('4'));
  landTask(h, 'core', 1, SHA('5'));
  finishEpic(h, 'core', SHA('6'));
  assert.equal(h.epicRow('api').status, 'EXECUTING');
  landTask(h, 'api', 1, SHA('7'));
  assert.deepEqual(finishEpic(h, 'api', SHA('8')), { runDone: true });
  assert.equal(h.store.get('SELECT status FROM runs').status, 'DONE');
});

test('an escalated task goes to the lead, whose revised brief restarts it', () => {
  const h = setup();
  const id = h.taskRow('cli', 1).id;
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: '**Status:** BLOCKED\nno idea' });
  let t = h.taskRow('cli', 1);
  assert.equal(t.status, 'ESCALATED');
  assert.equal(t.adjudications, 1);
  assert.match(t.reason, /the lead is ruling/);
  const adj = h.leaseOne('ADJUDICATE');
  assert.equal(adj.agent, 'oracle');
  assert.equal(adj.taskId, id);
  assert.equal(adj.input.n, 1);
  assert.match(adj.input.reason, /the implementer is blocked/);
  assert.equal(adj.input.epic.slug, 'cli');
  assert.deepEqual(adj.input.contracts, ['src/contract.js']);
  assert.deepEqual(adj.input.siblings, [
    { n: 2, title: 'T2', status: 'BLOCKED', files: ['src/cli/b.js'] },
  ]);
  assert.equal(
    h.store.get('SELECT status FROM runs').status,
    'EXECUTING',
    'not stalled while the lead rules',
  );
  h.finish(adj, {
    outcome: 'decided',
    decision: {
      decision: 'revise_task',
      brief: 'Clearer brief.',
      ruling: 'the brief lacked the format',
    },
  });
  t = h.taskRow('cli', 1);
  assert.equal(t.status, 'READY');
  assert.equal(t.brief, 'Clearer brief.');
  assert.equal(t.adjudications, 1, 'a ruling does not reset the count');
  const [ruling] = h.events('RULING');
  assert.equal(ruling.entity_id, id);
  assert.deepEqual(
    { ...ruling.payload, escalation: undefined },
    {
      by: 'lead',
      task: 1,
      epic: 'cli',
      decision: 'revise_task',
      ruling: 'the brief lacked the format',
      escalation: undefined,
    },
  );
  assert.equal(h.leaseOne('IMPLEMENT').input.brief, 'Clearer brief.');
});

test('after maxAdjudications rulings a task waits for a human and the run pauses', () => {
  const h = setup({ options: { adjudicate: true, maxAdjudications: 1 } });
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck' });
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'revise_task', brief: 'b', ruling: 'r' },
  });
  h.finish(h.leaseOne('PLAN_EPIC'), { outcome: 'rejected', findings: 'x' });
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck again' });
  const t = h.taskRow('cli', 1);
  assert.equal(t.status, 'ESCALATED');
  assert.doesNotMatch(t.reason, /the lead is ruling/);
  const run = h.store.get('SELECT * FROM runs');
  assert.equal(run.status, 'PAUSED');
  assert.match(run.reason, /waiting on a human/);
  retryEntity(h.store, 9_000, t.id);
  assert.equal(h.taskRow('cli', 1).adjudications, 0, 'a human retry gives the lead a fresh count');
});

test('a run without adjudication escalates straight to a human', () => {
  const h = setup({ options: {} });
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck' });
  assert.equal(h.taskRow('cli', 1).adjudications, 0);
  assert.equal(h.store.get("SELECT COUNT(*) AS c FROM jobs WHERE kind = 'ADJUDICATE'").c, 0);
});

test('split_task replaces a task with a chain its dependents wait for', () => {
  const h = setup();
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'too big' });
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: {
      decision: 'split_task',
      ruling: 'two concerns',
      tasks: [
        { title: 'Half A', brief: 'A', files: ['src/cli/a.js'] },
        { title: 'Half B', brief: 'B', files: ['src/cli/a2.js'] },
      ],
    },
  });
  assert.equal(h.taskRow('cli', 1).status, 'CANCELLED');
  assert.match(h.taskRow('cli', 1).reason, /split by the lead into tasks 3–4/);
  assert.equal(h.taskRow('cli', 3).status, 'READY');
  assert.equal(h.taskRow('cli', 4).status, 'BLOCKED');
  const dep = h.store.get(
    'SELECT depends_on_task_id AS d FROM task_deps WHERE task_id = ?',
    h.taskRow('cli', 2).id,
  ).d;
  assert.equal(dep, h.taskRow('cli', 4).id, 'task 2 now waits for the last half');
  landTask(h, 'cli', 3, SHA('a'));
  landTask(h, 'cli', 4, SHA('b'));
  landTask(h, 'cli', 2, SHA('d'));
  assert.equal(h.epicRow('cli').status, 'FINAL_REVIEW', 'a cancelled task does not hold the epic');
});

test('accept queues a task with commits; anything it cannot accept goes to a human', () => {
  const h = setup();
  const t1 = h.taskRow('cli', 1).id;
  h.finish(h.leaseOne('IMPLEMENT'), {
    outcome: 'done',
    headSha: SHA('h'),
    sessionID: 's',
    report: 'r',
  });
  // Five failed reviews exhaust the fix rounds.
  for (let round = 0; round <= 5; round += 1) {
    const review = h.leaseOne(
      null,
      (j) => j.taskId === t1 && ['REVIEW', 'RE_REVIEW'].includes(j.kind),
    );
    h.finish(review, { outcome: 'changes', findings: 'Important: naming' });
    if (round < 5) {
      h.finish(h.leaseOne('FIX'), {
        outcome: 'done',
        headSha: SHA('h'),
        sessionID: 's',
        report: 'r',
      });
    }
  }
  assert.equal(h.taskRow('cli', 1).status, 'ESCALATED');
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: {
      decision: 'accept',
      ruling: 'Keep the names — they match the CLI flags — a rename later',
    },
  });
  assert.equal(h.taskRow('cli', 1).status, 'QUEUED');

  const h2 = setup();
  h2.finish(h2.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck' });
  h2.finish(h2.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'accept', ruling: 'a — b — c' },
  });
  assert.match(h2.taskRow('cli', 1).reason, /no commits to merge/);
});

test('a ruling that writes outside the epic, or is malformed, goes to a human', () => {
  const h = setup();
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck' });
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'revise_task', brief: 'b', files: ['src/contract.js'], ruling: 'r' },
  });
  const t = h.taskRow('cli', 1);
  assert.equal(t.status, 'ESCALATED');
  assert.match(t.reason, /would write src\/contract\.js, outside epic cli/);
  assert.equal(h.events('RULING').length, 0);

  const h2 = setup();
  h2.finish(h2.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck' });
  h2.finish(h2.leaseOne('ADJUDICATE'), { outcome: 'decided', decision: { decision: 'shrug' } });
  assert.match(h2.taskRow('cli', 1).reason, /the lead's ruling was invalid/);
});

test('an adjudication that keeps failing on its node goes to a human, not another adjudication', () => {
  const h = setup();
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck' });
  for (let i = 0; i < 4; i += 1) {
    const job = h.leaseOne('ADJUDICATE');
    h.s.failJob('local', job.id, job.epoch, 'no decision block');
  }
  const t = h.taskRow('cli', 1);
  assert.equal(t.status, 'ESCALATED');
  assert.match(t.reason, /^infrastructure/);
  assert.equal(h.store.get("SELECT COUNT(*) AS c FROM jobs WHERE kind = 'ADJUDICATE'").c, 1);
});

test('a contract change goes to the architect, then the merge queue, then restarts the task', () => {
  const h = setup();
  const t1 = h.taskRow('cli', 1).id;
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'the contract lacks a field' });
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'contract_change', request: 'Add a `due` field.', ruling: 'genuine gap' },
  });
  assert.match(h.taskRow('cli', 1).reason, /waiting for the architect: Add a `due` field\./);
  const arch = h.leaseOne('ARCHITECT_DECISION');
  assert.equal(arch.agent, 'oracle');
  assert.equal(arch.input.request, 'Add a `due` field.');
  assert.deepEqual(arch.input.contracts, ['src/contract.js']);
  h.finish(arch, {
    outcome: 'decided',
    decision: {
      decision: 'approve',
      files: [{ path: 'src/contract.js', content: 'y\n' }],
      ruling: 'additive, safe',
    },
  });
  assert.equal(nextContractChange(h.store).id, 'r1');
  assert.equal(
    h.store.get('SELECT status FROM runs').status,
    'EXECUTING',
    'a pending change is work',
  );
  const cli = h.epicRow('cli');
  applyContractResult(h.store, 4_000, 'r1', {
    ok: true,
    runSha: SHA('n'),
    epicTips: { [cli.id]: SHA('t') },
  });
  assert.equal(nextContractChange(h.store), undefined);
  assert.equal(h.epicRow('cli').tip_sha, SHA('t'));
  assert.equal(h.taskRow('cli', 1).status, 'READY');
  assert.equal(h.leaseOne('IMPLEMENT', (j) => j.taskId === t1).input.forkSha, SHA('t'));
  assert.deepEqual(
    h.events('RULING').map((e) => [e.payload.by, e.payload.decision]),
    [
      ['lead', 'contract_change'],
      ['architect', 'approve'],
    ],
  );
  assert.deepEqual(h.events('CONTRACT_CHANGED')[0].payload.files, ['src/contract.js']);
});

test('a rejected or failed contract change goes to a human', () => {
  const h = setup();
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'x' });
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'contract_change', request: 'r', ruling: 'r' },
  });
  h.finish(h.leaseOne('ARCHITECT_DECISION'), {
    outcome: 'decided',
    decision: { decision: 'reject', ruling: 'work within it' },
  });
  assert.match(
    h.taskRow('cli', 1).reason,
    /the architect rejected the contract change: work within it/,
  );

  const h2 = setup();
  h2.finish(h2.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'x' });
  h2.finish(h2.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'contract_change', request: 'r', ruling: 'r' },
  });
  h2.finish(h2.leaseOne('ARCHITECT_DECISION'), {
    outcome: 'decided',
    decision: { decision: 'approve', files: [{ path: 'src/other.js', content: '' }], ruling: 'r' },
  });
  assert.match(h2.taskRow('cli', 1).reason, /not contracts: src\/other\.js/);

  const h3 = setup();
  h3.finish(h3.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'x' });
  h3.finish(h3.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'contract_change', request: 'r', ruling: 'r' },
  });
  h3.finish(h3.leaseOne('ARCHITECT_DECISION'), {
    outcome: 'decided',
    decision: {
      decision: 'approve',
      files: [{ path: 'src/contract.js', content: 'z' }],
      ruling: 'r',
    },
  });
  applyContractResult(h3.store, 4_000, 'r1', { ok: false, output: 'breaks epic core\nmore' });
  assert.match(h3.taskRow('cli', 1).reason, /could not be applied: breaks epic core$/);
});

test('abort_epic stops the epic and the run waits for a human', () => {
  const h = setup();
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'x' });
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'abort_epic', reason: 'the approach cannot work' },
  });
  const cli = h.epicRow('cli');
  assert.equal(cli.status, 'ABORTED');
  assert.equal(h.taskRow('cli', 1).status, 'CANCELLED');
  assert.equal(h.taskRow('cli', 2).status, 'CANCELLED');
  h.finish(h.leaseOne('PLAN_EPIC'), { outcome: 'rejected', findings: 'x' });
  const run = h.store.get('SELECT * FROM runs');
  assert.equal(run.status, 'PAUSED');
  assert.match(run.reason, /epic cli .*the lead aborted it: the approach cannot work/);
  assert.throws(() => retryEntity(h.store, 1, cli.id), /only an escalated epic/);
});

test('a budget warns at 80%, pauses the run at 100%, and resumes when raised', () => {
  const h = setup({ budget: { usd: 0.05 } });
  const cost = (usd) => ({ costUsd: usd, inputTokens: 1, outputTokens: 1, model: 'm' });
  h.finish(h.leaseOne('PLAN_EPIC'), {
    outcome: 'approved',
    planText: CORE_PLAN,
    usage: cost(0.041),
  });
  assert.equal(h.events('BUDGET_WARNING').length, 1);
  assert.equal(h.store.get('SELECT status FROM runs').status, 'EXECUTING');
  const running = h.leaseOne('IMPLEMENT');
  h.finish(h.leaseOne('IMPLEMENT'), {
    outcome: 'done',
    headSha: SHA('h'),
    sessionID: 's',
    report: 'r',
    usage: cost(0.01),
  });
  let run = h.store.get('SELECT * FROM runs');
  assert.equal(run.status, 'PAUSED');
  assert.match(run.reason, /^budget: spent \$0\.05 of \$0\.05/);
  assert.deepEqual(h.s.lease('local', 10), [], 'nothing new while over budget');
  h.finish(running, { outcome: 'done', headSha: SHA('h'), sessionID: 's2', report: 'r' });
  assert.throws(() => h.s.resumeRun('r1'), /over budget/);
  assert.equal(h.s.resumeRun('r1', { addUsd: 1 }), true);
  run = h.store.get('SELECT * FROM runs');
  assert.equal(run.status, 'EXECUTING');
  assert.deepEqual(JSON.parse(run.budget_json), { usd: 1.05, tokens: null });
  assert.equal(run.budget_warned, 0);
  assert.equal(h.events('BUDGET_WARNING').length, 1);
});

test('a token budget works the same way', () => {
  const h = setup({ budget: { tokens: 100 } });
  h.finish(h.leaseOne('PLAN_EPIC'), {
    outcome: 'approved',
    planText: CORE_PLAN,
    usage: { costUsd: 0, inputTokens: 60, outputTokens: 40, model: 'm' },
  });
  assert.match(h.store.get('SELECT reason FROM runs').reason, /^budget: spent 100 of 100 tokens/);
});

test("status shows epics with progress and the run's rulings", () => {
  const h = setup();
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'x' });
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'revise_task', brief: 'b', ruling: 'clearer' },
  });
  const [run] = h.s.status();
  assert.deepEqual(
    run.epics.map((e) => [e.slug, e.status, e.merged, e.total]),
    [
      ['core', 'PLANNING', 0, 0],
      ['api', 'BLOCKED', 0, 0],
      ['cli', 'EXECUTING', 0, 2],
    ],
  );
  assert.equal(run.rulings.length, 1);
  assert.equal(run.rulings[0].payload.ruling, 'clearer');
  assert.deepEqual(run.budget, { usd: null, tokens: null });
  assert.equal(run.tasks[0].epic, 'cli');
});

test('a ruling whose glob is wider than the epic goes to a human', () => {
  const h = setup();
  h.store.run("UPDATE epics SET write_globs = ? WHERE slug = 'cli'", JSON.stringify(['src/cli/*']));
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck' });
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'revise_task', brief: 'b', files: ['src/cli/**'], ruling: 'r' },
  });
  const t = h.taskRow('cli', 1);
  assert.equal(t.status, 'ESCALATED');
  assert.match(t.reason, /would write src\/cli\/\*\*, outside epic cli/);
  assert.equal(h.events('RULING').length, 0);
});

test('a human retry in a run over budget resets the task but leaves the run paused', () => {
  const h = setup({ options: {}, budget: { usd: 1 } });
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck' });
  const t = h.taskRow('cli', 1);
  assert.equal(t.status, 'ESCALATED');
  h.store.run('UPDATE runs SET spent_micros = ?', 2_000_000);
  checkBudget(h.store, 4_000, 'r1');
  assert.equal(h.store.get('SELECT status FROM runs').status, 'PAUSED');
  retryEntity(h.store, 5_000, t.id);
  assert.equal(h.taskRow('cli', 1).status, 'READY');
  const run = h.store.get('SELECT status, reason FROM runs');
  assert.equal(run.status, 'PAUSED');
  assert.match(run.reason, /^budget: spent/);
  assert.equal(h.s.resumeRun('r1', { addUsd: 5 }), true);
  assert.equal(h.store.get('SELECT status FROM runs').status, 'EXECUTING');
  assert.equal(h.leaseOne('IMPLEMENT').taskId, t.id);
});

test('the architect approve ruling is recorded only once its checks pass, with epic and escalation', () => {
  const ask = (files) => {
    const h = setup();
    h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'x' });
    h.finish(h.leaseOne('ADJUDICATE'), {
      outcome: 'decided',
      decision: { decision: 'contract_change', request: 'r', ruling: 'r' },
    });
    h.finish(h.leaseOne('ARCHITECT_DECISION'), {
      outcome: 'decided',
      decision: { decision: 'approve', files, ruling: 'r' },
    });
    return h.events('RULING').filter((e) => e.payload.by === 'architect');
  };
  assert.deepEqual(ask([{ path: 'src/other.js', content: '' }]), [], 'refused: no approve ruling');
  const [ok] = ask([{ path: 'src/contract.js', content: 'z' }]);
  assert.equal(ok.payload.decision, 'approve');
  assert.equal(ok.payload.epic, 'cli');
  assert.match(ok.payload.escalation, /waiting for the architect/);
});

test('a zero budget pauses the run before anything is leased', () => {
  const h = setup({ budget: { usd: 0 } });
  const run = h.store.get('SELECT * FROM runs');
  assert.equal(run.status, 'PAUSED');
  assert.match(run.reason, /^budget:/);
  assert.deepEqual(h.s.lease('local', 10), []);
  assert.equal(h.s.resumeRun('r1', { addUsd: 1 }), true);
  assert.ok(h.s.lease('local', 10).length > 0);
});

test('resume raises a running run budget and leaves a finished run alone', () => {
  const h = setup({ budget: { usd: 5 } });
  assert.equal(h.s.resumeRun('r1'), false, 'nothing to resume');
  assert.equal(h.s.resumeRun('r1', { addUsd: 1 }), 'raised');
  assert.equal(JSON.parse(h.store.get('SELECT budget_json FROM runs').budget_json).usd, 6);
  h.s.cancelRun('r1');
  assert.equal(h.s.resumeRun('r1', { addUsd: 1 }), false);
  assert.equal(JSON.parse(h.store.get('SELECT budget_json FROM runs').budget_json).usd, 6);
});

test('a planning job starts from the epic tip as it is when leased', () => {
  const h = setup();
  const core = h.epicRow('core');
  h.store.run('UPDATE epics SET tip_sha = ? WHERE id = ?', SHA('m'), core.id);
  assert.equal(h.leaseOne('PLAN_EPIC', (j) => j.epicId === core.id).input.startSha, SHA('m'));
});

/** Take cli task 1 through the lead's contract_change to the architect's job. */
const toArchitect = (h) => {
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'needs a field' });
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'contract_change', request: 'Add a field.', ruling: 'gap' },
  });
  return h.leaseOne('ARCHITECT_DECISION');
};
const approve = { decision: 'approve', files: [{ path: 'src/contract.js', content: 'y\n' }] };

test('a task waiting for its approved contract change cannot be retried', () => {
  const h = setup();
  h.finish(toArchitect(h), { outcome: 'decided', decision: { ...approve, ruling: 'ok' } });
  const t1 = h.taskRow('cli', 1).id;
  assert.throws(() => retryEntity(h.store, 5_000, t1), /waiting for its approved contract change/);
  applyContractResult(h.store, 5_000, 'r1', { ok: false, output: 'checks failed' });
  assert.equal(retryEntity(h.store, 6_000, t1).kind, 'task', 'a failed change can be retried');
});

test('an architect approval made against contracts that changed since goes to a human', () => {
  const h = setup();
  const arch = toArchitect(h);
  assert.equal(arch.input.contractVersion, 0);
  h.store.run(
    "INSERT INTO events (run_id, entity, entity_id, type, payload, at) VALUES ('r1', 'RUN', 'r1', 'CONTRACT_CHANGED', '{}', 4000)",
  );
  h.finish(arch, { outcome: 'decided', decision: { ...approve, ruling: 'ok' } });
  assert.equal(nextContractChange(h.store), undefined);
  assert.match(h.taskRow('cli', 1).reason, /contracts changed while the architect was deciding/);
});

test('a decision the node could not read goes to a human with the reason', () => {
  const h = setup();
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck' });
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: null,
    problems: ['no valid decision after a retry: no <<<SWARM-DECISION block'],
  });
  const t = h.taskRow('cli', 1);
  assert.equal(t.status, 'ESCALATED');
  assert.match(t.reason, /ruling was invalid: no valid decision after a retry/);
  assert.equal(h.store.get("SELECT COUNT(*) AS c FROM jobs WHERE kind = 'ADJUDICATE'").c, 1);
});

test('accept goes to a human when another task now holds the same files', () => {
  const h = setup({
    epicPlans: {
      cli: { title: 'CLI', tasks: [task(1, ['src/cli/a.js']), task(2, ['src/cli/a.js'])] },
    },
  });
  // Either task may lease first; the other waits on its lock.
  const first = h.leaseOne('IMPLEMENT', (j) => j.epicId === h.epicRow('cli').id);
  const a = first.taskId;
  const [b] = [1, 2].map((n) => h.taskRow('cli', n)).filter((t) => t.id !== a);
  h.finish(first, { outcome: 'done', headSha: SHA('h'), sessionID: 's', report: 'r' });
  for (let round = 0; round <= 5; round += 1) {
    const review = h.leaseOne(
      null,
      (j) => j.taskId === a && ['REVIEW', 'RE_REVIEW'].includes(j.kind),
    );
    h.finish(review, { outcome: 'changes', findings: 'Important: naming' });
    if (round < 5) {
      h.finish(
        h.leaseOne('FIX', (j) => j.taskId === a),
        { outcome: 'done', headSha: SHA('h'), sessionID: 's', report: 'r' },
      );
    }
  }
  assert.equal(h.store.get('SELECT status FROM tasks WHERE id = ?', a).status, 'ESCALATED');
  h.leaseOne('IMPLEMENT', (j) => j.taskId === b.id);
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'accept', ruling: 'a — b — c' },
  });
  const t = h.store.get('SELECT * FROM tasks WHERE id = ?', a);
  assert.equal(t.status, 'ESCALATED');
  assert.match(t.reason, new RegExp(`task ${b.n} now holds its files`));
});

test("accept goes to a human while an epic's running final fix holds the same files", () => {
  const h = setup();
  const t1 = h.taskRow('cli', 1).id;
  h.finish(
    h.leaseOne('IMPLEMENT', (j) => j.taskId === t1),
    { outcome: 'done', headSha: SHA('h'), sessionID: 's', report: 'r' },
  );
  for (let round = 0; round <= 5; round += 1) {
    const review = h.leaseOne(
      null,
      (j) => j.taskId === t1 && ['REVIEW', 'RE_REVIEW'].includes(j.kind),
    );
    h.finish(review, { outcome: 'changes', findings: 'Important: naming' });
    if (round < 5) {
      h.finish(
        h.leaseOne('FIX', (j) => j.taskId === t1),
        { outcome: 'done', headSha: SHA('h'), sessionID: 's', report: 'r' },
      );
    }
  }
  assert.equal(h.taskRow('cli', 1).status, 'ESCALATED');
  // A final fix of another epic, leased and holding a lock over the task's file.
  const core = h.epicRow('core');
  const fixId = insertJob(h.store, 5_000, {
    runId: 'r1',
    epicId: core.id,
    kind: 'FINAL_FIX',
    agent: 'implementer',
    input: { writeGlobs: ['src/cli/**'] },
  });
  h.store.run("UPDATE jobs SET status = 'LEASED' WHERE id = ?", fixId);
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'accept', ruling: 'a — b — c' },
  });
  const t = h.taskRow('cli', 1);
  assert.equal(t.status, 'ESCALATED');
  assert.match(t.reason, /epic core's final fix now holds its files/);
});
