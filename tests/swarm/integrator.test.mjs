import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { git, gitOut } from '../../swarm/git.js';
import { openStore } from '../../swarm/store.js';
import { createScheduler } from '../../swarm/scheduler.js';
import superagent from '../../packs/superagent/index.js';
import { applyJobResult } from '../../packs/superagent/transitions.js';
import {
  ensureExchange,
  fetchBase,
  createRunRefs,
  epicBranch,
  runBranch,
} from '../../swarm/exchange.js';
import { createIntegrator } from '../../packs/superagent/integrator.js';
import { createSemaphore } from '../../swarm/semaphore.js';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

const SETTINGS = {
  verify: null,
  setup: null,
  setupCache: [],
  setupKeyFiles: [],
  protected: [],
  maxChangedFiles: 100,
};
const task = (n, writeGlobs, deps = [], verify = null) => ({
  n,
  title: `T${n}`,
  brief: `b${n}`,
  writeGlobs,
  readGlobs: [],
  verify,
  deps,
});

const setup = async (tasks, settings = {}) => {
  const repo = await makeRepo();
  writeFile(repo, 'shared.txt', 'one\ntwo\nthree\n');
  await commitAll(repo, 'base');
  const swarmDir = path.join(tmpDir('swarm-int'), '.superswarm');
  const exchange = await ensureExchange({ repoRoot: repo, swarmDir });
  const baseSha = await fetchBase({ exchange, repoRoot: repo, runId: 'r1' });
  await createRunRefs({ exchange, runId: 'r1', baseSha, epicSlug: 'main' });
  const store = openStore(':memory:');
  const scheduler = createScheduler({
    workflow: superagent,
    store,
    leaseMs: 90_000,
    deadlinesMin: {},
    applyResult: applyJobResult,
  });
  scheduler.createRun({ runId: 'r1', planPath: 'p.md', plan: { title: 'P', tasks }, baseSha });
  const done = [];
  const integrator = createIntegrator({
    store,
    exchange,
    swarmDir,
    settings: { ...SETTINGS, ...settings },
    verifySem: createSemaphore(1),
    setupCacheRoot: tmpDir('swarm-setup'),
    onRunDone: (runId) => done.push(runId),
  });
  const clone = tmpDir('swarm-clone');
  await git(clone, ['clone', '-q', exchange, '.']);

  /** Commit `files` on top of `sha` and push the result to the exchange. */
  const commitOn = async (sha, files) => {
    await git(clone, ['fetch', '-q', 'origin', '+refs/*:refs/remotes/all/*']);
    await git(clone, ['checkout', '-q', '--detach', sha]);
    for (const [rel, text] of Object.entries(files)) writeFile(clone, rel, text);
    const head = await commitAll(clone, `edit ${Object.keys(files).join(' ')}`);
    await git(clone, ['push', '-q', 'origin', `HEAD:refs/test/${head}`]);
    return head;
  };
  const leased = [];
  /** Lease task n's implement job, commit `files`, and get it approved: QUEUED. */
  const approve = async (n, files) => {
    leased.push(...scheduler.lease('local', 10));
    const i = leased.findIndex((j) => j.kind === 'IMPLEMENT' && j.input.n === n);
    const [job] = leased.splice(i, 1);
    const head = await commitOn(job.input.forkSha, files);
    scheduler.complete('local', job.id, job.epoch, {
      outcome: 'done',
      headSha: head,
      sessionID: 's',
    });
    leased.push(...scheduler.lease('local', 10));
    const r = leased.findIndex((j) => j.kind === 'REVIEW' && j.input.n === n);
    const [review] = leased.splice(r, 1);
    scheduler.complete('local', review.id, review.epoch, { outcome: 'approve' });
    return head;
  };
  const taskRow = (n) => store.get('SELECT * FROM tasks WHERE n = ?', n);
  const epicRow = () => store.get('SELECT * FROM epics');
  const epicTip = () => gitOut(exchange, ['rev-parse', `refs/heads/${epicBranch('r1', 'main')}`]);
  return {
    store,
    scheduler,
    exchange,
    integrator,
    approve,
    commitOn,
    taskRow,
    epicRow,
    epicTip,
    done,
    leased,
    baseSha,
  };
};

test('approved tasks merge one at a time and unblock their dependents', async () => {
  const s = await setup([task(1, ['a.txt']), task(2, ['b.txt']), task(3, ['c.txt'], [1])]);
  const h1 = await s.approve(1, { 'a.txt': 'a\n' });
  const h2 = await s.approve(2, { 'b.txt': 'b\n' });
  await s.integrator.kick();
  assert.equal(s.taskRow(1).status, 'MERGED');
  assert.equal(s.taskRow(2).status, 'MERGED');
  const tip = await s.epicTip();
  assert.equal(s.epicRow().tip_sha, tip);
  for (const h of [h1, h2])
    assert.equal(
      (await git(s.exchange, ['merge-base', '--is-ancestor', h, tip], { allowFail: true })).code,
      0,
    );
  assert.equal(
    await gitOut(s.exchange, ['rev-list', '--merges', '--count', tip]),
    '2',
    'one --no-ff merge per task',
  );
  assert.equal(s.taskRow(3).status, 'READY', 'task 3 was unblocked');
  const [next] = s.scheduler.lease('local', 1);
  assert.equal(next.input.forkSha, tip, 'task 3 forks from the merged tip');
});

