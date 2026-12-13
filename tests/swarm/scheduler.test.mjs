import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../../swarm/store.js';
import { createScheduler, StaleLeaseError, newRunId } from '../../swarm/scheduler.js';
import superagent from '#superagent-pack/index.js';

const BASE = 'a'.repeat(40);
const task = (n, writeGlobs, deps = []) => ({
  n,
  title: `T${n}`,
  brief: `### Task ${n}: T${n}`,
  writeGlobs,
  readGlobs: [],
  verify: null,
  deps,
});

const setup = (tasks, opts = {}) => {
  const clock = { t: 1_000_000 };
  const results = [];
  const store = openStore(':memory:');
  const scheduler = createScheduler({
    workflow: superagent,
    store,
    now: () => clock.t,
    leaseMs: 90_000,
    deadlinesMin: { IMPLEMENT: 45, FIX: 45, REVIEW: 15 },
    applyResult: (r) => results.push(r),
    ...opts,
  });
  const runId = scheduler.createRun({
    runId: 'r1',
    planPath: 'docs/plan.md',
    plan: { title: 'Plan', tasks },
    baseSha: BASE,
  });
  return { store, scheduler, clock, results, runId };
};

test('newRunId is ref-safe and unique', () => {
  assert.match(
    newRunId('docs/superagent/plans/2026-12-09 My Plan!.md'),
    /^2026-12-09-my-plan-[0-9a-f]{6}$/,
  );
});

test('createRun blocks dependent tasks and queues roots by critical path', () => {
  const { store } = setup([task(1, ['a.js']), task(2, ['b.js'], [1]), task(3, ['c.js'])]);
  const rows = store.all('SELECT n, status, priority FROM tasks ORDER BY n');
  assert.deepEqual(
    rows.map((r) => [r.n, r.status, r.priority]),
    [
      [1, 'READY', 2],
      [2, 'BLOCKED', 1],
      [3, 'READY', 1],
    ],
  );
  assert.equal(store.get("SELECT COUNT(*) AS c FROM jobs WHERE kind = 'IMPLEMENT'").c, 2);
});

test('lease hands out the longest chain first and pins the fork', () => {
  const { scheduler, store } = setup([
    task(1, ['a.js']),
    task(2, ['b.js'], [1]),
    task(3, ['c.js']),
  ]);
  const [first] = scheduler.lease('local', 1);
  assert.equal(first.kind, 'IMPLEMENT');
  assert.equal(first.input.n, 1);
  assert.equal(first.input.startSha, BASE);
  assert.equal(first.input.forkSha, BASE);
  assert.equal(first.epoch, 1);
  const t1 = store.get('SELECT status, fork_sha FROM tasks WHERE n = 1');
  assert.deepEqual({ ...t1 }, { status: 'IMPLEMENTING', fork_sha: BASE });
  assert.equal(scheduler.lease('local', 5).length, 1, 'only task 3 is left ready');
});

test('overlapping write globs are never in flight together until merged', () => {
  // Task 4 depends on task 1, which gives task 1 the higher priority, so it leases first.
  const { scheduler, store } = setup([
    task(1, ['src/**']),
    task(2, ['src/a.js']),
    task(3, ['lib/x.js']),
    task(4, ['docs/x.md'], [1]),
  ]);
  const leased = scheduler
    .lease('local', 5)
    .map((j) => j.input.n)
    .sort();
  assert.deepEqual(leased, [1, 3]);
  store.run("UPDATE tasks SET status = 'QUEUED' WHERE n = 1");
  assert.equal(scheduler.lease('local', 5).length, 0, 'still locked while queued');
  store.run("UPDATE tasks SET status = 'MERGED' WHERE n = 1");
  assert.deepEqual(
    scheduler.lease('local', 5).map((j) => j.input.n),
    [2],
  );
});

test('a job preferring another node waits out the affinity window', () => {
  const { scheduler, store, clock } = setup([task(1, ['a.js'])]);
  store.run('DELETE FROM jobs');
  store.run(
    `INSERT INTO jobs (id, run_id, task_id, kind, agent, status, priority, input_json, created_at, updated_at)
     VALUES ('job_fix', 'r1', (SELECT id FROM tasks WHERE n = 1), 'FIX', 'implementer', 'READY', 5, ?, ?, ?)`,
    JSON.stringify({ writeGlobs: ['a.js'], preferNode: 'other' }),
    clock.t,
    clock.t,
  );
  assert.equal(scheduler.lease('local', 1).length, 0);
  clock.t += 61_000;
  assert.equal(scheduler.lease('local', 1)[0].id, 'job_fix');
});

test('heartbeat renews held leases and reports lost ones', () => {
  const { scheduler, clock } = setup([task(1, ['a.js'])]);
  const [job] = scheduler.lease('local', 1);
  clock.t += 60_000;
  assert.deepEqual(scheduler.heartbeat('local', [{ id: job.id, epoch: job.epoch }]), {
    renewed: [job.id],
    lost: [],
  });
  clock.t += 60_000;
  assert.equal(scheduler.reap(), 0, 'renewed lease has not expired');
  assert.deepEqual(scheduler.heartbeat('local', [{ id: job.id, epoch: job.epoch + 1 }]).lost, [
    job.id,
  ]);
});

