import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { openStore } from '../../swarm/store.js';
import { git } from '../../swarm/git.js';
import { jobRef } from '../../swarm/exchange.js';
import { cliRepo, CLI, FAKE_RUNNER } from './helpers/cli-env.mjs';
import { tmpDir } from './helpers/git-fixture.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A flat plan of `count` independent tasks. */
const planText = (count) => {
  const rows = Array.from(
    { length: count },
    (_, i) => `| ${i + 1} — Task ${i + 1} | implementer | — | — | — |`,
  );
  const tasks = Array.from(
    { length: count },
    (_, i) => `### Task ${i + 1}: Task ${i + 1}\n\n**Files:**\n- Create: \`src/t${i + 1}.js\`\n`,
  );
  return `# Remote Plan\n\n## Task Order & Dependencies\n\n| Task | Agent | Depends on | Parallel with | Shared-file note |\n|---|---|---|---|---|\n${rows.join('\n')}\n\n---\n\n${tasks.join('\n')}`;
};

/** `superswarm join` as a separate process: a remote node with its own home. */
const startNode = (t, { token, name, env }) => {
  const home = tmpDir(`swarm-remote-${name}`);
  const child = spawn(
    process.execPath,
    [
      CLI,
      'join',
      '--token',
      token,
      '--name',
      name,
      '--max-jobs',
      '2',
      '--runner',
      FAKE_RUNNER,
      '--yes',
    ],
    {
      cwd: tmpDir('swarm-remote-cwd'),
      env: { ...env, SUPERSWARM_HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  t.after(() => {
    child.kill('SIGCONT');
    child.kill('SIGKILL');
  });
  return { child, home, exited, output: () => output };
};

const until = async (what, check, timeoutMs = 60000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await check();
    if (v) return v;
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what}`);
};

const turns = (logFile) =>
  fs.existsSync(logFile)
    ? fs
        .readFileSync(logFile, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

const invite = async (cli, uses) => {
  const r = await cli([
    'invite',
    '--host',
    '127.0.0.1',
    '--port',
    '0',
    '--uses',
    String(uses),
    '--ttl',
    '1h',
    '--json',
  ]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  return JSON.parse(r.stdout);
};

test('a run spreads over the local node and two remote nodes', async (t) => {
  const logFile = path.join(tmpDir('swarm-remote-log'), 'turns.jsonl');
  const { cli, env } = await cliRepo({
    plan: planText(8),
    swarm: { maxAgentJobs: 1, verify: 'node -e "process.exit(0)"' },
    env: { FAKE_RUNNER_DELAY_MS: '300', FAKE_RUNNER_LOG: logFile },
  });
  t.after(() => cli(['stop']));
  const inv = await invite(cli, 2);
  assert.match(
    inv.command,
    /^npx github:taylorelley\/superswarm join https:\/\/127\.0\.0\.1:\d+ --token \S+$/,
  );
  const n1 = startNode(t, { token: inv.token, name: 'n1', env });
  const n2 = startNode(t, { token: inv.token, name: 'n2', env });
  await until('both nodes to connect', async () => {
    const r = await cli(['nodes', '--json']);
    const nodes = JSON.parse(r.stdout).nodes;
    return ['n1', 'n2'].every((n) => nodes.find((x) => x.name === n)?.status === 'ONLINE');
  });
  const third = startNode(t, { token: inv.token, name: 'n3', env });
  assert.equal(await third.exited, 1);
  assert.match(third.output(), /used up/);

  assert.equal((await cli(['start', 'docs/plan.md'])).code, 0);
  const wait = await cli(['wait', '--timeout', '120']);
  assert.equal(wait.code, 0, wait.stdout + wait.stderr + n1.output() + n2.output());

  const implementers = turns(logFile).filter(
    (x) => x.event === 'start' && x.agent.includes('implementer'),
  );
  const ranOn = (home) => implementers.filter((x) => x.directory.startsWith(home)).length;
  assert.ok(ranOn(n1.home) > 0, `n1 implemented a task: ${n1.output()}`);
  assert.ok(ranOn(n2.home) > 0, 'n2 implemented a task');
  assert.equal(implementers.length, 8);

  const listing = await cli(['nodes']);
  assert.match(listing.stdout, /listening for remote nodes on https:\/\/127\.0\.0\.1:\d+/);
  assert.match(listing.stdout, /n1 — ONLINE/);
  assert.match(listing.stdout, /n2 — ONLINE/);

  // Revoked: the node is shut out at its next request and stops.
  const revoke = await cli(['nodes', 'revoke', 'n2']);
  assert.equal(revoke.code, 0, revoke.stderr);
  assert.match(revoke.stdout, /revoked n2/);
  assert.equal(await n2.exited, 1);
  assert.match(n2.output(), /no longer accepts this node/);
});

test('a node cut off mid-job loses the job to another node, and its late result is refused', async (t) => {
  const logFile = path.join(tmpDir('swarm-remote-log'), 'turns.jsonl');
  const { repo, cli, env } = await cliRepo({
    plan: planText(1),
    swarm: { maxAgentJobs: 0, leaseMs: 3000, heartbeatMs: 500 },
    env: { FAKE_RUNNER_DELAY_MS: '2500', FAKE_RUNNER_LOG: logFile },
  });
  t.after(() => cli(['stop']));
  const inv = await invite(cli, 2);
  const a = startNode(t, { token: inv.token, name: 'a', env });
  await until('node a to connect', async () =>
    JSON.parse((await cli(['nodes', '--json'])).stdout).nodes.some((x) => x.name === 'a'),
  );
  assert.equal((await cli(['start', 'docs/plan.md'])).code, 0);
  await until('node a to start the task', () =>
    turns(logFile).some((x) => x.event === 'start' && x.directory.startsWith(a.home)),
  );
  a.child.kill('SIGSTOP'); // the network is gone: no heartbeats, no result
  const b = startNode(t, { token: inv.token, name: 'b', env });
  const wait = await cli(['wait', '--timeout', '120']);
  assert.equal(wait.code, 0, wait.stdout + wait.stderr + b.output());
  a.child.kill('SIGCONT'); // back: its lease is long gone
  await until('node a to learn it lost the lease', () =>
    /lost the lease on job job_\w+; abandoning it/.test(a.output()),
  );

  const store = openStore(path.join(repo, '.superswarm', 'swarm.db'));
  try {
    const job = store.get("SELECT * FROM jobs WHERE kind = 'IMPLEMENT'");
    const ids = Object.fromEntries(
      store.all('SELECT id, name FROM nodes').map((n) => [n.name, n.id]),
    );
    const leases = store
      .all(
        "SELECT payload FROM events WHERE entity_id = ? AND type = 'LEASED' ORDER BY seq",
        job.id,
      )
      .map((e) => JSON.parse(e.payload));
    assert.deepEqual(
      leases.map((l) => [l.nodeId, l.epoch]),
      [
        [ids.a, 1],
        [ids.b, 2],
      ],
    );
    assert.equal(
      store.get(
        "SELECT COUNT(*) AS c FROM events WHERE entity_id = ? AND type = 'LEASE_EXPIRED'",
        job.id,
      ).c,
      1,
    );
    assert.equal(
      store.get("SELECT COUNT(*) AS c FROM events WHERE entity_id = ? AND type = 'DONE'", job.id).c,
      1,
    );
    assert.equal(job.lease_node, ids.b);
    const exchange = path.join(repo, '.superswarm', 'exchange.git');
    const run = store.get('SELECT id FROM runs').id;
    const stale = await git(exchange, ['rev-parse', '-q', '--verify', jobRef(run, job.id, 1)], {
      allowFail: true,
    });
    assert.equal(stale.code, 1, 'nothing landed for the lost epoch');
  } finally {
    store.close();
  }
  assert.match(a.output(), /lost the lease on job job_\w+; abandoning it/);
});

test('a remote node keeps its job through a broker crash and restart', async (t) => {
  const logFile = path.join(tmpDir('swarm-remote-log'), 'turns.jsonl');
  const { repo, cli, env } = await cliRepo({
    plan: planText(1),
    swarm: { maxAgentJobs: 0, heartbeatMs: 500 },
    env: { FAKE_RUNNER_DELAY_MS: '4000', FAKE_RUNNER_LOG: logFile },
  });
  t.after(() => cli(['stop']));
  const inv = await invite(cli, 1);
  const a = startNode(t, { token: inv.token, name: 'a', env });
  await until('node a to connect', async () =>
    JSON.parse((await cli(['nodes', '--json'])).stdout).nodes.some((x) => x.name === 'a'),
  );
  assert.equal((await cli(['start', 'docs/plan.md'])).code, 0);
  await until('node a to start the task', () =>
    turns(logFile).some((x) => x.event === 'start' && x.directory.startsWith(a.home)),
  );
  const { pid } = JSON.parse(
    fs.readFileSync(path.join(repo, '.superswarm', 'broker.json'), 'utf8'),
  );
  process.kill(pid, 'SIGKILL');
  await sleep(500);
  const wait = await cli(['wait', '--timeout', '120']); // starts a new broker on the same port
  assert.equal(wait.code, 0, wait.stdout + wait.stderr + a.output());
  const store = openStore(path.join(repo, '.superswarm', 'swarm.db'));
  try {
    const job = store.get("SELECT * FROM jobs WHERE kind = 'IMPLEMENT'");
    assert.equal(job.lease_epoch, 1, 'the job was not run again');
    assert.equal(
      store.get(
        "SELECT COUNT(*) AS c FROM events WHERE entity_id = ? AND type = 'LEASE_EXPIRED'",
        job.id,
      ).c,
      0,
    );
  } finally {
    store.close();
  }
  assert.ok(a.child.exitCode === null, 'the node is still running');
});