test('a conflicting merge escalates the task and leaves the branch alone', async () => {
  // The scheduler never runs overlapping tasks side by side, so a conflict
  // means the plan's file lists were wrong. Stage one by hand: task 2 forks
  // from the old tip after task 1 changed the same lines.
  const s = await setup([task(1, ['shared.txt']), task(2, ['other.txt'])]);
  const tipBefore = await s.epicTip();
  await s.approve(1, { 'shared.txt': 'ONE\ntwo\nthree\n' });
  await s.integrator.kick();
  assert.equal(s.taskRow(1).status, 'MERGED');
  const head2 = await s.commitOn(tipBefore, { 'shared.txt': 'uno\ntwo\nthree\n' });
  s.store.run(
    "UPDATE tasks SET status = 'QUEUED', write_globs = '[\"shared.txt\"]', fork_sha = ?, head_sha = ?, queued_at = 1 WHERE n = 2",
    tipBefore,
    head2,
  );
  const tip = await s.epicTip();
  await s.integrator.kick();
  assert.equal(s.taskRow(2).status, 'ESCALATED');
  assert.match(s.taskRow(2).reason, /merge conflict in shared\.txt/);
  assert.equal(await s.epicTip(), tip);
});

test('a merged tree that fails its check sends the task to a fix round', async () => {
  const s = await setup([task(1, ['a.txt'], [], 'grep -q good a.txt')]);
  await s.approve(1, { 'a.txt': 'bad\n' });
  const tip = await s.epicTip();
  await s.integrator.kick();
  assert.equal(s.taskRow(1).status, 'FIXING');
  assert.match(s.taskRow(1).findings, /The merged tree failed its check/);
  assert.equal(await s.epicTip(), tip);
});

test('a merge that happened before a crash is recorded, not repeated', async () => {
  const s = await setup([task(1, ['a.txt'])]);
  const head = await s.approve(1, { 'a.txt': 'a\n' });
  // Simulate a crash after the ref moved but before the DB heard of it.
  await git(s.exchange, ['update-ref', `refs/heads/${epicBranch('r1', 'main')}`, head]);
  await s.integrator.kick();
  assert.equal(s.taskRow(1).status, 'MERGED');
  assert.equal(s.epicRow().tip_sha, head);
});

test('after the final review the epic merges into the run branch and the run is done', async () => {
  const s = await setup([task(1, ['a.txt'])], { verify: 'test -f a.txt' });
  await s.approve(1, { 'a.txt': 'a\n' });
  await s.integrator.kick();
  assert.equal(s.epicRow().status, 'FINAL_REVIEW');
  const [final] = s.scheduler.lease('local', 1);
  assert.equal(final.kind, 'FINAL_REVIEW');
  s.scheduler.complete('local', final.id, final.epoch, { outcome: 'approve' });
  await s.integrator.kick();
  assert.equal(s.epicRow().status, 'INTEGRATED');
  assert.equal(s.store.get('SELECT status FROM runs').status, 'DONE');
  const runTip = await gitOut(s.exchange, ['rev-parse', `refs/heads/${runBranch('r1')}`]);
  assert.equal(await gitOut(s.exchange, ['rev-parse', `${runTip}^2`]), await s.epicTip());
  assert.deepEqual(s.done, ['r1']);
});

test('an approved final fix moves the epic branch before integration', async () => {
  const s = await setup([task(1, ['a.txt'])]);
  await s.approve(1, { 'a.txt': 'a\n' });
  await s.integrator.kick();
  const [final] = s.scheduler.lease('local', 1);
  s.scheduler.complete('local', final.id, final.epoch, {
    outcome: 'changes',
    findings: 'a is thin',
  });
  const [fix] = s.scheduler.lease('local', 1);
  assert.equal(fix.kind, 'FINAL_FIX');
  const fixed = await s.commitOn(fix.input.startSha, { 'a.txt': 'a, better\n' });
  s.scheduler.complete('local', fix.id, fix.epoch, { outcome: 'done', headSha: fixed });
  const [again] = s.scheduler.lease('local', 1);
  s.scheduler.complete('local', again.id, again.epoch, { outcome: 'approve' });
  await s.integrator.kick();
  assert.equal(await s.epicTip(), fixed);
  assert.equal(s.store.get('SELECT status FROM runs').status, 'DONE');
});

test('a final fix outside the epic write globs is refused by the broker', async () => {
  const s = await setup([task(1, ['a.txt'])]);
  await s.approve(1, { 'a.txt': 'a\n' });
  await s.integrator.kick();
  const [final] = s.scheduler.lease('local', 1);
  s.scheduler.complete('local', final.id, final.epoch, { outcome: 'changes', findings: 'thin' });
  const [fix] = s.scheduler.lease('local', 1);
  const tip = await s.epicTip();
  const sneaky = await s.commitOn(fix.input.startSha, { 'a.txt': 'a2\n', 'other.txt': 'x\n' });
  s.scheduler.complete('local', fix.id, fix.epoch, { outcome: 'done', headSha: sneaky });
  const [again] = s.scheduler.lease('local', 1);
  s.scheduler.complete('local', again.id, again.epoch, { outcome: 'approve' });
  await s.integrator.kick();
  assert.equal(await s.epicTip(), tip, 'the epic branch did not move');
  const epic = s.store.get('SELECT status, final_findings FROM epics');
  assert.equal(epic.status, 'ESCALATED');
  assert.equal(s.store.get('SELECT status FROM runs').status, 'PAUSED');
  const events = s.store.all("SELECT payload FROM events WHERE type = 'ESCALATED'");
  assert.match(events.map((e) => e.payload).join(), /scope: .*other\.txt/);
});