test('complete fences stale epochs and applies results once', () => {
  const { scheduler, store, clock, results } = setup([task(1, ['a.js'])]);
  scheduler.registerNode({
    id: 'local',
    name: 'here',
    isLocal: true,
    maxAgentJobs: 4,
    maxVerify: 2,
    versions: {},
  });
  const [job] = scheduler.lease('local', 1);
  clock.t += 91_000;
  assert.equal(scheduler.reap(), 1);
  const [again] = scheduler.lease('local', 1);
  assert.equal(again.epoch, job.epoch + 1);
  assert.throws(
    () => scheduler.complete('local', job.id, job.epoch, { outcome: 'done' }),
    StaleLeaseError,
  );
  scheduler.complete('local', again.id, again.epoch, {
    outcome: 'done',
    usage: { model: 'm', inputTokens: 10, outputTokens: 5, costUsd: 0.25 },
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].job.lease_node, 'local');
  assert.equal(store.get('SELECT status FROM jobs WHERE id = ?', job.id).status, 'DONE');
  const run = store.get('SELECT spent_micros, spent_tokens FROM runs');
  assert.deepEqual({ ...run }, { spent_micros: 250000, spent_tokens: 15 });
});

test('too many infrastructure retries escalate and pause an idle run', () => {
  const { scheduler, store, clock } = setup([task(1, ['a.js'])]);
  for (let i = 0; i < 4; i += 1) {
    const [job] = scheduler.lease('local', 1);
    scheduler.failJob('local', job.id, job.epoch, 'runner crashed');
    clock.t += 1;
  }
  assert.equal(store.get('SELECT status FROM tasks').status, 'ESCALATED');
  const run = store.get('SELECT status, reason FROM runs');
  assert.equal(run.status, 'PAUSED');
  assert.match(run.reason, /task 1 .*infrastructure: node reported: runner crashed/);
});

test('after a restart, local leases requeue and remote ones get grace', () => {
  const { scheduler, store, clock } = setup([task(1, ['a.js']), task(2, ['b.js'])]);
  const [local] = scheduler.lease('local', 1);
  const [remote] = scheduler.lease('node_x', 1);
  assert.deepEqual(scheduler.recoverAfterRestart(120_000), { requeued: 1, extended: 1 });
  assert.equal(store.get('SELECT status FROM jobs WHERE id = ?', local.id).status, 'READY');
  const r = store.get('SELECT status, lease_expires_at FROM jobs WHERE id = ?', remote.id);
  assert.deepEqual({ ...r }, { status: 'LEASED', lease_expires_at: clock.t + 120_000 });
});

test('pause stops leasing; cancel cancels everything', () => {
  const { scheduler, store } = setup([task(1, ['a.js']), task(2, ['b.js'])]);
  scheduler.pauseRun('r1');
  assert.equal(scheduler.lease('local', 5).length, 0);
  scheduler.resumeRun('r1');
  const [job] = scheduler.lease('local', 1);
  scheduler.cancelRun('r1');
  assert.equal(store.get('SELECT status FROM runs').status, 'CANCELLED');
  assert.equal(store.get("SELECT COUNT(*) AS c FROM jobs WHERE status != 'CANCELLED'").c, 0);
  assert.deepEqual(scheduler.heartbeat('local', [{ id: job.id, epoch: job.epoch }]).lost, [job.id]);
});

test('a pack describeRun cannot overwrite engine-owned run fields', () => {
  const workflow = {
    ...superagent,
    describeRun: () => ({
      leased: [],
      status: 'BOGUS',
      id: 'evil',
      budget: { usd: 999, tokens: 999 },
      budget_json: '{}',
    }),
  };
  const { scheduler, store } = setup([task(1, ['a.js'])], { workflow });
  const [run] = scheduler.status();
  assert.equal(run.id, 'r1');
  assert.equal(run.status, 'EXECUTING');
  assert.deepEqual(run.budget, { usd: null, tokens: null });
  assert.equal(run.budget_json, JSON.stringify({ usd: null, tokens: null }));
  assert.deepEqual(run.leased, []);
  // createRun's pack identity is the loaded pack's, never the caller's:
  // extra fields land in initRun's `...rest`, the INSERT writes its own.
  scheduler.createRun({
    runId: 'r2',
    planPath: 'docs/plan.md',
    plan: { title: 'Plan', tasks: [task(1, ['a.js'])] },
    baseSha: BASE,
    workflow: 'evil',
    workflow_version: '0',
  });
  const stored = store.get('SELECT workflow, workflow_version FROM runs WHERE id = ?', 'r2');
  assert.equal(stored.workflow, 'superagent');
  assert.equal(stored.workflow_version, superagent.version);
});

test('status lists runs with their tasks and leased jobs', () => {
  const { scheduler } = setup([task(1, ['a.js'])]);
  scheduler.lease('local', 1);
  const [run] = scheduler.status();
  assert.equal(run.id, 'r1');
  assert.equal(run.tasks[0].status, 'IMPLEMENTING');
  assert.equal(run.leased.length, 1);
});

test('a failed job still spends: failJob adds its usage and can pause the run', () => {
  const { scheduler, store } = setup([task(1, ['a.js'])], {});
  store.run('UPDATE runs SET budget_json = ?', JSON.stringify({ usd: 1, tokens: null }));
  const [job] = scheduler.lease('local', 1);
  scheduler.failJob('local', job.id, job.epoch, 'no verdict', {
    model: 'm',
    inputTokens: 10,
    outputTokens: 5,
    costUsd: 0.4,
  });
  let run = store.get('SELECT status, spent_micros, spent_tokens FROM runs');
  assert.deepEqual({ ...run }, { status: 'EXECUTING', spent_micros: 400000, spent_tokens: 15 });
  assert.equal(store.get('SELECT COUNT(*) AS c FROM usage').c, 1);
  const [again] = scheduler.lease('local', 1);
  scheduler.failJob('local', again.id, again.epoch, 'no verdict', {
    model: 'm',
    inputTokens: 1,
    outputTokens: 1,
    costUsd: 0.7,
  });
  run = store.get('SELECT status, reason, spent_micros FROM runs');
  assert.equal(run.status, 'PAUSED');
  assert.match(run.reason, /budget/);
  assert.equal(run.spent_micros, 1100000);
});
