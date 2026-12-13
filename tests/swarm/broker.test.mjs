import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolveSettings } from '../../core/config.js';
import { gitOut } from '../../swarm/git.js';
import { createBroker } from '../../swarm/broker/broker.js';
import { startHttp } from '../../swarm/broker/http.js';
import { renderStatus } from '../../packs/superagent/render.js';
import { createRunner } from './helpers/fake-runner-module.mjs';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

const PLAN = `# Tiny Plan

## Task Order & Dependencies

| Task | Agent | Depends on | Parallel with | Shared-file note |
|---|---|---|---|---|
| 1 — One | implementer | — | 2 | — |
| 2 — Two | implementer | — | 1 | — |
| 3 — Three | implementer | 1 | — | — |

### Task 1: One

**Files:**
- Create: \`src/one.js\`

### Task 2: Two

**Files:**
- Create: \`src/two.js\`

### Task 3: Three

**Files:**
- Create: \`src/three.js\`
`;

const until = async (cond, ms = 20000) => {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
};

const setup = async (t) => {
  const repo = await makeRepo();
  writeFile(repo, 'docs/plan.md', PLAN);
  await commitAll(repo, 'plan');
  const settings = resolveSettings({
    projectFile: { swarm: { verify: 'node -e "process.exit(0)"', home: tmpDir('swarm-home') } },
  });
  const broker = await createBroker({
    repoRoot: repo,
    settings,
    runnerFactory: createRunner,
    tickMs: 50,
  });
  t.after(() => broker.stop());
  return { repo, broker };
};

test('a run executes every task, integrates, and lands its branch in the repository', async (t) => {
  const { repo, broker } = await setup(t);
  const started = await broker.startRun({ planPath: 'docs/plan.md' });
  assert.equal(started.tasks, 3);
  assert.deepEqual(started.warnings, []);
  await until(() => broker.status().runs[0].status === 'DONE');
  const run = broker.status().runs[0];
  assert.deepEqual(
    run.tasks.map((t) => t.status),
    ['MERGED', 'MERGED', 'MERGED'],
  );
  const files = await gitOut(repo, ['ls-tree', '-r', '--name-only', started.branch]);
  for (const f of ['src/one.js', 'src/two.js', 'src/three.js']) assert.ok(files.includes(f), f);
  assert.equal(
    await gitOut(repo, ['rev-parse', '--abbrev-ref', 'HEAD']),
    'main',
    'your checkout is untouched',
  );
  assert.match(renderStatus(broker.status()), /DONE — 3\/3 merged/);
});

test('uncommitted changes produce a warning', async (t) => {
  const { repo, broker } = await setup(t);
  fs.appendFileSync(path.join(repo, 'README.md'), 'dirty\n');
  const started = await broker.startRun({ planPath: 'docs/plan.md' });
  assert.match(started.warnings[0], /uncommitted changes/);
});

test('the HTTP API needs the token and serves status', async (t) => {
  const { broker } = await setup(t);
  const { server, port } = await startHttp({
    broker,
    token: 'sekret',
    onShutdown: () => {},
    version: 'test',
  });
  const call = (p, init = {}) => fetch(`http://127.0.0.1:${port}${p}`, init);
  assert.equal((await call('/api/status')).status, 401);
  assert.equal(
    (await call('/api/status', { headers: { authorization: 'Bearer wrong!' } })).status,
    401,
  );
  const ok = await call('/api/health', { headers: { authorization: 'Bearer sekret' } });
  assert.equal((await ok.json()).version, 'test');
  const bad = await call('/api/runs', {
    method: 'POST',
    headers: { authorization: 'Bearer sekret', 'content-type': 'application/json' },
    body: JSON.stringify({ planPath: 'docs/missing.md' }),
  });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /ENOENT/);
  server.closeAllConnections();
  server.close();
});

