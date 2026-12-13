import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../../swarm/store.js';
import { createScheduler } from '../../swarm/scheduler.js';
import superagent from '../../packs/superagent/index.js';
import {
  applyJobResult,
  applyMergeResult,
  applyIntegrateResult,
  retryEntity,
  nextMergeCandidate,
  nextIntegration,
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

const setup = (tasks) => {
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
  s.createRun({ runId: 'r1', planPath: 'p.md', plan: { title: 'P', tasks }, baseSha: SHA('0') });
  const taskRow = (n) => store.get('SELECT * FROM tasks WHERE n = ?', n);
  // Leased jobs wait in a pool until a test step asks for their kind.
  const pool = [];
  const leaseOne = (kind) => {
    pool.push(...s.lease('local', 10));
    const i = pool.findIndex((j) => !kind || j.kind === kind);
    assert.ok(i >= 0, `expected a ${kind ?? 'any'} job`);
    return pool.splice(i, 1)[0];
  };
  const finish = (job, result) => s.complete('local', job.id, job.epoch, result);
  return { store, s, clock, taskRow, leaseOne, finish };
};

test('implement → review → approve → queued → merged unblocks dependents', () => {
  const { store, taskRow, leaseOne, finish } = setup([task(1, ['a.js']), task(2, ['b.js'], [1])]);
  finish(leaseOne('IMPLEMENT'), {
    outcome: 'done',
    headSha: SHA('1'),
    sessionID: 'ses_1',
    report: 'r',
  });
  assert.equal(taskRow(1).status, 'IN_REVIEW');
  const review = leaseOne('REVIEW');
  assert.equal(review.agent, 'task-reviewer');
  assert.equal(review.input.base, SHA('0'));
  assert.equal(review.input.head, SHA('1'));
  finish(review, { outcome: 'approve', findings: 'ok' });
  assert.equal(taskRow(1).status, 'QUEUED');
  assert.equal(nextMergeCandidate(store).n, 1);
  applyMergeResult(store, 2_000, taskRow(1).id, { ok: true, mergeSha: SHA('m') });
  assert.equal(taskRow(1).status, 'MERGED');
  assert.equal(taskRow(2).status, 'READY');
  const t2 = leaseOne('IMPLEMENT');
  assert.equal(t2.input.forkSha, SHA('m'), 'dependents fork from the new epic tip');
});

test('fix rounds resume the implementer, then go deep, then escalate', () => {
  const { store, taskRow, leaseOne, finish, clock } = setup([task(1, ['a.js'])]);
  finish(leaseOne('IMPLEMENT'), { outcome: 'done', headSha: SHA('1'), sessionID: 'ses_1' });
  finish(leaseOne('REVIEW'), { outcome: 'changes', findings: 'F1' });
  for (let round = 1; round <= 5; round += 1) {
    clock.t += 120_000; // past the affinity window
    const fix = leaseOne('FIX');
    assert.equal(fix.input.round, round);
    if (round <= 3) {
      assert.equal(fix.agent, 'implementer');
      assert.equal(fix.input.resumeSession, 'ses_1');
    } else {
      assert.equal(fix.agent, 'implementer-deep');
      assert.equal(fix.input.resumeSession, null);
    }
    assert.equal(fix.input.forkSha, SHA('0'));
    finish(fix, { outcome: 'done', headSha: SHA(String(round + 1)), sessionID: 'ses_1' });
    const re = leaseOne('RE_REVIEW');
    assert.equal(re.input.fixBase, fix.input.startSha);
    finish(re, { outcome: 'changes', findings: `F${round + 1}` });
  }
  assert.equal(taskRow(1).status, 'ESCALATED');
  assert.match(taskRow(1).reason, /5 fix rounds/);
  const run = store.get('SELECT status, reason FROM runs');
  assert.equal(run.status, 'PAUSED');
  assert.match(run.reason, /waiting on a human: task 1/);
});

test('gate failures and timeouts become fix rounds; blocked escalates', () => {
  const { taskRow, leaseOne, finish } = setup([task(1, ['a.js']), task(2, ['b.js'])]);
  const jobs = [leaseOne('IMPLEMENT'), leaseOne('IMPLEMENT')];
  const [j1, j2] = jobs.sort((a, b) => a.input.n - b.input.n);
  finish(j1, { outcome: 'gate_failed', headSha: SHA('1'), findings: 'Scope check failed' });
  assert.equal(taskRow(1).status, 'FIXING');
  assert.equal(taskRow(1).findings, 'Scope check failed');
  finish(j2, { outcome: 'blocked', headSha: SHA('0'), report: 'Need the API key format\nmore' });
  assert.equal(taskRow(2).status, 'ESCALATED');
  assert.match(taskRow(2).reason, /Need the API key format/);
});

test('merge conflicts escalate; failed merged checks go back to fixing', () => {
  const { store, taskRow, leaseOne, finish } = setup([task(1, ['a.js']), task(2, ['b.js'])]);
  for (const job of [leaseOne('IMPLEMENT'), leaseOne('IMPLEMENT')]) {
    finish(job, { outcome: 'done', headSha: SHA('1'), sessionID: 's' });
  }
  for (const job of [leaseOne('REVIEW'), leaseOne('REVIEW')]) finish(job, { outcome: 'approve' });
  applyMergeResult(store, 3_000, taskRow(1).id, { ok: false, conflict: true, files: ['a.js'] });
  assert.equal(taskRow(1).status, 'ESCALATED');
  assert.match(taskRow(1).reason, /merge conflict in a.js/);
  applyMergeResult(store, 3_000, taskRow(2).id, { ok: false, verifyFailed: true, output: 'boom' });
  assert.equal(taskRow(2).status, 'FIXING');
  assert.match(taskRow(2).findings, /merged tree failed its check:\nboom/);
});

test('final review, one final fix, re-review, integration, done', () => {
  const { store, taskRow, leaseOne, finish } = setup([task(1, ['a.js']), task(2, ['src/**'])]);
  for (const job of [leaseOne('IMPLEMENT'), leaseOne('IMPLEMENT')]) {
    finish(job, { outcome: 'done', headSha: SHA('1') });
  }
  for (const job of [leaseOne('REVIEW'), leaseOne('REVIEW')]) finish(job, { outcome: 'approve' });
  applyMergeResult(store, 4_000, taskRow(1).id, { ok: true, mergeSha: SHA('a') });
  applyMergeResult(store, 4_000, taskRow(2).id, { ok: true, mergeSha: SHA('b') });
  const epic = () => store.get('SELECT * FROM epics');
  assert.equal(epic().status, 'FINAL_REVIEW');
  const final = leaseOne('FINAL_REVIEW');
  assert.equal(final.agent, 'code-reviewer');
  assert.deepEqual([final.input.base, final.input.head], [SHA('0'), SHA('b')]);
  finish(final, { outcome: 'changes', findings: 'naming' });
  const fix = leaseOne('FINAL_FIX');
  assert.deepEqual(fix.input.writeGlobs.sort(), ['a.js', 'src/**']);
  assert.equal(fix.input.startSha, SHA('b'));
  finish(fix, { outcome: 'done', headSha: SHA('c') });
  assert.equal(epic().status, 'FINAL_RE_REVIEW');
  const re = leaseOne('FINAL_REVIEW');
  assert.equal(re.agent, 're-reviewer');
  finish(re, { outcome: 'changes', findings: 'still naming' });
  assert.equal(epic().status, 'INTEGRATING');
  assert.equal(epic().final_head, SHA('c'));
  assert.ok(
    store.get("SELECT 1 AS x FROM events WHERE type = 'RULING'"),
    'residual findings ruled on',
  );
  assert.equal(nextIntegration(store).id, epic().id);
  assert.deepEqual(
    applyIntegrateResult(store, 5_000, epic().id, { ok: true, tipSha: SHA('c'), runSha: SHA('d') }),
    {
      runDone: true,
    },
  );
  assert.equal(store.get('SELECT status FROM runs').status, 'DONE');
});

test('an escalated task can be retried from scratch', () => {
  const { store, taskRow, leaseOne, finish } = setup([task(1, ['a.js'])]);
  finish(leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck' });
  assert.equal(store.get('SELECT status FROM runs').status, 'PAUSED');
  assert.throws(() => retryEntity(store, 6_000, 'nope'), /no task or epic/);
  assert.deepEqual(retryEntity(store, 6_000, taskRow(1).id), { kind: 'task', n: 1 });
  assert.equal(taskRow(1).status, 'READY');
  assert.equal(taskRow(1).fork_sha, null);
  assert.equal(store.get('SELECT status FROM runs').status, 'EXECUTING');
  assert.equal(leaseOne('IMPLEMENT').input.n, 1);
  assert.throws(() => retryEntity(store, 6_000, taskRow(1).id), /only an escalated task/);
});
