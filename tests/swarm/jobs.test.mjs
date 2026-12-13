import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, gitOut } from '../../swarm/git.js';
import { ensureExchange, fetchBase } from '../../swarm/exchange.js';
import { createWorkspace } from '../../swarm/node/workspace.js';
import { createSemaphore } from '../../swarm/semaphore.js';
import { runJob, buildReviewPackage } from '../../packs/superagent/jobs.js';
import { parseStatus, parseVerdict } from '../../packs/superagent/prompts.js';
import { createFakeRunner } from './helpers/fake-runner.mjs';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

const SETTINGS = {
  verify: null,
  setup: null,
  setupCache: [],
  setupKeyFiles: [],
  protected: ['.github/**'],
  maxChangedFiles: 100,
  gateRetries: 2,
};

const setup = async (settings = {}) => {
  const repo = await makeRepo();
  writeFile(repo, 'src/a.js', 'export const a = 1;\n');
  await commitAll(repo, 'base');
  const swarmDir = path.join(tmpDir('swarm-dir'), '.superswarm');
  const exchange = await ensureExchange({ repoRoot: repo, swarmDir });
  const base = await fetchBase({ exchange, repoRoot: repo, runId: 'r1' });
  const workspace = createWorkspace({
    home: tmpDir('swarm-home'),
    originUrl: `file://${exchange}`,
    repoKey: 'k',
  });
  const ctx = (runner) => ({
    runner,
    workspace,
    settings: { ...SETTINGS, ...settings },
    verifySem: createSemaphore(2),
    agentName: (a) => `pre-${a}`,
    setupCacheRoot: tmpDir('swarm-setup'),
  });
  return { repo, exchange, base, ctx };
};

const implementJob = (base, extra = {}) => ({
  id: 'job_1',
  epoch: 1,
  kind: 'IMPLEMENT',
  agent: 'implementer',
  runId: 'r1',
  epicId: 'epic_1',
  taskId: 'task_1',
  input: {
    n: 1,
    title: 'Add b',
    brief: '### Task 1: Add b\n',
    writeGlobs: ['src/**'],
    verify: null,
    startSha: base,
    forkSha: base,
    ...extra,
  },
});

/** Write files and commit them in the agent's worktree, then write a report. */
const commitAndReport = async (dir, files, status = 'DONE') => {
  for (const [rel, text] of Object.entries(files)) writeFile(dir, rel, text);
  await commitAll(dir, 'work');
  const scratch = fs.readdirSync(path.join(dir, '.superagent', 'swarm'))[0];
  fs.writeFileSync(
    path.join(dir, '.superagent', 'swarm', scratch, 'report.md'),
    `**Status:** ${status}\nDid it.\n`,
  );
  return `**Status:** ${status}`;
};

test('an implement job commits, passes its gates and pushes to the job ref', async () => {
  const { exchange, base, ctx } = await setup({ verify: 'test -f src/b.js' });
  const runner = createFakeRunner((req) => commitAndReport(req.directory, { 'src/b.js': 'b\n' }));
  const r = await runJob(implementJob(base), ctx(runner));
  assert.equal(r.outcome, 'done');
  assert.equal(r.ref, 'refs/swarm/r1/j/job_1/1');
  assert.equal(await gitOut(exchange, ['rev-parse', r.ref]), r.headSha);
  assert.match(r.report, /Did it/);
  assert.equal(r.usage.costUsd, 0.01);
  assert.equal(runner.calls[0].agent, 'pre-implementer');
  assert.match(runner.calls[0].prompt, /Read your task brief first: .*brief\.md/);
  assert.match(runner.calls[0].prompt, /- src\/\*\*/);
  const brief = runner.calls[0].prompt.match(/first: (\S+)/)[1];
  assert.ok(!fs.existsSync(brief), 'the worktree is removed after the job');
});