const withHttp = async (t) => {
  const { broker } = await setup(t);
  const { server, port } = await startHttp({
    broker,
    token: 'sekret',
    onShutdown: () => {},
    version: 'test',
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const post = async (p, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, {
      method: 'POST',
      headers: { authorization: 'Bearer sekret', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  return { broker, post };
};

test('plan paths outside the repository are refused', async (t) => {
  const { post } = await withHttp(t);
  for (const planPath of ['/etc/hostname', '../outside.md']) {
    const r = await post('/api/runs', { planPath });
    assert.equal(r.status, 400, planPath);
    assert.match(r.body.error, /inside the repository/);
  }
});

test('an epic plan path outside the repository is refused', async (t) => {
  const { repo, broker } = await setup(t);
  writeFile(
    repo,
    'docs/run.md',
    `# Run

## Epics

### Epic a: A

**Depends on:** —
**Writes:** \`src/a/**\`
**Plan:** \`../../etc/hostname\`

Goal.
`,
  );
  await assert.rejects(
    broker.startRun({ planPath: 'docs/run.md' }),
    (e) => e.status === 400 && /inside the repository/.test(e.message),
  );
});

test('a plan path that is a symlink leading out of the repository is refused', async (t) => {
  const { repo, broker } = await setup(t);
  const outside = path.join(tmpDir('swarm-outside'), 'plan.md');
  fs.writeFileSync(outside, PLAN);
  fs.mkdirSync(path.join(repo, 'docs/linked'), { recursive: true });
  fs.symlinkSync(outside, path.join(repo, 'docs/linked/plan.md'));
  await assert.rejects(
    broker.startRun({ planPath: 'docs/linked/plan.md' }),
    (e) => e.status === 400 && /inside the repository/.test(e.message),
  );
});

test('a run can be looked up by id, however many runs are newer', async (t) => {
  const { broker } = await setup(t);
  await assert.rejects(
    async () => broker.run('nope'),
    (e) => e.status === 404,
  );
  const { runId } = await broker.startRun({ planPath: 'docs/plan.md' });
  assert.equal(broker.run(runId).id, runId);
  assert.equal(broker.run('latest').id, runId);
});

test('a pack cannot overwrite the broker-generated run id or branch at start', async (t) => {
  const repo = await makeRepo();
  writeFile(repo, 'docs/plan.md', PLAN);
  await commitAll(repo, 'plan');
  /** @type {any} */
  let initRunArg;
  const workflow = {
    id: 'fake',
    version: '1.0.0',
    engine: 1,
    artifacts: 'git',
    agents: [],
    readPlan: () => ({ title: 'Fake' }),
    prepareRun: async (/** @type {any} */ { baseSha }) => ({
      runSha: baseSha,
      init: { runId: 'evil', marker: 'kept' },
      summary: { runId: 'evil', branch: 'evil', detail: 'kept too' },
    }),
    describeStart: () => 'started',
    runOptions: () => ({}),
    initRun: (/** @type {any} */ _store, /** @type {any} */ _at, /** @type {any} */ o) => {
      initRunArg = o;
    },
    claimConflict: () => false,
    prepareLease: (_store, _at, job) => job.input,
    applyResult: () => {},
    onJobFailed: () => {},
    cancelRun: () => {},
    afterResume: () => {},
    describeRun: () => ({ leased: [] }),
    retry: () => ({}),
    createIntegrator: () => ({
      kick: async () => {},
      idle: async () => {},
      whenIdle: async (/** @type {any} */ fn) => fn(),
    }),
    stack: async () => [],
    panelSnapshot: () => ({ version: 1 }),
    runJob: async () => ({}),
    render: {},
  };
  const settings = resolveSettings({
    projectFile: { swarm: { verify: 'node -e "process.exit(0)"', home: tmpDir('swarm-home') } },
  });
  const broker = await createBroker({
    repoRoot: repo,
    settings,
    runnerFactory: createRunner,
    workflow,
    tickMs: 50,
  });
  t.after(() => broker.stop());
  const started = await broker.startRun({ planPath: 'docs/plan.md' });
  assert.match(started.runId, /^plan-[0-9a-f]{6}$/);
  assert.equal(started.branch, `swarm/${started.runId}`);
  assert.equal(started.detail, 'kept too', 'other summary fields survive');
  assert.equal(initRunArg.runId, started.runId, 'initRun sees the broker-generated id');
  assert.equal(initRunArg.marker, 'kept', 'other init fields survive');
  assert.equal(broker.run(started.runId).id, started.runId);
  assert.equal(broker.status().runs[0].id, started.runId);
  assert.throws(() => broker.run('evil'), /no run evil/);
});

test('budget amounts must be finite numbers of at least zero', async (t) => {
  const { post } = await withHttp(t);
  for (const budget of [{ usd: -1 }, { usd: 'lots' }, { tokens: 'Infinity' }, { tokens: -5 }]) {
    const r = await post('/api/runs', { planPath: 'docs/plan.md', budget });
    assert.equal(r.status, 400, JSON.stringify(budget));
    assert.match(r.body.error, /budget/);
  }
  const started = await post('/api/runs', {
    planPath: 'docs/plan.md',
    budget: { usd: null, tokens: 1000000 },
  });
  assert.equal(started.status, 200);
  for (const raise of [
    { addUsd: -1 },
    { addUsd: 'Infinity' },
    { addTokens: -1 },
    { addUsd: 'x' },
  ]) {
    const r = await post(`/api/runs/${started.body.runId}/resume`, raise);
    assert.equal(r.status, 400, JSON.stringify(raise));
    assert.match(r.body.error, /budget/);
  }
});

test('a configured swarm.budget that is not a number of at least 0 refuses to start', async (t) => {
  for (const budget of [{ usd: '20' }, { usd: -1 }, { tokens: 'lots' }, { tokens: NaN }]) {
    const repo = await makeRepo();
    writeFile(repo, 'docs/plan.md', PLAN);
    await commitAll(repo, 'plan');
    const settings = resolveSettings({
      projectFile: { swarm: { budget, home: tmpDir('swarm-home') } },
    });
    const broker = await createBroker({
      repoRoot: repo,
      settings,
      runnerFactory: createRunner,
      tickMs: 50,
    });
    t.after(() => broker.stop());
    await assert.rejects(
      broker.startRun({ planPath: 'docs/plan.md' }),
      (e) => e.status === 400 && /swarm\.budget/.test(e.message),
      JSON.stringify(budget),
    );
  }
});
