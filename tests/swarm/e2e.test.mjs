import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openStore } from '../../swarm/store.js';
import { gitOut } from '../../swarm/git.js';
import { cliRepo } from './helpers/cli-env.mjs';
import { tmpDir } from './helpers/git-fixture.mjs';

/** A plan of `count` tasks; `deps` maps a task to the tasks it waits for. */
const planText = ({ count, deps = {}, files = {}, extra = {} }) => {
  const rows = Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    return `| ${n} — Task ${n} | implementer | ${(deps[n] ?? []).join(', ') || '—'} | — | — |`;
  });
  const tasks = Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    return `### Task ${n}: Task ${n}\n\n**Files:**\n- Create: \`${files[n] ?? `src/t${n}.js`}\`\n${extra[n] ? `\n${extra[n]}\n` : ''}`;
  });
  return `# E2E Plan\n\n## Task Order & Dependencies\n\n| Task | Agent | Depends on | Parallel with | Shared-file note |\n|---|---|---|---|---|\n${rows.join('\n')}\n\n---\n\n${tasks.join('\n')}`;
};

/** Per-task facts from the blackboard: merges, first lease and merge times. */
const facts = (repo) => {
  const store = openStore(path.join(repo, '.superswarm', 'swarm.db'));
  try {
    const tasks = store.all('SELECT id, n, status, fix_round FROM tasks ORDER BY n');
    const merges = store.all(
      "SELECT entity_id, at FROM events WHERE type = 'MERGED' AND entity = 'TASK'",
    );
    const leases = store.all(
      `SELECT j.task_id, MIN(e.at) AS at FROM events e JOIN jobs j ON j.id = e.entity_id
       WHERE e.type = 'LEASED' AND j.kind = 'IMPLEMENT' GROUP BY j.task_id`,
    );
    const implementJobs = store.all(
      "SELECT task_id, created_at FROM jobs WHERE kind = 'IMPLEMENT'",
    );
    return { tasks, merges, leases, implementJobs, run: store.get('SELECT * FROM runs') };
  } finally {
    store.close();
  }
};

const turnsFrom = (logFile) =>
  fs
    .readFileSync(logFile, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));

const peakConcurrency = (turns) => {
  let live = 0;
  let peak = 0;
  for (const t of [...turns].sort((a, b) => a.t - b.t || (a.event === 'end' ? -1 : 1))) {
    live += t.event === 'start' ? 1 : -1;
    peak = Math.max(peak, live);
  }
  return peak;
};

test('a ten-task plan runs to completion on four workers', async (t) => {
  const logFile = path.join(tmpDir('swarm-e2e-log'), 'turns.jsonl');
  const plan = planText({
    count: 10,
    deps: { 7: [1, 2], 8: [3], 9: [7], 10: [8, 9] },
    files: { 5: 'src/shared.js', 6: 'src/shared.js' },
    extra: { 3: 'FAKE: stray-once' },
  });
  const { repo, cli } = await cliRepo({
    plan,
    swarm: { verify: 'node -e "process.exit(0)"' },
    env: { FAKE_RUNNER_DELAY_MS: '150', FAKE_RUNNER_LOG: logFile },
  });
  t.after(() => cli(['stop']));
  assert.equal((await cli(['start', 'docs/plan.md'])).code, 0);
  const wait = await cli(['wait', '--timeout', '120']);
  assert.equal(wait.code, 0, wait.stdout + wait.stderr);

  const f = facts(repo);
  assert.equal(f.run.status, 'DONE');
  assert.ok(f.tasks.every((x) => x.status === 'MERGED'));
  for (const task of f.tasks) {
    assert.equal(
      f.merges.filter((m) => m.entity_id === task.id).length,
      1,
      `task ${task.n} merged once`,
    );
  }
  const peak = peakConcurrency(turnsFrom(logFile));
  assert.ok(peak >= 2 && peak <= 4, `peak concurrency ${peak}`);

  // Tasks 5 and 6 share a file: one starts only after the other merged.
  const span = (n) => {
    const id = f.tasks.find((x) => x.n === n).id;
    return [f.leases.find((l) => l.task_id === id).at, f.merges.find((m) => m.entity_id === id).at];
  };
  const [a, b] = [span(5), span(6)].sort((x, y) => x[0] - y[0]);
  assert.ok(b[0] >= a[1], 'the second shared-file task leased after the first merged');

  const branch = `swarm/${f.run.id}`;
  const tree = await gitOut(repo, ['ls-tree', '-r', '--name-only', branch]);
  assert.ok(!tree.split('\n').includes('stray.txt'), 'the stray write was caught and removed');
  const shared = await gitOut(repo, ['show', `${branch}:src/shared.js`]);
  assert.deepEqual(shared.split('\n').sort(), ['// written for task 5', '// written for task 6']);
});

test('killing the broker mid-run redoes no merged task', async (t) => {
  const plan = planText({ count: 6, deps: { 6: [1, 2, 3, 4, 5] } });
  const { repo, cli } = await cliRepo({
    plan,
    swarm: { maxAgentJobs: 2 },
    env: { FAKE_RUNNER_DELAY_MS: '300' },
  });
  t.after(() => cli(['stop']));
  assert.equal((await cli(['start', 'docs/plan.md'])).code, 0);

  let before;
  for (let i = 0; i < 300; i += 1) {
    const status = JSON.parse((await cli(['status', '--json'])).stdout);
    const merged = status.runs[0].tasks.filter((x) => x.status === 'MERGED');
    if (merged.length >= 2) {
      before = merged.map((x) => x.id);
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(before, 'two tasks merged before the kill');
  const { pid } = JSON.parse(
    fs.readFileSync(path.join(repo, '.superswarm', 'broker.json'), 'utf8'),
  );
  process.kill(pid, 'SIGKILL');
  const killedAt = Date.now();

  const wait = await cli(['wait', '--timeout', '120']); // starts a fresh broker
  assert.equal(wait.code, 0, wait.stdout + wait.stderr);
  const f = facts(repo);
  assert.equal(f.run.status, 'DONE');
  for (const task of f.tasks) {
    assert.equal(
      f.merges.filter((m) => m.entity_id === task.id).length,
      1,
      `task ${task.n} merged once`,
    );
  }
  for (const id of before) {
    const redone = f.implementJobs.filter((j) => j.task_id === id && j.created_at > killedAt);
    assert.equal(redone.length, 0, `merged task ${id} got no new implement job`);
  }
  assert.match(
    fs.readFileSync(path.join(repo, '.superswarm', 'broker.log'), 'utf8'),
    /requeued \d+ job\(s\)/,
  );
});
