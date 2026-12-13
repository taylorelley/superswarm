import { test } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import tls from 'node:tls';
import path from 'node:path';
import { git, gitOut } from '../../swarm/git.js';
import { jobRef } from '../../swarm/exchange.js';
import { uploadRef } from '../../swarm/remote/git-http.js';
import { ensureCert } from '../../swarm/remote/tls.js';
import { cleanUsage } from '../../swarm/remote/server.js';
import {
  createRemoteClient,
  fetchPeerCert,
  BrokerError,
  endpoint,
} from '../../swarm/remote/client.js';
import { remoteBroker } from './helpers/remote-broker.mjs';
import { tmpDir, writeFile, commitAll } from './helpers/git-fixture.mjs';

test('remote spend is reduced to numbers the budget can add', () => {
  assert.equal(cleanUsage(undefined), undefined);
  assert.deepEqual(cleanUsage({ costUsd: 'lots', inputTokens: -4, outputTokens: 2.6, model: 7 }), {
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 3,
    model: 'unknown',
  });
  assert.deepEqual(cleanUsage({ costUsd: 0.25, inputTokens: 10, outputTokens: 5, model: 'm' }), {
    costUsd: 0.25,
    inputTokens: 10,
    outputTokens: 5,
    model: 'm',
  });
});

test('hello needs nothing; the certificate is pinned by fingerprint', async (t) => {
  const b = await remoteBroker(t);
  const peer = await fetchPeerCert(b.url);
  assert.equal(peer.fingerprint, b.fingerprint);
  const anon = createRemoteClient({ url: b.url, cert: peer.cert, fingerprint: b.fingerprint });
  assert.deepEqual(await anon.hello(), { protocol: 1, version: '9.9.9' });
  const other = ensureCert(tmpDir('swarm-tls-other'), ['127.0.0.1']);
  const wrongPin = createRemoteClient({
    url: b.url,
    cert: peer.cert,
    fingerprint: other.fingerprint,
  });
  await assert.rejects(
    wrongPin.hello(),
    (e) => /not the one this node joined/.test(e.message) && e.certificate && !e.retryable,
  );
  const wrongCa = createRemoteClient({ url: b.url, cert: other.cert, fingerprint: b.fingerprint });
  await assert.rejects(
    wrongCa.hello(),
    (e) => /does not trust/.test(e.message) && e.certificate && !e.retryable,
  );
  await assert.rejects(fetchPeerCert('http://127.0.0.1:1'), /must be https/);
  await assert.rejects(anon.register({}), (e) => e instanceof BrokerError && e.status === 401);
});

test('register, lease, heartbeat; a stale or foreign result is refused', async (t) => {
  const b = await remoteBroker(t);
  const { client, nodeId } = b.enroll('n1');
  assert.equal(
    await client.register({ maxAgentJobs: 1, maxVerify: 1, versions: { superswarm: 'x' } }),
    nodeId,
  );
  assert.equal(client.settings().heartbeatMs, 1000);
  assert.ok(b.logs.includes('node n1 connected (x)'));
  const jobs = await client.lease(nodeId, 5);
  assert.equal(jobs.length, 1, 'capped at the registered maxAgentJobs');
  const [job] = jobs;
  assert.deepEqual(await client.heartbeat(nodeId, [{ id: job.id, epoch: job.epoch }]), {
    renewed: [job.id],
    lost: [],
  });
  await assert.rejects(
    client.complete(nodeId, job.id, job.epoch, { ref: 'refs/heads/main', headSha: b.baseSha }),
    (e) => e.status === 400 && /result ref must be/.test(e.message),
  );
  await assert.rejects(
    client.complete(nodeId, job.id, job.epoch, {
      ref: jobRef('r1', job.id, job.epoch),
      headSha: b.baseSha,
    }),
    /was not pushed/,
  );
  await assert.rejects(
    client.complete(nodeId, job.id, job.epoch + 1, { ref: null }),
    (e) => e.status === 409,
  );
  await client.fail(nodeId, job.id, job.epoch, 'runner crashed', {
    costUsd: 0.5,
    inputTokens: 3,
    outputTokens: 4,
    model: 'm',
  });
  assert.equal(b.store.get('SELECT status FROM jobs WHERE id = ?', job.id).status, 'READY');
  assert.equal(b.store.get("SELECT spent_tokens FROM runs WHERE id = 'r1'").spent_tokens, 7);
});

