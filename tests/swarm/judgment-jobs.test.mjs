import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ensureExchange, fetchBase } from '../../swarm/exchange.js';
import { createWorkspace } from '../../swarm/node/workspace.js';
import { createSemaphore } from '../../swarm/semaphore.js';
import { runJob } from '../../packs/superagent/jobs.js';
import { createFakeRunner } from './helpers/fake-runner.mjs';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

const SETTINGS = {
  verify: null,
  setup: null,
  setupCache: [],
  setupKeyFiles: [],
  protected: [],
  maxChangedFiles: 100,
  gateRetries: 2,
  planRounds: 2,
};

const setup = async () => {
  const repo = await makeRepo();
  writeFile(repo, 'src/contract.js', 'export const V = 1;\n');
  await commitAll(repo, 'base');
  const swarmDir = path.join(tmpDir('swarm-dir'), '.superswarm');
  const exchange = await ensureExchange({ repoRoot: repo, swarmDir });
  const base = await fetchBase({ exchange, repoRoot: repo, runId: 'r1' });
  const workspace = createWorkspace({
    home: tmpDir('swarm-home'),
    originUrl: `file://${exchange}`,
    repoKey: 'k',
  });
  const ctx = (runner, settings = {}) => ({
    runner,
    workspace,
    settings: { ...SETTINGS, ...settings },
    verifySem: createSemaphore(1),
    agentName: (a) => `pre-${a}`,
    setupCacheRoot: tmpDir('swarm-setup'),
  });
  return { base, ctx };
};

const planJob = (base) => ({
  id: 'job_plan',
  epoch: 1,
  kind: 'PLAN_EPIC',
  agent: 'oracle',
  runId: 'r1',
  epicId: 'epic_core',
  taskId: null,
  input: {
    slug: 'core',
    title: 'Core',
    goal: 'Build the core.',
    writeGlobs: ['src/core/**'],
    contracts: ['src/contract.js'],
    verify: null,
    runPlan: 'docs/run.md',
    startSha: base,
    reviewAgent: 'plan-reviewer',
    others: [{ slug: 'api', title: 'API', writeGlobs: ['src/api/**'], status: 'BLOCKED' }],
  },
});

const plan = (file) =>
  `Here it is.\n<<<SWARM-PLAN\n# Core\n\n### Task 1: Model\n\n- Create: \`${file}\`\nSWARM-PLAN>>>\n`;

