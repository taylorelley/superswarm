import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { git, gitOut, isAncestor } from '../../swarm/git.js';
import { openStore } from '../../swarm/store.js';
import { createScheduler } from '../../swarm/scheduler.js';
import superagent from '../../packs/superagent/index.js';
import { applyJobResult } from '../../packs/superagent/transitions.js';
import {
  ensureExchange,
  fetchBase,
  createRunRefs,
  commitFiles,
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
const task = (n, writeGlobs, deps = []) => ({
  n,
  title: `T${n}`,
  brief: `b${n}`,
  writeGlobs,
  readGlobs: [],
  verify: null,
  deps,
});
const epic = (slug, deps, writeGlobs, verify = null) => ({
  slug,
  title: slug,
  goal: '',
  deps,
  writeGlobs,
  verify,
  planPath: null,
});

/** A run of two epics, `core` then `api`, building on one contract file. */
const setup = async (
  settings = {},
  {
    apiVerify = null,
    coreVerify = null,
    options = {},
    extra = [],
    verifySem = null,
    onPublish = () => {},
    contract = 'contract.txt',
    unplanned = [],
  } = {},
) => {
  const repo = await makeRepo();
  const swarmDir = path.join(tmpDir('swarm-epics'), '.superswarm');
  const exchange = await ensureExchange({ repoRoot: repo, swarmDir });
  const baseSha = await fetchBase({ exchange, repoRoot: repo, runId: 'r1' });
  const runSha = await commitFiles({
    repo: exchange,
    parent: baseSha,
    files: [{ path: contract, content: 'v1\n' }],
    message: 'superswarm: contracts',
  });
  await createRunRefs({ exchange, runId: 'r1', baseSha, runSha });
  const store = openStore(':memory:');
  const scheduler = createScheduler({
    workflow: superagent,
    store,
    leaseMs: 90_000,
    deadlinesMin: {},
    applyResult: applyJobResult,
  });
  scheduler.createRun({
    runId: 'r1',
    planPath: 'run.md',
    baseSha,
    runSha,
    runPlan: {
      title: 'Run',
      contracts: [{ path: contract, content: 'v1\n' }],
      epics: [
        epic('core', [], ['core/**'], coreVerify),
        epic('api', ['core'], ['api/**'], apiVerify),
        ...extra.map((slug) => epic(slug, [], [`${slug}/**`])),
        ...unplanned.map((slug) => epic(slug, [], [`${slug}/**`])),
      ],
    },
    epicPlans: {
      core: { title: 'core', tasks: [task(1, ['core/a.txt'])] },
      api: { title: 'api', tasks: [task(1, ['api/a.txt'])] },
      ...Object.fromEntries(
        extra.map((slug) => [slug, { title: slug, tasks: [task(1, [`${slug}/a.txt`])] }]),
      ),
    },
    options,
  });
  const integrator = createIntegrator({
    store,
    exchange,
    swarmDir,
    settings: { ...SETTINGS, ...settings },
    verifySem: verifySem ?? createSemaphore(1),
    setupCacheRoot: tmpDir('swarm-setup'),
    onPublish: (runId) => onPublish(runId),
  });
  const clone = tmpDir('swarm-clone');
  await git(clone, ['clone', '-q', exchange, '.']);
  const commitOn = async (sha, files) => {
    await git(clone, ['fetch', '-q', 'origin', '+refs/*:refs/remotes/all/*']);
    await git(clone, ['checkout', '-q', '--detach', sha]);
    for (const [rel, text] of Object.entries(files)) writeFile(clone, rel, text);
    const head = await commitAll(clone, `edit ${Object.keys(files).join(' ')}`);
    await git(clone, ['push', '-q', 'origin', `HEAD:refs/test/${head}`]);
    return head;
  };
  const leased = [];
  const take = (pred) => {
    leased.push(...scheduler.lease('local', 10));
    const i = leased.findIndex(pred);
    assert.ok(i >= 0, `no such job in ${leased.map((j) => j.kind)}`);
    return leased.splice(i, 1)[0];
  };
  const epicRow = (slug) => store.get('SELECT * FROM epics WHERE slug = ?', slug);
  /** Implement and approve the one task of `slug` with `files`. */
  const approve = async (slug, files) => {
    const e = epicRow(slug);
    const job = take((j) => j.kind === 'IMPLEMENT' && j.epicId === e.id);
    const head = await commitOn(job.input.forkSha, files);
    scheduler.complete('local', job.id, job.epoch, {
      outcome: 'done',
      headSha: head,
      sessionID: 's',
    });
    const review = take((j) => j.kind === 'REVIEW' && j.epicId === e.id);
    scheduler.complete('local', review.id, review.epoch, { outcome: 'approve' });
    return { job, head };
  };
  const finalReview = (slug) => {
    const e = epicRow(slug);
    const job = take((j) => j.kind === 'FINAL_REVIEW' && j.epicId === e.id);
    scheduler.complete('local', job.id, job.epoch, { outcome: 'approve' });
  };
  const ref = (name) => gitOut(exchange, ['rev-parse', `refs/heads/${name}`]);
  return {
    store,
    scheduler,
    exchange,
    integrator,
    approve,
    finalReview,
    epicRow,
    take,
    ref,
    runSha,
    baseSha,
    commitOn,
  };
};

test('epic branches are created when first merged into, and a dependent epic forks from the run branch', async () => {
  const s = await setup();
  const missing = await git(
    s.exchange,
    ['rev-parse', '-q', '--verify', `refs/heads/${epicBranch('r1', 'core')}`],
    {
      allowFail: true,
    },
  );
  assert.notEqual(missing.code, 0, 'no epic branch before its first merge');
  const { job } = await s.approve('core', { 'core/a.txt': 'a\n' });
  assert.equal(job.input.forkSha, s.runSha, 'core forks from the contract commit');
  await s.integrator.kick();
  assert.ok(await isAncestor(s.exchange, s.runSha, await s.ref(epicBranch('r1', 'core'))));
  s.finalReview('core');
  await s.integrator.kick();
  const core = s.epicRow('core');
  assert.equal(core.status, 'INTEGRATED');
  const runTip = await s.ref(runBranch('r1'));
  assert.equal(core.run_sha, runTip);
  const api = s.epicRow('api');
  assert.equal(api.status, 'EXECUTING');
  assert.equal(api.fork_sha, runTip);
  const second = await s.approve('api', { 'api/a.txt': 'b\n' });
  assert.equal(second.job.input.forkSha, runTip);
  await s.integrator.kick();
  s.finalReview('api');
  await s.integrator.kick();
  assert.equal(s.store.get('SELECT status FROM runs').status, 'DONE');
  const final = await s.ref(runBranch('r1'));
  assert.equal(await gitOut(s.exchange, ['show', `${final}:contract.txt`]), 'v1');
  assert.equal(await gitOut(s.exchange, ['show', `${final}:api/a.txt`]), 'b');
  assert.equal(s.epicRow('api').run_sha, final);
});

test('a task that changes a contract fails the merge queue scope check', async () => {
  const s = await setup();
  const e = s.epicRow('core');
  const job = s.take((j) => j.kind === 'IMPLEMENT' && j.epicId === e.id);
  const head = await s.commitOn(job.input.forkSha, { 'core/a.txt': 'a\n' });
  s.scheduler.complete('local', job.id, job.epoch, {
    outcome: 'done',
    headSha: head,
    sessionID: 's',
  });
  const review = s.take((j) => j.kind === 'REVIEW');
  s.scheduler.complete('local', review.id, review.epoch, { outcome: 'approve' });
  // The plan said core/**, but the commit also touched the contract.
  const sneaky = await s.commitOn(head, { 'contract.txt': 'v2\n' });
  s.store.run(
    'UPDATE tasks SET head_sha = ?, write_globs = \'["core/**", "contract.txt"]\'',
    sneaky,
  );
  await s.integrator.kick();
  const t = s.store.get('SELECT * FROM tasks WHERE epic_id = ?', e.id);
  assert.equal(t.status, 'ESCALATED');
  assert.match(t.reason, /scope: .*contract\.txt/);
});

/** Escalate core's task to the architect and approve `content` as the new contract. */
const approveChange = (s, content, slug = 'core', path = 'contract.txt') => {
  const e = s.epicRow(slug);
  const job = s.take((j) => j.kind === 'IMPLEMENT' && j.epicId === e.id);
  s.scheduler.complete('local', job.id, job.epoch, { outcome: 'blocked', report: 'needs v2' });
  const adj = s.take((j) => j.kind === 'ADJUDICATE');
  s.scheduler.complete('local', adj.id, adj.epoch, {
    outcome: 'decided',
    decision: { decision: 'contract_change', request: 'v2 please', ruling: 'gap' },
  });
  const arch = s.take((j) => j.kind === 'ARCHITECT_DECISION');
  s.scheduler.complete('local', arch.id, arch.epoch, {
    outcome: 'decided',
    decision: {
      decision: 'approve',
      files: [{ path, content }],
      ruling: 'additive',
    },
  });
  return s.store.get('SELECT * FROM tasks WHERE id = ?', job.taskId);
};

const ADJUDICATE = { options: { adjudicate: true, maxAdjudications: 2 } };

test('an approved contract change lands on the run branch and the running epics', async () => {
  const s = await setup({}, ADJUDICATE);
  const t = approveChange(s, 'v2\n');
  await s.integrator.kick();
  const runTip = await s.ref(runBranch('r1'));
  assert.equal(await gitOut(s.exchange, ['show', `${runTip}:contract.txt`]), 'v2');
  assert.equal(await gitOut(s.exchange, ['rev-parse', `${runTip}^`]), s.runSha);
  const core = s.epicRow('core');
  assert.equal(await s.ref(epicBranch('r1', 'core')), core.tip_sha);
  assert.equal(await gitOut(s.exchange, ['show', `${core.tip_sha}:contract.txt`]), 'v2');
  const restarted = s.store.get('SELECT * FROM tasks WHERE id = ?', t.id);
  assert.equal(restarted.status, 'READY');
  const job = s.take((j) => j.kind === 'IMPLEMENT' && j.taskId === t.id);
  assert.equal(job.input.forkSha, core.tip_sha, 'the task starts again on top of the change');
  assert.equal(s.store.get('SELECT pending_contract FROM runs').pending_contract, null);
});

test('a contract change that breaks an epic check moves nothing', async () => {
  const s = await setup({ verify: 'grep -q v1 contract.txt' }, ADJUDICATE);
  const runTip = await s.ref(runBranch('r1'));
  const t = approveChange(s, 'v2\n');
  await s.integrator.kick();
  assert.equal(await s.ref(runBranch('r1')), runTip);
  const row = s.store.get('SELECT * FROM tasks WHERE id = ?', t.id);
  assert.equal(row.status, 'ESCALATED');
  assert.match(row.reason, /could not be applied: the run branch fails its checks/);
});

test("an epic's verify command checks every tree merged into it", async () => {
  const s = await setup({}, { apiVerify: 'test -f api/missing.txt' });
  await s.approve('core', { 'core/a.txt': 'a\n' });
  await s.integrator.kick();
  s.finalReview('core');
  await s.integrator.kick();
  const { job } = await s.approve('api', { 'api/a.txt': 'b\n' });
  assert.equal(job.input.epicVerify, 'test -f api/missing.txt', 'nodes run it too');
  await s.integrator.kick();
  const t = s.store.get('SELECT * FROM tasks WHERE id = ?', job.taskId);
  assert.equal(t.status, 'FIXING');
  assert.match(t.findings, /test -f api\/missing\.txt/);
});

test('a contract change that fails one epic check moves no ref and creates no epic ref', async () => {
  const s = await setup({}, { coreVerify: 'grep -q v1 contract.txt', options: ADJUDICATE.options });
  const runTip = await s.ref(runBranch('r1'));
  const t = approveChange(s, 'v2\n');
  await s.integrator.kick();
  assert.equal(await s.ref(runBranch('r1')), runTip, 'run branch unchanged');
  for (const slug of ['core', 'api']) {
    const found = await git(
      s.exchange,
      ['rev-parse', '-q', '--verify', `refs/heads/${epicBranch('r1', slug)}`],
      { allowFail: true },
    );
    assert.notEqual(found.code, 0, `no ${slug} epic ref was created`);
  }
  const row = s.store.get('SELECT * FROM tasks WHERE id = ?', t.id);
  assert.equal(row.status, 'ESCALATED');
  assert.match(row.reason, /epic core fails its checks with the change/);
});

test('a second contract change meets an epic in final review: its integration keeps the run branch contract', async () => {
  const s = await setup({}, { ...ADJUDICATE, extra: ['docs', 'ui'] });
  // docs integrates first, so the run branch moves on from where core forked.
  await s.approve('docs', { 'docs/a.txt': 'd\n' });
  await s.integrator.kick();
  s.finalReview('docs');
  await s.integrator.kick();
  approveChange(s, 'v2\n', 'ui');
  await s.integrator.kick();
  await s.approve('core', { 'core/a.txt': 'a\n' });
  await s.integrator.kick();
  assert.equal(s.epicRow('core').status, 'FINAL_REVIEW');
  approveChange(s, 'v3\n', 'ui');
  await s.integrator.kick();
  assert.equal(s.epicRow('core').status, 'FINAL_REVIEW', 'the change does not touch core');
  s.finalReview('core');
  await s.integrator.kick();
  assert.equal(s.epicRow('core').status, 'INTEGRATED', s.epicRow('core').final_findings);
  const runTip = await s.ref(runBranch('r1'));
  assert.equal(await gitOut(s.exchange, ['show', `${runTip}:contract.txt`]), 'v3');
  assert.equal(await gitOut(s.exchange, ['show', `${runTip}:core/a.txt`]), 'a');
});

for (const name of ['contract.txt', ':x.txt']) {
  test(`a clean epic merge cannot bring back a contract the run branch has replaced (${name})`, async () => {
    // A name like :x.txt is pathspec magic to git unless it is read literally.
    const s = await setup({}, { ...ADJUDICATE, extra: ['docs', 'ui'], contract: name });
    await s.approve('docs', { 'docs/a.txt': 'd\n' });
    await s.integrator.kick();
    s.finalReview('docs');
    await s.integrator.kick();
    approveChange(s, 'v2\n', 'ui', name);
    await s.integrator.kick();
    await s.approve('core', { 'core/a.txt': 'a\n' });
    await s.integrator.kick();
    assert.equal(s.epicRow('core').status, 'FINAL_REVIEW');
    // Back to v1: the run branch now matches the merge base, so git alone would take core's v2.
    approveChange(s, 'v1\n', 'ui', name);
    await s.integrator.kick();
    s.finalReview('core');
    await s.integrator.kick();
    assert.equal(s.epicRow('core').status, 'INTEGRATED', s.epicRow('core').final_findings);
    const runTip = await s.ref(runBranch('r1'));
    assert.equal(await gitOut(s.exchange, ['show', `${runTip}:${name}`]), 'v1');
    assert.equal(await gitOut(s.exchange, ['show', `${runTip}:core/a.txt`]), 'a');
  });
}

test('a run cancelled while its contract change is checked moves no ref', async () => {
  let cancel = () => {};
  const s = await setup(
    { verify: 'true' },
    {
      ...ADJUDICATE,
      verifySem: {
        run: async (fn) => {
          cancel();
          return fn();
        },
      },
    },
  );
  const runTip = await s.ref(runBranch('r1'));
  const t = approveChange(s, 'v2\n');
  cancel = () => s.scheduler.cancelRun('r1');
  await s.integrator.kick();
  assert.equal(await s.ref(runBranch('r1')), runTip, 'run branch unchanged');
  assert.equal(s.store.get('SELECT status FROM runs').status, 'CANCELLED');
  assert.equal(
    s.store.get("SELECT COUNT(*) AS c FROM events WHERE type = 'CONTRACT_CHANGED'").c,
    0,
  );
  assert.notEqual(s.store.get('SELECT * FROM tasks WHERE id = ?', t.id).status, 'READY');
});

test('a cancel that arrives while a contract change moves the refs waits for it to be recorded', async () => {
  let cancelled = null;
  let s;
  s = await setup(
    {},
    {
      ...ADJUDICATE,
      // The broker's cancel: wait for any publish in flight, then cancel.
      onPublish: () => {
        cancelled = (async () => {
          await s.integrator.quiesce();
          return s.scheduler.cancelRun('r1');
        })();
      },
    },
  );
  approveChange(s, 'v2\n');
  await s.integrator.kick();
  assert.equal(await cancelled, true);
  const runTip = await s.ref(runBranch('r1'));
  assert.equal(await gitOut(s.exchange, ['show', `${runTip}:contract.txt`]), 'v2', 'refs moved');
  const types = s.store
    .all("SELECT type FROM events WHERE type IN ('CONTRACT_CHANGED', 'CANCELLED') ORDER BY seq")
    .map((e) => e.type);
  assert.equal(types[0], 'CONTRACT_CHANGED', 'recorded before the cancel');
  assert.equal(s.store.get('SELECT status FROM runs').status, 'CANCELLED');
});

test('a cancel that finds nothing publishing still waits for a publish that starts before it lands', async () => {
  const s = await setup();
  const order = [];
  // The broker's cancel finds the queue idle; in that same tick the merge
  // queue starts a publish. The cancel must land after it, not inside it.
  const cancel = s.integrator.whenIdle(() => order.push('cancel'));
  const publish = s.integrator.publishing(async () => {
    await new Promise((r) => setTimeout(r, 20));
    order.push('publish');
  });
  await Promise.all([cancel, publish]);
  assert.deepEqual(order, ['publish', 'cancel']);
});

test('a contract whose name git would quote is restored on a clean merge', async () => {
  const s = await setup({}, { extra: ['docs'], contract: 'café.txt' });
  await s.approve('docs', { 'docs/a.txt': 'd\n' });
  await s.integrator.kick();
  s.finalReview('docs');
  await s.integrator.kick();
  await s.approve('core', { 'core/a.txt': 'a\n' });
  await s.integrator.kick();
  s.finalReview('core');
  await s.integrator.kick();
  assert.equal(s.epicRow('core').status, 'INTEGRATED', s.epicRow('core').reason);
});

test('an epic escalated before it had tasks takes a contract change, so a retry plans on it', async () => {
  const s = await setup({}, { ...ADJUDICATE, unplanned: ['ops'] });
  const ops = s.epicRow('ops');
  assert.equal(ops.status, 'PLANNING');
  s.store.run("UPDATE epics SET status = 'ESCALATED' WHERE id = ?", ops.id);
  approveChange(s, 'v2\n');
  await s.integrator.kick();
  const tip = s.epicRow('ops').tip_sha;
  assert.notEqual(tip, ops.tip_sha);
  assert.equal(await gitOut(s.exchange, ['show', `${tip}:contract.txt`]), 'v2');
  assert.equal(await s.ref(epicBranch('r1', 'ops')), tip);
});

test('a final fix that touches a contract is refused by the broker', async () => {
  const s = await setup();
  await s.approve('core', { 'core/a.txt': 'a\n' });
  await s.integrator.kick();
  const e = s.epicRow('core');
  const review = s.take((j) => j.kind === 'FINAL_REVIEW' && j.epicId === e.id);
  s.scheduler.complete('local', review.id, review.epoch, { outcome: 'changes', findings: 'thin' });
  const fix = s.take((j) => j.kind === 'FINAL_FIX' && j.epicId === e.id);
  const sneaky = await s.commitOn(fix.input.startSha, {
    'core/a.txt': 'a2\n',
    'contract.txt': 'v9\n',
  });
  s.scheduler.complete('local', fix.id, fix.epoch, { outcome: 'done', headSha: sneaky });
  const again = s.take((j) => j.kind === 'FINAL_REVIEW' && j.epicId === e.id);
  s.scheduler.complete('local', again.id, again.epoch, { outcome: 'approve' });
  await s.integrator.kick();
  assert.equal(s.epicRow('core').status, 'ESCALATED');
  assert.equal(await s.ref(epicBranch('r1', 'core')), e.tip_sha, 'the epic branch did not move');
  const runTip = await s.ref(runBranch('r1'));
  assert.equal(await gitOut(s.exchange, ['show', `${runTip}:contract.txt`]), 'v1');
});

test('a contract change is checked with the Verify of every integrated epic', async () => {
  const s = await setup({}, { coreVerify: 'grep -q v1 contract.txt', ...ADJUDICATE });
  await s.approve('core', { 'core/a.txt': 'a\n' });
  await s.integrator.kick();
  s.finalReview('core');
  await s.integrator.kick();
  assert.equal(s.epicRow('core').status, 'INTEGRATED');
  const runTip = await s.ref(runBranch('r1'));
  const t = approveChange(s, 'v2\n', 'api');
  await s.integrator.kick();
  assert.equal(await s.ref(runBranch('r1')), runTip, 'run branch unchanged');
  const row = s.store.get('SELECT * FROM tasks WHERE id = ?', t.id);
  assert.equal(row.status, 'ESCALATED');
  assert.match(row.reason, /run branch fails its checks with the change/);
});
