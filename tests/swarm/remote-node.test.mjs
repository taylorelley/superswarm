import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gitOut } from '../../swarm/git.js';
import { jobRef } from '../../swarm/exchange.js';
import { signToken } from '../../swarm/remote/tokens.js';
import { ensureCert, fingerprintOf } from '../../swarm/remote/tls.js';
import {
  joinBroker,
  readEnrollments,
  certFileFor,
  runRemoteNode,
  profileMachine,
} from '../../swarm/remote/node.js';
import { createRunner } from './helpers/fake-runner-module.mjs';
import { remoteBroker } from './helpers/remote-broker.mjs';
import { tmpDir } from './helpers/git-fixture.mjs';

const until = async (what, check, ms = 30000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

test('profileMachine suggests between 1 and 4 agent slots', () => {
  const p = profileMachine();
  assert.ok(p.cpus >= 1);
  assert.ok(p.suggestedJobs >= 1 && p.suggestedJobs <= 4);
  assert.ok(p.suggestedVerify >= 1);
  assert.equal(typeof p.hostname, 'string');
});

test('joining pins the certificate and saves a private enrollment', async (t) => {
  const b = await remoteBroker(t);
  const home = tmpDir('swarm-node-home');
  const { enrollment, file } = await joinBroker({
    token: b.invite(),
    home,
    name: 'n1',
    maxAgentJobs: 2,
    maxVerify: 1,
  });
  assert.equal(enrollment.url, b.url);
  assert.equal(enrollment.fingerprint, b.fingerprint);
  assert.equal(enrollment.runner, 'opencode');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(
    fingerprintOf(fs.readFileSync(certFileFor(home, enrollment), 'utf8')),
    b.fingerprint,
  );
  assert.deepEqual(
    readEnrollments(home).map((e) => e.name),
    ['n1'],
  );
  assert.equal(b.store.get('SELECT name FROM nodes WHERE id = ?', enrollment.nodeId).name, 'n1');
  const again = await joinBroker({
    token: b.invite(),
    home,
    name: 'n1b',
    maxAgentJobs: 1,
    maxVerify: 1,
  });
  assert.deepEqual(
    readEnrollments(home).map((e) => e.name),
    ['n1b'],
    'joining again replaces the enrollment',
  );
  assert.notEqual(again.enrollment.nodeId, enrollment.nodeId);
  await assert.rejects(
    joinBroker({ token: `${b.invite()}x`, home, name: 'n2', maxAgentJobs: 1, maxVerify: 1 }),
    /not issued by this broker/,
  );
});

test('a node refuses a broker whose certificate is not the one in the token', async (t) => {
  const b = await remoteBroker(t);
  const other = ensureCert(tmpDir('swarm-tls-other'), ['127.0.0.1']);
  const inv = b.scheduler.createInvite({ ttlMs: 60_000, uses: 1 });
  const token = signToken(b.secret, {
    v: 1,
    id: inv.id,
    url: b.url,
    fp: other.fingerprint,
    exp: Date.now() + 60_000,
  });
  const home = tmpDir('swarm-node-home');
  await assert.rejects(
    joinBroker({ token, home, name: 'n1', maxAgentJobs: 1, maxVerify: 1 }),
    /intercepting the connection; not joining/,
  );
  assert.deepEqual(readEnrollments(home), []);
  assert.equal(b.store.get('SELECT used FROM invites WHERE id = ?', inv.id).used, 0);
});

test('a remote node runs jobs over HTTPS and stops when it is revoked', async (t) => {
  const b = await remoteBroker(t);
  const home = tmpDir('swarm-node-home');
  const { enrollment } = await joinBroker({
    token: b.invite(),
    home,
    name: 'n1',
    maxAgentJobs: 2,
    maxVerify: 1,
  });
  const logs = [];
  const node = await runRemoteNode({
    enrollment,
    home,
    runnerFactory: createRunner,
    log: (m) => logs.push(m),
  });
  t.after(() => node.stop());
  assert.ok(logs.includes(`node n1 is working for ${b.url} (2 agent slot(s))`));
  await until('both tasks to be implemented', () => b.results.filter((r) => r.ref).length === 2);
  const jobs = b.store.all(
    "SELECT id, lease_epoch, status, lease_node FROM jobs WHERE kind = 'IMPLEMENT' ORDER BY id",
  );
  for (const job of jobs) {
    assert.equal(job.status, 'DONE');
    assert.equal(job.lease_node, enrollment.nodeId);
    const files = await gitOut(b.exchange, [
      'ls-tree',
      '--name-only',
      jobRef('r1', job.id, job.lease_epoch),
    ]);
    assert.ok(
      files.split('\n').some((f) => f === 'a.js' || f === 'b.js'),
      files,
    );
  }
  assert.ok(
    b.store.get("SELECT spent_tokens FROM runs WHERE id = 'r1'").spent_tokens > 0,
    'usage was reported',
  );
  const cacheDir = path.join(home, 'cache', fs.readdirSync(path.join(home, 'cache'))[0]);
  assert.doesNotMatch(fs.readFileSync(path.join(cacheDir, 'config'), 'utf8'), /Bearer/);
  assert.match(
    fs.readFileSync(path.join(cacheDir, 'superswarm-credentials.config'), 'utf8'),
    /extraHeader = "Authorization: Bearer node_/,
  );

  b.scheduler.revokeNode('n1');
  const reason = await Promise.race([
    node.done,
    new Promise((r) => setTimeout(() => r('still running'), 10000)),
  ]);
  assert.match(reason, /no longer accepts this node/);
});

test('a node that cannot reach its broker waits, and can be stopped while waiting', async (t) => {
  const b = await remoteBroker(t);
  const home = tmpDir('swarm-node-home');
  const { enrollment } = await joinBroker({
    token: b.invite(),
    home,
    name: 'n1',
    maxAgentJobs: 1,
    maxVerify: 1,
  });
  await b.closeRemote();
  const logs = [];
  const controller = new AbortController();
  const starting = runRemoteNode({
    enrollment,
    home,
    runnerFactory: createRunner,
    log: (m) => logs.push(m),
    retryMs: 50,
    signal: controller.signal,
  });
  await until('the node to report the broker missing', () =>
    logs.some((l) => l.startsWith(`waiting for the broker at ${b.url}`)),
  );
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(logs.filter((l) => l.startsWith('waiting')).length, 1, 'said once');
  controller.abort();
  const node = await starting;
  assert.equal(await node.done, 'stopped');
  assert.equal(fs.existsSync(path.join(home, 'cache')), false, 'nothing was set up');
});

test("after the broker certificate changes, join --replace takes the old node's place", async (t) => {
  const b = await remoteBroker(t);
  const home = tmpDir('swarm-node-home');
  const first = await joinBroker({
    token: b.invite(),
    home,
    name: 'n1',
    maxAgentJobs: 1,
    maxVerify: 1,
  });
  // An enrollment left from an older address of this broker, as after a re-invite.
  const stale = { ...first.enrollment, url: 'https://127.0.0.1:1' };
  fs.writeFileSync(path.join(home, 'enrollments', 'stale.json'), JSON.stringify(stale));
  await assert.rejects(
    joinBroker({ token: b.invite(), home, name: 'n1', maxAgentJobs: 1, maxVerify: 1 }),
    /--replace/,
  );
  const second = await joinBroker({
    token: b.invite(),
    home,
    name: 'n1',
    maxAgentJobs: 1,
    maxVerify: 1,
    replace: true,
  });
  assert.deepEqual(
    readEnrollments(home).map((e) => e.nodeId),
    [second.enrollment.nodeId],
  );
  assert.equal(
    b.store.get('SELECT status FROM nodes WHERE id = ?', first.enrollment.nodeId).status,
    'REVOKED',
  );
});

test('a node stops, and says to join again, when the broker certificate is not the pinned one', async (t) => {
  const b = await remoteBroker(t);
  for (const swap of ['fingerprint', 'certificate']) {
    const home = tmpDir('swarm-node-home');
    const { enrollment } = await joinBroker({
      token: b.invite(),
      home,
      name: `n-${swap}`,
      maxAgentJobs: 1,
      maxVerify: 1,
    });
    if (swap === 'fingerprint') {
      const cert = fs.readFileSync(certFileFor(home, enrollment));
      enrollment.fingerprint = 'AA:'.repeat(31) + 'AA';
      fs.writeFileSync(certFileFor(home, enrollment), cert);
    } else {
      const other = tmpDir('swarm-other-cert');
      ensureCert(other, ['127.0.0.1']);
      fs.copyFileSync(path.join(other, 'tls', 'cert.pem'), certFileFor(home, enrollment));
    }
    const logs = [];
    const controller = new AbortController();
    const starting = runRemoteNode({
      enrollment,
      home,
      runnerFactory: createRunner,
      log: (m) => logs.push(m),
      retryMs: 50,
      signal: controller.signal,
    });
    const done = await Promise.race([
      starting.then((node) => node.done),
      new Promise((r) => setTimeout(() => r('still retrying'), 3000)),
    ]);
    controller.abort();
    await starting;
    assert.match(String(done), /certificate[\s\S]*join again/, swap);
  }
});

test('a node stops instead of retrying when the broker refuses remote nodes for its pack', async (t) => {
  const b = await remoteBroker(t, {
    remoteRefusal: () =>
      'remote nodes cannot run workflow pack "custom": it is configured by module path on the broker',
  });
  const home = tmpDir('swarm-node-home');
  const { enrollment } = await joinBroker({
    token: b.invite(),
    home,
    name: 'n1',
    maxAgentJobs: 1,
    maxVerify: 1,
  });
  const node = await runRemoteNode({
    enrollment,
    home,
    runnerFactory: createRunner,
    retryMs: 50,
  });
  t.after(() => node.stop());
  const reason = await Promise.race([
    node.done,
    new Promise((r) => setTimeout(() => r('still retrying'), 3000)),
  ]);
  await node.stop();
  assert.match(String(reason), /remote nodes cannot run workflow pack "custom"/);
  assert.equal(fs.existsSync(path.join(home, 'cache')), false, 'nothing was set up');
});