test('PLAN_EPIC returns the lead plan once plan-reviewer approves it', async () => {
  const { base, ctx } = await setup();
  const runner = createFakeRunner((req) => {
    if (req.agent === 'pre-plan-reviewer') return 'Looks right.\nSWARM-VERDICT: approve';
    const epic = fs.readFileSync(req.prompt.match(/run: (\S+epic\.md)/)[1], 'utf8');
    assert.match(epic, /## Goal\n\nBuild the core\./);
    assert.match(epic, /- api: API \(BLOCKED\) — writes src\/api\/\*\*/);
    return plan('src/core/model.js');
  });
  const r = await runJob(planJob(base), ctx(runner));
  assert.equal(r.outcome, 'approved');
  assert.equal(r.rounds, 1);
  assert.match(r.planText, /^# Core\n\n### Task 1: Model/);
  assert.equal(runner.calls[0].agent, 'pre-oracle');
  assert.match(runner.calls[0].prompt, /src\/contract\.js/);
  assert.equal(runner.calls[1].sessionID, null, 'the reviewer gets its own session');
  assert.match(runner.calls[1].prompt, /plan\.md/);
  assert.equal(r.usage.costUsd, 0.02);
});

test('PLAN_EPIC sends an invalid plan back to the lead, then review findings', async () => {
  const { base, ctx } = await setup();
  let reviews = 0;
  const runner = createFakeRunner((req, n) => {
    if (req.agent === 'pre-plan-reviewer') {
      reviews += 1;
      return reviews === 1 ? 'Task 1 is vague.\nSWARM-VERDICT: changes' : 'SWARM-VERDICT: approve';
    }
    if (n === 0) return plan('src/api/x.js');
    return plan('src/core/model.js');
  });
  const r = await runJob(planJob(base), ctx(runner));
  assert.equal(r.outcome, 'approved');
  assert.equal(r.rounds, 2);
  assert.match(
    runner.calls[1].prompt,
    /could not accept that plan:\n\n- Task 1 names src\/api\/x\.js, outside/,
  );
  assert.equal(runner.calls[1].sessionID, 'ses_fake_1', 'the lead session is resumed');
  assert.match(runner.calls[3].prompt, /The plan reviewer asked for changes:\n\nTask 1 is vague\./);
  assert.equal(runner.calls[3].sessionID, 'ses_fake_1');
});

test('PLAN_EPIC gives up after planRounds reviews or repeated invalid plans', async () => {
  const { base, ctx } = await setup();
  const picky = createFakeRunner((req) =>
    req.agent === 'pre-plan-reviewer' ? 'No.\nSWARM-VERDICT: changes' : plan('src/core/m.js'),
  );
  const r = await runJob(planJob(base), ctx(picky));
  assert.equal(r.outcome, 'rejected');
  assert.equal(r.rounds, 2);
  assert.match(r.findings, /^No\./);

  const broken = createFakeRunner(() => 'no plan here');
  const r2 = await runJob(planJob(base), ctx(broken));
  assert.equal(r2.outcome, 'rejected');
  assert.match(r2.findings, /no <<<SWARM-PLAN … SWARM-PLAN>>> block/);
  assert.equal(broken.calls.length, 3, 'the first answer and two repairs');

  const silent = createFakeRunner((req) =>
    req.agent === 'pre-plan-reviewer' ? 'hmm' : plan('src/core/m.js'),
  );
  await assert.rejects(runJob(planJob(base), ctx(silent)), /without a SWARM-VERDICT/);
});

const adjudicateJob = (base) => ({
  id: 'job_adj',
  epoch: 1,
  kind: 'ADJUDICATE',
  agent: 'oracle',
  runId: 'r1',
  epicId: 'epic_core',
  taskId: 'task_1',
  input: {
    taskId: 'task_1',
    n: 1,
    title: 'Model',
    brief: '### Task 1: Model',
    writeGlobs: ['src/core/model.js'],
    verify: null,
    reason: 'the implementer is blocked: unclear',
    fixRound: 0,
    findings: null,
    report: '**Status:** BLOCKED',
    headSha: null,
    adjudications: 0,
    epic: { slug: 'core', title: 'Core', goal: 'g', writeGlobs: ['src/core/**'] },
    contracts: ['src/contract.js'],
    siblings: [{ n: 2, title: 'Store', status: 'BLOCKED', files: ['src/core/store.js'] }],
    rulings: [],
    startSha: base,
  },
});

const decision = (d) => `Ruling.\n<<<SWARM-DECISION\n${JSON.stringify(d)}\nSWARM-DECISION>>>`;

test('ADJUDICATE reads the packet and returns a valid decision', async () => {
  const { base, ctx } = await setup();
  const runner = createFakeRunner((req) => {
    const packet = JSON.parse(fs.readFileSync(req.prompt.match(/as JSON: (\S+\.json)/)[1], 'utf8'));
    assert.equal(packet.reason, 'the implementer is blocked: unclear');
    const md = fs.readFileSync(req.prompt.match(/packet: (\S+\.md)/)[1], 'utf8');
    assert.match(md, /# Escalation: task 1 of epic core: Model/);
    assert.match(md, /- 2\. Store — BLOCKED — src\/core\/store\.js/);
    return decision({ decision: 'revise_task', brief: 'Clear.', ruling: 'was vague' });
  });
  const r = await runJob(adjudicateJob(base), ctx(runner));
  assert.deepEqual(r.decision, { decision: 'revise_task', brief: 'Clear.', ruling: 'was vague' });
  assert.equal(r.outcome, 'decided');
});

test('ADJUDICATE retries an unreadable decision once, then returns no decision', async () => {
  const { base, ctx } = await setup();
  const second = createFakeRunner((req, n) =>
    n === 0 ? 'I think revise.' : decision({ decision: 'abort_epic', reason: 'no' }),
  );
  const r = await runJob(adjudicateJob(base), ctx(second));
  assert.equal(r.decision.decision, 'abort_epic');
  assert.match(second.calls[1].prompt, /could not read your decision:\n\n- no <<<SWARM-DECISION/);
  assert.equal(second.calls[1].sessionID, 'ses_fake_1');

  // Two bad answers are the agent's failure, not the infrastructure's: the
  // job ends decided with no decision, and the broker hands it to a human.
  const never = createFakeRunner(() => decision({ decision: 'accept', ruling: 'fine' }));
  const bad = await runJob(adjudicateJob(base), ctx(never));
  assert.equal(bad.outcome, 'decided');
  assert.equal(bad.decision, null);
  assert.match(bad.problems[0], /no valid decision after a retry: an accept/);
  assert.equal(never.calls.length, 2);
});

test('ARCHITECT_DECISION shows the current contracts and returns the ruling', async () => {
  const { base, ctx } = await setup();
  const runner = createFakeRunner((req) => {
    const request = fs.readFileSync(req.prompt.match(/contracts: (\S+request\.md)/)[1], 'utf8');
    assert.match(request, /## The request\n\nAdd W\./);
    assert.match(request, /### `src\/contract\.js`\n\n```\nexport const V = 1;\n```/);
    return decision({
      decision: 'approve',
      files: [{ path: 'src/contract.js', content: 'export const V = 1;\nexport const W = 2;\n' }],
      ruling: 'additive',
    });
  });
  const r = await runJob(
    {
      id: 'job_arch',
      epoch: 1,
      kind: 'ARCHITECT_DECISION',
      agent: 'oracle',
      runId: 'r1',
      epicId: 'epic_core',
      taskId: 'task_1',
      input: {
        request: 'Add W.',
        leadRuling: 'gap',
        contracts: ['src/contract.js'],
        epic: { slug: 'core', title: 'Core' },
        task: { n: 1, title: 'Model' },
        runPlan: 'docs/run.md',
        startSha: base,
      },
    },
    ctx(runner),
  );
  assert.equal(r.decision.decision, 'approve');
});

test('a write job may not change a contract, whatever its write globs say', async () => {
  const { base, ctx } = await setup();
  const runner = createFakeRunner(async (req) => {
    writeFile(req.directory, 'src/contract.js', 'changed\n');
    await commitAll(req.directory, 'edit');
    const report = req.prompt.match(/full report to (\S+?\.md)/)?.[1];
    if (report) fs.writeFileSync(report, '**Status:** DONE\n');
    return '**Status:** DONE';
  });
  const r = await runJob(
    {
      id: 'job_w',
      epoch: 1,
      kind: 'IMPLEMENT',
      agent: 'implementer',
      runId: 'r1',
      epicId: 'e',
      taskId: 't',
      input: {
        n: 1,
        title: 'x',
        brief: 'b',
        writeGlobs: ['src/**'],
        protectedGlobs: ['src/contract.js'],
        verify: null,
        startSha: base,
        forkSha: base,
      },
    },
    ctx(runner, { gateRetries: 0 }),
  );
  assert.equal(r.outcome, 'gate_failed');
  assert.match(r.findings, /src\/contract\.js/);
});

const epicVerifyJob = (base, epicVerify) => ({
  id: 'job_ev',
  epoch: 1,
  kind: 'IMPLEMENT',
  agent: 'implementer',
  runId: 'r1',
  epicId: 'e',
  taskId: 't',
  input: {
    n: 1,
    title: 'x',
    brief: 'b',
    writeGlobs: ['src/**'],
    protectedGlobs: [],
    verify: null,
    epicVerify,
    startSha: base,
    forkSha: base,
  },
});

const implementerWritingOneFile = async (req) => {
  writeFile(req.directory, 'src/core/x.js', 'export const X = 1;\n');
  await commitAll(req.directory, 'edit');
  const report = req.prompt.match(/full report to (\S+?\.md)/)?.[1];
  if (report) fs.writeFileSync(report, '**Status:** DONE\n');
  return '**Status:** DONE';
};

test('a write job fails its gate when the epic verify command fails', async () => {
  const { base, ctx } = await setup();
  const runner = createFakeRunner(implementerWritingOneFile);
  const r = await runJob(epicVerifyJob(base, 'exit 1'), ctx(runner, { gateRetries: 0 }));
  assert.equal(r.outcome, 'gate_failed');
  assert.match(r.findings, /`exit 1` exited 1/);
});

test('a write job passes when the epic verify command passes', async () => {
  const { base, ctx } = await setup();
  const runner = createFakeRunner(implementerWritingOneFile);
  const r = await runJob(epicVerifyJob(base, 'true'), ctx(runner, { gateRetries: 0 }));
  assert.equal(r.outcome, 'done');
});

test('a judgment job that fails after spending carries its usage on the error', async () => {
  const { base, ctx } = await setup();
  const never = createFakeRunner(() => decision({ decision: 'accept', ruling: 'fine' }));
  const bad = await runJob(adjudicateJob(base), ctx(never));
  assert.equal(bad.usage.inputTokens, 20, 'both turns are counted');
  assert.equal(bad.usage.outputTokens, 10);
  assert.ok(Math.abs(bad.usage.costUsd - 0.02) < 1e-9);
  assert.equal(bad.usage.model, 'fake/model');
  const noVerdict = createFakeRunner((req) =>
    req.agent === 'pre-plan-reviewer' ? 'Hmm, no verdict.' : plan('src/core/model.js'),
  );
  await assert.rejects(runJob(planJob(base), ctx(noVerdict)), (e) => {
    assert.match(e.message, /SWARM-VERDICT/);
    assert.equal(e.usage.inputTokens, 20, 'lead and reviewer turns');
    return true;
  });
});