test('register is refused before the node is recorded when the broker refuses remote nodes', async (t) => {
  const b = await remoteBroker(t, {
    remoteRefusal: () =>
      'remote nodes cannot run workflow pack "custom": it is configured by module path on the broker',
  });
  const { client } = b.enroll('n1');
  await assert.rejects(
    client.register({ maxAgentJobs: 9, maxVerify: 3, versions: { superswarm: 'x' } }),
    (e) =>
      e instanceof BrokerError &&
      e.status === 403 &&
      /remote nodes cannot run workflow pack "custom"/.test(e.message),
  );
  assert.equal(client.settings(), null, 'no job settings were handed out');
  assert.equal(
    b.store.get("SELECT max_agent_jobs FROM nodes WHERE name = 'n1'").max_agent_jobs,
    2,
    'register did not record the node (the enrolled cap stands)',
  );
});

test('a node speaking another protocol is told how to upgrade', async (t) => {
  const b = await remoteBroker(t);
  const { nodeId, credential } = b.enroll('n1');
  const res = await new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port: new URL(b.url).port,
        path: '/node/v1/lease',
        method: 'POST',
        ca: b.cert,
        headers: {
          'x-superswarm-protocol': '999',
          authorization: `Bearer ${nodeId}.${credential}`,
        },
      },
      (r) => {
        let text = '';
        r.on('data', (c) => (text += c));
        r.on('end', () => resolve({ status: r.statusCode, body: JSON.parse(text) }));
      },
    );
    req.on('error', reject);
    req.end('{}');
  });
  assert.equal(res.status, 426);
  assert.match(res.body.error, /npx github:taylorelley\/superswarm#v9\.9\.9 node/);
});

