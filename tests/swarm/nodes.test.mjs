import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../../swarm/store.js';
import { createScheduler } from '../../swarm/scheduler.js';
import superagent from '../../packs/superagent/index.js';

const task = (n, writeGlobs) => ({
  n,
  title: `T${n}`,
  brief: `### Task ${n}: T${n}`,
  writeGlobs,
  readGlobs: [],
  verify: null,
  deps: [],
});

const setup = () => {
  const clock = { t: 1_000_000 };
  const store = openStore(':memory:');
  const scheduler = createScheduler({
    workflow: superagent,
    store,
    now: () => clock.t,
    leaseMs: 90_000,
    deadlinesMin: { IMPLEMENT: 45 },
    applyResult: () => {},
  });
  return { store, scheduler, clock };
};
const INFO = { maxAgentJobs: 2, maxVerify: 1, versions: { superswarm: 'x' } };

test('an invite enrolls as many nodes as it allows, then no more', () => {
  const { scheduler, clock } = setup();
  const inv = scheduler.createInvite({ ttlMs: 60_000, uses: 2 });
  assert.equal(inv.expiresAt, 1_060_000);
  const a = scheduler.enrollNode({ inviteId: inv.id, name: 'a', ...INFO });
  assert.match(a.nodeId, /^node_[0-9a-f]{12}$/);
  assert.throws(
    () => scheduler.enrollNode({ inviteId: inv.id, name: 'a', ...INFO }),
    /already joined/,
  );
  scheduler.enrollNode({ inviteId: inv.id, name: 'b', ...INFO });
  assert.throws(() => scheduler.enrollNode({ inviteId: inv.id, name: 'c', ...INFO }), /used up/);
  const late = scheduler.createInvite({ ttlMs: 60_000, uses: 1 });
  clock.t += 60_000;
  assert.throws(() => scheduler.enrollNode({ inviteId: late.id, name: 'd', ...INFO }), /expired/);
  assert.throws(
    () => scheduler.enrollNode({ inviteId: 'inv_nope', name: 'e', ...INFO }),
    /expired/,
  );
  const fresh = scheduler.createInvite({ ttlMs: 60_000, uses: 1 });
  assert.throws(
    () => scheduler.enrollNode({ inviteId: fresh.id, name: 'no spaces', ...INFO }),
    /may use letters/,
  );
});

test('a credential authenticates its node and is stored only as a hash', () => {
  const { store, scheduler } = setup();
  const inv = scheduler.createInvite({ ttlMs: 60_000, uses: 1 });
  const { nodeId, credential } = scheduler.enrollNode({ inviteId: inv.id, name: 'box', ...INFO });
  assert.equal(scheduler.authenticateNode(`Bearer ${nodeId}.${credential}`)?.name, 'box');
  assert.equal(scheduler.authenticateNode(`Bearer ${nodeId}.${credential}x`), null);
  assert.equal(scheduler.authenticateNode(`Bearer ${credential}`), null);
  assert.equal(scheduler.authenticateNode(undefined), null);
  const row = store.get('SELECT * FROM nodes WHERE id = ?', nodeId);
  assert.equal(row.credential_hash.includes(credential), false);
  assert.equal(row.is_local, 0);
  assert.equal(row.trusted_integrator, 0);
});

test('revoking a node shuts it out and requeues the jobs it holds', () => {
  const { store, scheduler } = setup();
  scheduler.createRun({
    runId: 'r1',
    planPath: 'docs/plan.md',
    plan: { title: 'Plan', tasks: [task(1, ['a.js'])] },
    baseSha: 'a'.repeat(40),
  });
  const inv = scheduler.createInvite({ ttlMs: 60_000, uses: 1 });
  const { nodeId, credential } = scheduler.enrollNode({ inviteId: inv.id, name: 'box', ...INFO });
  const [job] = scheduler.lease(nodeId, 1);
  assert.equal(scheduler.listNodes().find((n) => n.id === nodeId).leased, 1);
  assert.deepEqual(scheduler.revokeNode('box'), { revoked: ['box'], requeued: 1 });
  assert.equal(scheduler.authenticateNode(`Bearer ${nodeId}.${credential}`), null);
  assert.equal(store.get('SELECT status FROM jobs WHERE id = ?', job.id).status, 'READY');
  assert.equal(scheduler.listNodes().find((n) => n.id === nodeId).status, 'REVOKED');
  assert.deepEqual(scheduler.revokeNode('box'), { revoked: [], requeued: 0 });
  scheduler.registerNode({
    id: 'local',
    name: 'host',
    isLocal: true,
    maxAgentJobs: 1,
    maxVerify: 1,
    versions: {},
  });
  assert.deepEqual(
    scheduler.revokeNode('local'),
    { revoked: [], requeued: 0 },
    'the local node cannot be revoked',
  );
  const again = scheduler.createInvite({ ttlMs: 60_000, uses: 1 });
  assert.ok(
    scheduler.enrollNode({ inviteId: again.id, name: 'box', ...INFO }),
    'a revoked name can join again',
  );
});

