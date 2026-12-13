import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolveSettings } from '../../swarm/config.js';
import { createBroker } from '../../swarm/broker/broker.js';
import { startHttp } from '../../swarm/broker/http.js';
import { readToken, verifyToken } from '../../swarm/remote/tokens.js';
import { fetchPeerCert } from '../../swarm/remote/client.js';
import { joinBroker } from '../../swarm/remote/node.js';
import { createRunner } from './helpers/fake-runner-module.mjs';
import { makeRepo, tmpDir } from './helpers/git-fixture.mjs';

const brokerFor = (repo) =>
  createBroker({
    repoRoot: repo,
    settings: resolveSettings({
      project: { verify: 'node -e "process.exit(0)"', home: tmpDir('swarm-home') },
    }),
    runnerFactory: createRunner,
    tickMs: 50,
  });

test('an invite starts the node listener and signs a token for it', async (t) => {
  const repo = await makeRepo();
  const broker = await brokerFor(repo);
  t.after(() => broker.stop());
  assert.equal(broker.remote(), null, 'loopback only until the first invite');
  const r = await broker.invite({ host: '127.0.0.1', port: 0, ttlMs: 60_000, uses: 2 });
  assert.match(r.url, /^https:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(r.command, `npx github:taylorelley/superswarm join ${r.url} --token ${r.token}`);
  const payload = readToken(r.token);
  assert.equal(payload.url, r.url);
  assert.equal(payload.fp, r.fingerprint);
  const secret = fs.readFileSync(path.join(repo, '.superswarm', 'secret'), 'utf8');
  assert.equal(verifyToken(secret, r.token, Date.now()).id, payload.id);
  assert.equal((await fetchPeerCert(r.url)).fingerprint, r.fingerprint);
  const port = Number(new URL(r.url).port);
  assert.deepEqual(broker.remote(), { host: '127.0.0.1', port, fingerprint: r.fingerprint });
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(repo, '.superswarm', 'remote.json'), 'utf8')),
    {
      host: '127.0.0.1',
      port,
    },
  );
  const second = await broker.invite({});
  assert.equal(second.url, r.url, 'a later invite reuses the address');
  await assert.rejects(broker.invite({ uses: 0 }), /uses must be a whole number/);
  await assert.rejects(broker.invite({ ttlMs: -1 }), /ttlMs must be a number/);
});

test('nodes that joined are listed and can be revoked; the listener survives a restart', async (t) => {
  const repo = await makeRepo();
  let broker = await brokerFor(repo);
  t.after(() => broker.stop());
  const r = await broker.invite({ host: '127.0.0.1', port: 0, ttlMs: 60_000, uses: 1 });
  await joinBroker({
    token: r.token,
    home: tmpDir('swarm-node-home'),
    name: 'box',
    maxAgentJobs: 1,
    maxVerify: 1,
  });
  assert.deepEqual(
    broker.nodes().map((n) => [n.name, n.status]),
    [['box', 'ONLINE']],
  );
  assert.throws(() => broker.revoke('ghost'), /no remote node ghost/);
  assert.deepEqual(broker.revoke('box'), { revoked: ['box'], requeued: 0 });
  assert.equal(broker.nodes()[0].status, 'REVOKED');

  await broker.stop();
  broker = await brokerFor(repo);
  assert.equal(
    `https://127.0.0.1:${broker.remote().port}`,
    r.url,
    'listening again on the same address',
  );
  assert.equal(
    (await fetchPeerCert(r.url)).fingerprint,
    r.fingerprint,
    'with the same certificate',
  );
});

test('the admin API offers invite, nodes and revoke', async (t) => {
  const repo = await makeRepo();
  const broker = await brokerFor(repo);
  t.after(() => broker.stop());
  const { server, port } = await startHttp({
    broker,
    token: 't',
    onShutdown: () => {},
    version: 'v',
  });
  t.after(() => server.close());
  const call = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const inv = await call('POST', '/api/invite', {
    host: '127.0.0.1',
    port: 0,
    ttlMs: 60_000,
    uses: 1,
  });
  assert.equal(inv.status, 200);
  assert.ok(inv.body.token);
  const nodes = await call('GET', '/api/nodes');
  assert.deepEqual(nodes.body.remote.host, '127.0.0.1');
  assert.ok(Array.isArray(nodes.body.nodes));
  const ghost = await call('POST', '/api/nodes/ghost/revoke');
  assert.equal(ghost.status, 404);
  assert.match(ghost.body.error, /no remote node ghost/);
});

test('a garbage remote.json does not stop the broker, and an invite still works', async (t) => {
  const repo = await makeRepo();
  const swarmDir = path.join(repo, '.superswarm');
  fs.mkdirSync(swarmDir, { recursive: true });
  fs.writeFileSync(path.join(swarmDir, 'remote.json'), '{"host": "127.0.0.1", "po');
  const broker = await brokerFor(repo);
  t.after(() => broker.stop());
  assert.equal(broker.remote(), null, 'not listening for remote nodes');
  const r = await broker.invite({ host: '127.0.0.1', port: 0, ttlMs: 60_000, uses: 1 });
  assert.match(r.url, /^https:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(swarmDir, 'remote.json'), 'utf8')).host,
    '127.0.0.1',
    'rewritten whole',
  );
});