test('git over HTTPS: partial clone, only the held job upload ref, stale epochs refused, revoked nodes shut out', async (t) => {
  const b = await remoteBroker(t);
  const n = b.enroll('n1');
  await n.client.register({ maxAgentJobs: 2, maxVerify: 1, versions: {} });
  const [job] = await n.client.lease(n.nodeId, 1);
  const work = tmpDir('swarm-node-work');
  const clone = path.join(work, 'c');
  await git(work, ['clone', '-q', '--filter=blob:none', `${b.url}/git/exchange.git`, clone], {
    env: n.gitEnv,
  });
  assert.equal(await gitOut(clone, ['rev-parse', 'HEAD']), b.baseSha);
  writeFile(clone, 'a.js', 'one\n');
  const head = await commitAll(clone, 'task 1');
  const pushUrl = (id, epoch) => `${b.url}/git/push/${id}/${epoch}/exchange.git`;
  const ref = jobRef('r1', job.id, job.epoch);
  const upload = uploadRef('r1', job.id, job.epoch);
  const push = (env, url, spec) => git(clone, ['push', url, spec], { env, allowFail: true });

  assert.notEqual(
    (await push(n.gitEnv, `${b.url}/git/exchange.git`, `HEAD:${upload}`)).code,
    0,
    'the fetch URL takes no pushes',
  );
  const other = await push(n.gitEnv, pushUrl(job.id, job.epoch), 'HEAD:refs/heads/swarm/r1');
  assert.notEqual(other.code, 0);
  assert.match(other.stderr, /refusing to update refs\/heads\/swarm\/r1/);
  assert.equal(await gitOut(b.exchange, ['rev-parse', 'refs/heads/swarm/r1']), b.baseSha);

  // The node never writes the result ref itself.
  const direct = await push(n.gitEnv, pushUrl(job.id, job.epoch), `HEAD:${ref}`);
  assert.notEqual(direct.code, 0);
  assert.match(direct.stderr, /may update only refs\/swarm\/r1\/in\//);
  assert.equal((await push(n.gitEnv, pushUrl(job.id, job.epoch), `HEAD:${upload}`)).code, 0);
  assert.equal(await gitOut(b.exchange, ['rev-parse', upload]), head);
  assert.notEqual(
    (await push(n.gitEnv, pushUrl(job.id, job.epoch), `:${upload}`)).code,
    0,
    'no deletes',
  );
  assert.equal(await gitOut(b.exchange, ['rev-parse', upload]), head);
  const missing = await git(b.exchange, ['rev-parse', '-q', '--verify', ref], { allowFail: true });
  assert.notEqual(missing.code, 0, 'no result ref before the result is accepted');
  await n.client.complete(n.nodeId, job.id, job.epoch, {
    ref,
    headSha: head,
    outcome: 'done',
    usage: { costUsd: 'x' },
  });
  assert.equal(b.store.get('SELECT status FROM jobs WHERE id = ?', job.id).status, 'DONE');
  assert.equal(b.results.at(-1).usage.costUsd, 0);
  assert.equal(await gitOut(b.exchange, ['rev-parse', ref]), head, 'made on acceptance');
  const gone = await git(b.exchange, ['rev-parse', '-q', '--verify', upload], { allowFail: true });
  assert.notEqual(gone.code, 0, 'the upload ref is dropped');

  // The lease is lost (here: expired and reaped): a push for that epoch is refused before git runs.
  const [second] = await n.client.lease(n.nodeId, 1);
  b.clock.t += 200_000;
  b.scheduler.reap();
  const secondRef = uploadRef('r1', second.id, second.epoch);
  assert.notEqual(
    (await push(n.gitEnv, pushUrl(second.id, second.epoch), `HEAD:${secondRef}`)).code,
    0,
  );
  assert.ok(b.logs.some((l) => l.includes(`refused a push from node n1 for job ${second.id}`)));
  assert.equal(
    (await git(b.exchange, ['rev-parse', '-q', '--verify', secondRef], { allowFail: true })).code,
    1,
  );

  // Another node cannot push under this node's lease.
  const m = b.enroll('n2');
  const [third] = await n.client.lease(n.nodeId, 1);
  const thirdRef = uploadRef('r1', third.id, third.epoch);
  assert.notEqual(
    (await push(m.gitEnv, pushUrl(third.id, third.epoch), `HEAD:${thirdRef}`)).code,
    0,
  );

  // Revoked: no fetch, no protocol. Without a credential: nothing either.
  b.scheduler.revokeNode('n1');
  assert.notEqual(
    (await git(clone, ['fetch', 'origin'], { env: n.gitEnv, allowFail: true })).code,
    0,
  );
  const ls = (env) =>
    git(work, ['ls-remote', `${b.url}/git/exchange.git`], { env, allowFail: true });
  assert.notEqual((await ls(n.gitEnv)).code, 0);
  await assert.rejects(n.client.lease(n.nodeId, 1), (e) => e.status === 401);
  assert.notEqual((await ls({ GIT_SSL_CAINFO: b.certFile })).code, 0);
  assert.match((await ls(m.gitEnv)).stdout, /refs\/heads\/swarm\/r1/);
});

test('an IPv6 URL connects to the bare address, with no SNI for an IP', () => {
  assert.deepEqual(endpoint(new URL('https://[::1]:7443')), {
    host: '::1',
    port: 7443,
    servername: undefined,
  });
  assert.deepEqual(endpoint(new URL('https://10.0.0.2:7443')), {
    host: '10.0.0.2',
    port: 7443,
    servername: undefined,
  });
  assert.deepEqual(endpoint(new URL('https://broker.lan')), {
    host: 'broker.lan',
    port: 443,
    servername: 'broker.lan',
  });
});

test('a reply cut off mid-body is a retryable error, not a hang', async (t) => {
  const { cert, key, fingerprint } = ensureCert(tmpDir('swarm-tls-cut'), ['127.0.0.1']);
  const server = https.createServer({ cert, key }, (req, res) => {
    // Promise a long body, send part of it, then drop the connection.
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' });
    res.write('{"partial":');
    setTimeout(() => res.socket.destroy(), 20);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = `https://127.0.0.1:${server.address().port}`;
  const client = createRemoteClient({ url, cert, fingerprint });
  await assert.rejects(
    client.register({}),
    (e) => e.retryable === true && /mid-answer/.test(e.message),
  );
});

test('a result ref is made only for a result accepted under its lease, and never moved', async (t) => {
  const b = await remoteBroker(t);
  const n = b.enroll('n1');
  await n.client.register({ maxAgentJobs: 2, maxVerify: 1, versions: {} });
  const [job] = await n.client.lease(n.nodeId, 1);
  const work = tmpDir('swarm-node-work');
  const clone = path.join(work, 'c');
  await git(work, ['clone', '-q', '--filter=blob:none', `${b.url}/git/exchange.git`, clone], {
    env: n.gitEnv,
  });
  writeFile(clone, 'a.js', 'one\n');
  const head = await commitAll(clone, 'task 1');
  const pushTo = (j) =>
    git(
      clone,
      [
        'push',
        `${b.url}/git/push/${j.id}/${j.epoch}/exchange.git`,
        `HEAD:${uploadRef('r1', j.id, j.epoch)}`,
      ],
      { env: n.gitEnv },
    );
  const has = async (ref) =>
    (await git(b.exchange, ['rev-parse', '-q', '--verify', ref], { allowFail: true })).code === 0;
  const done = (j) =>
    n.client.complete(n.nodeId, j.id, j.epoch, {
      ref: jobRef('r1', j.id, j.epoch),
      headSha: head,
      outcome: 'done',
    });

  // The push lands, then the lease is lost before the result arrives: the
  // upload is left as scratch, and no result ref is made.
  await pushTo(job);
  b.clock.t += 200_000;
  b.scheduler.reap();
  await assert.rejects(done(job), (e) => e.status === 409);
  assert.equal(await has(jobRef('r1', job.id, job.epoch)), false);

  // Leased again: a result ref that already exists is never moved, and the
  // result is not recorded.
  const [again] = await n.client.lease(n.nodeId, 1);
  assert.equal(again.id, job.id);
  await pushTo(again);
  const ref = jobRef('r1', again.id, again.epoch);
  await git(b.exchange, ['update-ref', ref, b.baseSha]);
  await assert.rejects(done(again), (e) => e.status === 409 && /could not create/.test(e.message));
  assert.equal(await gitOut(b.exchange, ['rev-parse', ref]), b.baseSha);
  assert.equal(b.store.get('SELECT status FROM jobs WHERE id = ?', job.id).status, 'LEASED');

  // Once the way is clear, the result is accepted and the ref made with it;
  // every upload ref of the job is dropped.
  await git(b.exchange, ['update-ref', '-d', ref]);
  await done(again);
  assert.equal(await gitOut(b.exchange, ['rev-parse', ref]), head);
  assert.equal(b.store.get('SELECT status FROM jobs WHERE id = ?', job.id).status, 'DONE');
  assert.equal(await has(uploadRef('r1', job.id, job.epoch)), false);
  assert.equal(await has(uploadRef('r1', again.id, again.epoch)), false);
});

test('a result ref already at the reported commit counts as made; any other value is refused', async (t) => {
  const b = await remoteBroker(t);
  const n = b.enroll('n1');
  await n.client.register({ maxAgentJobs: 2, maxVerify: 1, versions: {} });
  const [job] = await n.client.lease(n.nodeId, 1);
  const work = tmpDir('swarm-node-work');
  const clone = path.join(work, 'c');
  await git(work, ['clone', '-q', '--filter=blob:none', `${b.url}/git/exchange.git`, clone], {
    env: n.gitEnv,
  });
  writeFile(clone, 'a.js', 'one\n');
  const head = await commitAll(clone, 'task 1');
  await git(
    clone,
    [
      'push',
      `${b.url}/git/push/${job.id}/${job.epoch}/exchange.git`,
      `HEAD:${uploadRef('r1', job.id, job.epoch)}`,
    ],
    { env: n.gitEnv },
  );
  const ref = jobRef('r1', job.id, job.epoch);
  const done = () =>
    n.client.complete(n.nodeId, job.id, job.epoch, { ref, headSha: head, outcome: 'done' });
  const status = () => b.store.get('SELECT status FROM jobs WHERE id = ?', job.id).status;

  // Left by an earlier attempt whose transaction did not commit: another commit is refused.
  await git(b.exchange, ['update-ref', ref, b.baseSha]);
  await assert.rejects(done(), (e) => e.status === 409);
  assert.equal(status(), 'LEASED');
  assert.equal(b.results.length, 0);
  assert.equal(await gitOut(b.exchange, ['rev-parse', ref]), b.baseSha);

  // The same commit: the retry goes through.
  await git(b.exchange, ['update-ref', ref, head]);
  await done();
  assert.equal(status(), 'DONE');
  assert.equal(await gitOut(b.exchange, ['rev-parse', ref]), head);
});

test('a request without a credential is answered before its body is read', async (t) => {
  const b = await remoteBroker(t);
  const status = await new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port: new URL(b.url).port,
        path: '/node/v1/complete',
        method: 'POST',
        ca: b.cert,
        headers: { 'x-superswarm-protocol': '1', 'transfer-encoding': 'chunked' },
      },
      (r) => {
        r.resume();
        resolve(r.statusCode);
        req.destroy();
      },
    );
    req.on('error', (e) => (req.destroyed ? undefined : reject(e)));
    req.write('{"partial":'); // and never finished
    setTimeout(() => reject(new Error('no answer while the body was still open')), 3000).unref();
  });
  assert.equal(status, 401);
});

