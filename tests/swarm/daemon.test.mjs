import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../../swarm/store.js';
import { createScheduler } from '../../swarm/scheduler.js';
import superagent from '#superagent-pack/index.js';
import { createLocalClient } from '../../swarm/client-local.js';
import { createNodeDaemon } from '../../swarm/node/daemon.js';

const task = (n) => ({
  n,
  title: `T${n}`,
  brief: `b${n}`,
  writeGlobs: [`f${n}.js`],
  readGlobs: [],
  verify: null,
  deps: [],
});
const until = async (cond, ms = 2000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};

const setup = (n, { deadlineMin = 45 } = {}) => {
  const store = openStore(':memory:');
  const results = [];
  const scheduler = createScheduler({
    workflow: superagent,
    store,
    leaseMs: 90_000,
    deadlinesMin: { IMPLEMENT: deadlineMin },
    applyResult: ({ job, result }) => results.push({ id: job.id, result }),
  });
  scheduler.createRun({
    runId: 'r1',
    planPath: 'p.md',
    plan: { title: 'P', tasks: Array.from({ length: n }, (_, i) => task(i + 1)) },
    baseSha: 'a'.repeat(40),
  });
  const client = createLocalClient({ scheduler });
  const jobStatus = () => store.all('SELECT status, infra_retries FROM jobs ORDER BY created_at');
  return { store, scheduler, client, results, jobStatus };
};

const daemonFor = (client, execute, extra = {}) =>
  createNodeDaemon({
    client,
    info: { id: 'local', name: 'test', isLocal: true, maxAgentJobs: 2, maxVerify: 1, versions: {} },
    maxAgentJobs: 2,
    heartbeatMs: 10,
    pollMs: 10,
    execute,
    ...extra,
  });

test('runs jobs up to its capacity and reports their results', async () => {
  const { client, results } = setup(5);
  let live = 0;
  let peak = 0;
  const daemon = daemonFor(client, async (job) => {
    live += 1;
    peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 20));
    live -= 1;
    return { outcome: 'done', n: job.input.n };
  });
  assert.equal(await daemon.start(), 'local');
  await until(() => results.length === 5);
  assert.equal(peak, 2);
  assert.deepEqual(results.map((r) => r.result.n).sort(), [1, 2, 3, 4, 5]);
  await daemon.stop();
});

test('a lost lease aborts the job and drops its result', async () => {
  const { client, store, results } = setup(1);
  let reason = null;
  const daemon = daemonFor(
    client,
    (job, signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          reason = signal.reason;
          resolve({ outcome: 'done' });
        });
      }),
  );
  await daemon.start();
  await until(() => daemon.activeCount() === 1);
  store.run('UPDATE jobs SET lease_epoch = lease_epoch + 1'); // someone else holds it now
  await until(() => reason !== null);
  assert.equal(reason, 'lost');
  await until(() => daemon.activeCount() === 0);
  assert.equal(results.length, 0);
  await daemon.stop();
});

test('a deadline aborts the job, whose result is still reported', async () => {
  const { client, results } = setup(1, { deadlineMin: 0.0005 }); // 30 ms
  const daemon = daemonFor(
    client,
    (job, signal) =>
      new Promise((resolve) =>
        signal.addEventListener('abort', () =>
          resolve({ outcome: signal.reason === 'deadline' ? 'timeout' : 'x' }),
        ),
      ),
  );
  await daemon.start();
  await until(() => results.length === 1);
  assert.equal(results[0].result.outcome, 'timeout');
  await daemon.stop();
});

test('a thrown error is reported as a node failure and the job is requeued', async () => {
  const { client, jobStatus } = setup(1);
  let calls = 0;
  const daemon = daemonFor(client, async () => {
    calls += 1;
    if (calls === 1) throw new Error('runner crashed');
    return { outcome: 'done' };
  });
  await daemon.start();
  await until(() => jobStatus()[0].status === 'DONE');
  assert.equal(jobStatus()[0].infra_retries, 1);
  await daemon.stop();
});

test('the usage on a thrown error is reported with the failure and counted', async () => {
  const { client, store } = setup(1);
  const daemon = daemonFor(client, async () => {
    throw Object.assign(new Error('no verdict'), {
      usage: { model: 'm', inputTokens: 7, outputTokens: 3, costUsd: 0.5 },
    });
  });
  await daemon.start();
  await until(() => store.get('SELECT spent_micros FROM runs').spent_micros >= 500000);
  assert.equal(store.get('SELECT spent_tokens FROM runs').spent_tokens >= 10, true);
  await daemon.stop();
});