test('a remote node not heard from in a lease period is listed OFFLINE', () => {
  const { scheduler, clock } = setup();
  const inv = scheduler.createInvite({ ttlMs: 60_000, uses: 1 });
  scheduler.enrollNode({ inviteId: inv.id, name: 'box', ...INFO });
  scheduler.registerNode({
    id: 'local',
    name: 'host',
    isLocal: true,
    maxAgentJobs: 1,
    maxVerify: 1,
    versions: {},
  });
  assert.deepEqual(
    scheduler.listNodes().map((n) => [n.name, n.status]),
    [
      ['host', 'ONLINE'],
      ['box', 'ONLINE'],
    ],
  );
  clock.t += 90_001;
  assert.deepEqual(
    scheduler.listNodes().map((n) => [n.name, n.status]),
    [
      ['host', 'ONLINE'],
      ['box', 'OFFLINE'],
    ],
  );
  assert.deepEqual(scheduler.listNodes()[1].versions, { superswarm: 'x' });
});

test('an idle node that keeps polling stays ONLINE', () => {
  const { scheduler, clock } = setup();
  const inv = scheduler.createInvite({ ttlMs: 60_000, uses: 1 });
  const { nodeId } = scheduler.enrollNode({ inviteId: inv.id, name: 'box', ...INFO });
  for (let i = 0; i < 3; i += 1) {
    clock.t += 60_000;
    assert.deepEqual(scheduler.lease(nodeId, 2), [], 'nothing to do');
  }
  assert.equal(scheduler.listNodes().find((n) => n.name === 'box').status, 'ONLINE');
});

test('joining again with replace revokes the old node of that name and requeues nothing it lacks', () => {
  const { scheduler } = setup();
  const inv = scheduler.createInvite({ ttlMs: 60_000, uses: 3 });
  const first = scheduler.enrollNode({ inviteId: inv.id, name: 'box', ...INFO });
  assert.deepEqual(first.replaced, []);
  assert.throws(
    () => scheduler.enrollNode({ inviteId: inv.id, name: 'box', ...INFO }),
    /--replace/,
  );
  const second = scheduler.enrollNode({ inviteId: inv.id, name: 'box', ...INFO, replace: true });
  assert.deepEqual(second.replaced, [first.nodeId]);
  const byId = Object.fromEntries(scheduler.listNodes().map((n) => [n.id, n.status]));
  assert.equal(byId[first.nodeId], 'REVOKED');
  assert.equal(byId[second.nodeId], 'ONLINE');
});

test('a node on another version of the pack gets no jobs; one on the same version, or none, does', () => {
  const { store, scheduler } = setup();
  scheduler.createRun({
    runId: 'r1',
    planPath: 'docs/plan.md',
    plan: { title: 'Plan', tasks: [task(1, ['a.js']), task(2, ['b.js'])] },
    baseSha: 'a'.repeat(40),
  });
  const run = store.get('SELECT workflow, workflow_version FROM runs WHERE id = ?', 'r1');
  assert.deepEqual({ ...run }, { workflow: 'superagent', workflow_version: superagent.version });
  const node = (name, packs) =>
    scheduler.registerNode({
      id: `node_${name}`,
      name,
      isLocal: false,
      maxAgentJobs: 1,
      maxVerify: 1,
      versions: packs ? { packs } : {},
    });
  node('old', { superagent: '0.9.0' });
  node('same', { superagent: superagent.version });
  node('unknown', null);
  assert.deepEqual(scheduler.lease('node_old', 1), []);
  assert.equal(scheduler.lease('node_same', 1).length, 1);
  assert.equal(scheduler.lease('node_unknown', 1).length, 1);
});

test('an unfinished run moves to the broker pack version once nothing of it is leased', () => {
  const { store, scheduler } = setup();
  scheduler.createRun({
    runId: 'r1',
    planPath: 'docs/plan.md',
    plan: { title: 'Plan', tasks: [task(1, ['a.js'])] },
    baseSha: 'a'.repeat(40),
  });
  store.run("UPDATE runs SET workflow_version = '0.9.0' WHERE id = 'r1'");
  scheduler.registerNode({
    id: 'local',
    name: 'l',
    isLocal: true,
    maxAgentJobs: 1,
    maxVerify: 1,
    versions: {},
  });
  const [job] = scheduler.lease('local', 1);
  assert.equal(scheduler.adoptPackVersion(), 0, 'a job is out');
  store.run("UPDATE jobs SET status = 'READY' WHERE id = ?", job.id);
  assert.equal(scheduler.adoptPackVersion(), 1);
  assert.equal(
    store.get("SELECT workflow_version FROM runs WHERE id = 'r1'").workflow_version,
    superagent.version,
  );
  const event = store.get("SELECT payload FROM events WHERE type = 'WORKFLOW_UPDATED'");
  assert.deepEqual(JSON.parse(event.payload), {
    workflow: 'superagent',
    from: '0.9.0',
    to: superagent.version,
  });
  assert.equal(scheduler.adoptPackVersion(), 0);
});