test('a malformed join token is a 401, not a 500', async (t) => {
  const b = await remoteBroker(t);
  const peer = await fetchPeerCert(b.url);
  const anon = createRemoteClient({ url: b.url, cert: peer.cert, fingerprint: b.fingerprint });
  for (const token of ['garbage', 'a.b', '']) {
    await assert.rejects(
      anon.join({ token, name: 'x' }),
      (e) => e instanceof BrokerError && e.status === 401,
      token,
    );
  }
});

test('an invalid request target is a 400 and does not take the broker down', async (t) => {
  const b = await remoteBroker(t);
  const raw = await new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: '127.0.0.1',
      port: Number(new URL(b.url).port),
      ca: b.cert,
    });
    let text = '';
    socket.setEncoding('utf8');
    socket.on('secureConnect', () =>
      socket.write('GET //[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'),
    );
    socket.on('data', (d) => (text += d));
    socket.on('error', () => {});
    socket.on('close', () => resolve(text));
    setTimeout(() => reject(new Error('no answer')), 3000).unref();
  });
  assert.ok(raw === '' || /^HTTP\/1\.1 400 /.test(raw), raw);
  const anon = createRemoteClient({ url: b.url, cert: b.cert, fingerprint: b.fingerprint });
  assert.deepEqual(await anon.hello(), { protocol: 1, version: '9.9.9' });
});