test('a scope violation gets an in-session retry, then passes', async () => {
  const { base, ctx } = await setup();
  const runner = createFakeRunner(async (req, n) => {
    if (n === 0) return commitAndReport(req.directory, { 'src/b.js': 'b\n', 'stray.txt': 'x\n' });
    await git(req.directory, ['rm', '-q', 'stray.txt']);
    await commitAll(req.directory, 'remove stray');
    return '**Status:** DONE';
  });
  const r = await runJob(implementJob(base), ctx(runner));
  assert.equal(r.outcome, 'done');
  assert.equal(runner.calls.length, 2);
  assert.equal(runner.calls[1].sessionID, 'ses_fake_1', 'the retry resumes the session');
  assert.match(runner.calls[1].prompt, /outside this task's Files: stray\.txt/);
});

test('gates still failing after the retries end the job as gate_failed with the commits pushed', async () => {
  const { base, ctx } = await setup({ verify: 'false', gateRetries: 1 });
  const runner = createFakeRunner((req, n) =>
    commitAndReport(req.directory, { [`src/b${n}.js`]: 'b\n' }),
  );
  const r = await runJob(implementJob(base), ctx(runner));
  assert.equal(r.outcome, 'gate_failed');
  assert.equal(runner.calls.length, 2);
  assert.match(r.findings, /`false` exited 1/);
  assert.ok(r.headSha, 'work is kept for the fix round');
});

test('a blocked report and a job without commits are not done', async () => {
  const a = await setup();
  const blocked = createFakeRunner((req) =>
    commitAndReport(req.directory, { 'src/b.js': 'b\n' }, 'BLOCKED'),
  );
  assert.equal((await runJob(implementJob(a.base), a.ctx(blocked))).outcome, 'blocked');
  const b = await setup();
  const idle = createFakeRunner(() => '**Status:** DONE');
  const r = await runJob(implementJob(b.base), b.ctx(idle));
  assert.equal(r.outcome, 'no_commits');
  assert.equal(r.headSha, null);
});

test('a fix job resumes the implementer session in the same worktree path', async () => {
  const { base, ctx } = await setup();
  const first = createFakeRunner((req) => commitAndReport(req.directory, { 'src/b.js': 'b\n' }));
  const done = await runJob(implementJob(base), ctx(first));
  const fixer = createFakeRunner((req) => commitAndReport(req.directory, { 'src/b.js': 'b2\n' }));
  const fix = {
    ...implementJob(base),
    id: 'job_2',
    kind: 'FIX',
    input: {
      ...implementJob(base).input,
      startSha: done.headSha,
      round: 1,
      findings: 'b is wrong',
      resumeSession: done.sessionID,
    },
  };
  const r = await runJob(fix, ctx(fixer));
  assert.equal(r.outcome, 'done');
  assert.equal(fixer.calls[0].sessionID, done.sessionID);
  assert.equal(fixer.calls[0].directory, first.calls[0].directory);
  assert.match(fixer.calls[0].prompt, /Fix round 1 for task 1/);
  assert.match(fixer.calls[0].prompt, /b is wrong/);
});

test('a deadline abort returns timeout and keeps the commits', async () => {
  const { base, ctx } = await setup();
  const controller = new AbortController();
  const runner = createFakeRunner(async (req) => {
    await commitAndReport(req.directory, { 'src/b.js': 'b\n' });
    controller.abort('deadline');
    throw new Error('interrupted');
  });
  const r = await runJob(implementJob(base), ctx(runner), controller.signal);
  assert.equal(r.outcome, 'timeout');
  assert.ok(r.headSha);
});

test('an infrastructure failure throws', async () => {
  const { base, ctx } = await setup({ setup: 'exit 3' });
  const runner = createFakeRunner(() => 'unused');
  await assert.rejects(runJob(implementJob(base), ctx(runner)), /setup failed/);
  const b = await setup();
  const failing = createFakeRunner(() => ({ text: '', outcome: 'failed' }));
  await assert.rejects(runJob(implementJob(b.base), b.ctx(failing)), /session failed/);
});

test('a review job reads the package and returns the verdict', async () => {
  const { base, ctx } = await setup();
  const impl = createFakeRunner((req) => commitAndReport(req.directory, { 'src/b.js': 'b\n' }));
  const done = await runJob(implementJob(base), ctx(impl));
  const review = (text) => ({
    id: 'job_r',
    epoch: 1,
    kind: 'REVIEW',
    agent: 'task-reviewer',
    runId: 'r1',
    epicId: 'epic_1',
    taskId: 'task_1',
    input: {
      n: 1,
      title: 'Add b',
      brief: 'brief',
      base,
      head: done.headSha,
      report: 'rep',
      findings: null,
      fixBase: null,
      text,
    },
  });
  let seenDiff = '';
  const approve = createFakeRunner((req) => {
    seenDiff = fs.readFileSync(
      req.prompt.match(/package \(commits, stat and diff\): (\S+)/)[1],
      'utf8',
    );
    return 'Looks right.\nSWARM-VERDICT: approve';
  });
  const r = await runJob(review(), ctx(approve));
  assert.deepEqual([r.outcome, r.findings], ['approve', null]);
  assert.match(seenDiff, /\+\+\+ b\/src\/b\.js/);
  assert.equal(approve.calls[0].agent, 'pre-task-reviewer');
  const changes = createFakeRunner(() => 'Important: b is wrong\nSWARM-VERDICT: changes');
  const c = await runJob(review(), ctx(changes));
  assert.equal(c.outcome, 'changes');
  assert.match(c.findings, /b is wrong/);
  const mute = createFakeRunner(() => 'no verdict here');
  await assert.rejects(runJob(review(), ctx(mute)), /SWARM-VERDICT/);
});

test('parsers take the last status and verdict lines', () => {
  assert.equal(
    parseStatus('**Status:** BLOCKED\n...\n**Status:** DONE_WITH_CONCERNS'),
    'DONE_WITH_CONCERNS',
  );
  assert.equal(parseStatus('nothing'), 'unclear');
  assert.equal(parseVerdict('SWARM-VERDICT: changes\nlater\nSWARM-VERDICT: approve'), 'approve');
  assert.equal(parseVerdict('say SWARM-VERDICT: approve inline'), 'unclear');
});

test('buildReviewPackage lists commits, stat and diff', async () => {
  const repo = await makeRepo();
  const base = await gitOut(repo, ['rev-parse', 'HEAD']);
  writeFile(repo, 'x.js', 'x\n');
  const head = await commitAll(repo, 'add x');
  const text = await buildReviewPackage(repo, base, head);
  assert.match(text, /## Commits\n[0-9a-f]+ add x/);
  assert.match(text, /x\.js \| 1 \+/);
  assert.match(text, /\+x/);
});