test('stop aborts running jobs without reporting them', async () => {
  const { client, results, jobStatus } = setup(1);
  const daemon = daemonFor(
    client,
    (job, signal) =>
      new Promise((resolve) =>
        signal.addEventListener('abort', () => resolve({ outcome: 'done' })),
      ),
  );
  await daemon.start();
  await until(() => daemon.activeCount() === 1);
  await daemon.stop();
  assert.equal(results.length, 0);
  assert.equal(jobStatus()[0].status, 'LEASED', 'left for the reaper or restart recovery');
});

const unreachable = () => Object.assign(new Error('cannot reach the broker'), { retryable: true });

test('a result the broker cannot be reached for is retried until it is delivered', async () => {
  const { client, jobStatus } = setup(1);
  let downFor = 3;
  const flaky = {
    ...client,
    complete: async (...a) => {
      if (downFor-- > 0) throw unreachable();
      return client.complete(...a);
    },
  };
  const daemon = daemonFor(flaky, async () => ({ outcome: 'done' }), { retryDelaysMs: [5] });
  await daemon.start();
  await until(() => jobStatus()[0].status === 'DONE');
  assert.equal(jobStatus()[0].infra_retries, 0, 'not re-run');
  await daemon.stop();
});

test('a result that cannot be delivered still reports what the job spent', async () => {
  const { client, store } = setup(1);
  const refusing = {
    ...client,
    complete: async () => {
      throw Object.assign(new Error('refused'), { status: 400 });
    },
  };
  const usage = { model: 'm', inputTokens: 7, outputTokens: 3, costUsd: 0.5 };
  const daemon = daemonFor(refusing, async () => ({ outcome: 'done', usage }));
  await daemon.start();
  await until(() => store.get('SELECT spent_micros FROM runs').spent_micros >= 500000);
  await daemon.stop();
});

test('a delivery that fails after the node was stopped does not report a failure', async () => {
  const { client, jobStatus } = setup(1);
  let release;
  const gate = new Promise((r) => (release = r));
  let attempted = false;
  const failures = [];
  const wrapped = {
    ...client,
    complete: async () => {
      attempted = true;
      await gate;
      throw Object.assign(new Error('refused'), { status: 400 });
    },
    fail: async (...a) => {
      failures.push(a);
      return client.fail(...a);
    },
  };
  const daemon = daemonFor(wrapped, async () => ({ outcome: 'done' }));
  await daemon.start();
  await until(() => attempted);
  const stopping = daemon.stop();
  release();
  await stopping;
  assert.equal(failures.length, 0, 'nothing reported for a node that was stopped');
  assert.equal(jobStatus()[0].status, 'LEASED');
});

test('a lease answered after stop() launches nothing', async () => {
  const { client } = setup(1);
  let release;
  const gate = new Promise((r) => (release = r));
  let asked = false;
  const slow = {
    ...client,
    lease: async (...a) => {
      asked = true;
      await gate;
      return client.lease(...a);
    },
  };
  let executed = 0;
  const daemon = daemonFor(slow, async () => {
    executed += 1;
    return { outcome: 'done' };
  });
  const starting = daemon.start();
  await until(() => asked);
  const stopping = daemon.stop();
  release();
  await starting;
  await stopping;
  assert.equal(executed, 0);
  assert.equal(daemon.activeCount(), 0);
});

/**
 * A daemon whose complete() always fails as unreachable; `sends` counts the
 * attempts. Its failure report is dropped, so the broker never queues the job
 * again and only the one delivery is counted (a retry would send again, on
 * its own schedule).
 */
const unreachableDaemon = (extra) => {
  const { client } = setup(1);
  const sends = { n: 0 };
  const down = {
    ...client,
    fail: async () => ({}),
    complete: async () => {
      sends.n += 1;
      throw unreachable();
    },
  };
  return { sends, daemon: daemonFor(down, async () => ({ outcome: 'done' }), extra) };
};

test('stopping during a delivery backoff sends nothing more and returns promptly', async () => {
  const { sends, daemon } = unreachableDaemon({ retryDelaysMs: [60_000] });
  await daemon.start();
  await until(() => sends.n === 1);
  const began = Date.now();
  await daemon.stop();
  assert.ok(Date.now() - began < 1000, 'stop did not wait out the backoff');
  assert.equal(sends.n, 1);
});

test('a backoff is cut to the delivery budget, and nothing is sent past it', async () => {
  const { sends, daemon } = unreachableDaemon({ retryDelaysMs: [60_000], deliverForMs: 100 });
  await daemon.start();
  await until(() => sends.n >= 1);
  await new Promise((r) => setTimeout(r, 400));
  const settled = sends.n;
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(sends.n, settled, 'no send once the budget was spent');
  assert.ok(settled < 10);
  const began = Date.now();
  await daemon.stop();
  assert.ok(Date.now() - began < 1000);
});