/** Send a POST's headers and half a body, run `between`, then finish; resolves with the status. */
const slowPost = (b, credential, nodeId, between) =>
  new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port: new URL(b.url).port,
        path: `/node/v1/${between.route}`,
        method: 'POST',
        ca: b.cert,
        headers: {
          'x-superswarm-protocol': '1',
          'transfer-encoding': 'chunked',
          authorization: `Bearer ${nodeId}.${credential}`,
        },
      },
      (r) => {
        r.resume();
        r.on('end', () => resolve(r.statusCode));
      },
    );
    req.on('error', reject);
    req.write('{"maxAgentJobs":1,');
    setTimeout(() => {
      between.run();
      req.end(`"nodeId":"${nodeId}"}`);
    }, 150);
  });

test('a node revoked while its body is being read is refused, not dispatched', async (t) => {
  const b = await remoteBroker(t);
  const lease = b.enroll('slow-lease');
  await lease.client.register({ maxAgentJobs: 2, maxVerify: 1, versions: {} });
  const status = await slowPost(b, lease.credential, lease.nodeId, {
    route: 'lease',
    run: () => b.scheduler.revokeNode('slow-lease'),
  });
  assert.equal(status, 401);
  assert.equal(b.store.get("SELECT COUNT(*) AS n FROM jobs WHERE status = 'LEASED'").n, 0);

  const reg = b.enroll('slow-register');
  const status2 = await slowPost(b, reg.credential, reg.nodeId, {
    route: 'register',
    run: () => b.scheduler.revokeNode('slow-register'),
  });
  assert.equal(status2, 401);
  const row = b.store.get('SELECT * FROM nodes WHERE name = ?', 'slow-register');
  assert.equal(row.status, 'REVOKED');
});
