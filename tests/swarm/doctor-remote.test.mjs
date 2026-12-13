import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enrollmentChecks } from '../../swarm/doctor.js';
import { renderNodes } from '../../swarm/render.js';
import { renderStatus } from '../../packs/superagent/render.js';
import { joinBroker } from '../../swarm/remote/node.js';
import { remoteBroker } from './helpers/remote-broker.mjs';
import { tmpDir } from './helpers/git-fixture.mjs';

test('doctor checks each broker this machine joined', async (t) => {
  const b = await remoteBroker(t);
  const home = tmpDir('swarm-node-home');
  await joinBroker({ token: b.invite(), home, name: 'n1', maxAgentJobs: 1, maxVerify: 1 });
  assert.deepEqual(await enrollmentChecks(home), [
    { name: 'node n1', ok: true, detail: `${b.url}: broker superswarm 9.9.9` },
  ]);
  await b.closeRemote();
  const [down] = await enrollmentChecks(home);
  assert.equal(down.ok, false);
  assert.match(down.detail, /cannot reach/);
  assert.deepEqual(await enrollmentChecks(tmpDir('swarm-empty-home')), []);
});

const NODES = [
  {
    id: 'local',
    name: 'host',
    is_local: 1,
    status: 'ONLINE',
    max_agent_jobs: 4,
    leased: 1,
    versions: {},
    last_seen_at: 0,
  },
  {
    id: 'node_1',
    name: 'gpu-box',
    is_local: 0,
    status: 'ONLINE',
    max_agent_jobs: 2,
    leased: 2,
    versions: { superswarm: '2026.12.3' },
    last_seen_at: 95_000,
  },
  {
    id: 'node_2',
    name: 'old',
    is_local: 0,
    status: 'REVOKED',
    max_agent_jobs: 1,
    leased: 0,
    versions: {},
    last_seen_at: 0,
  },
];

test('renderNodes lists every node and how to revoke one', () => {
  const text = renderNodes(
    { nodes: NODES, remote: { host: '10.0.0.5', port: 7420, fingerprint: 'AA' } },
    { now: 100_000 },
  );
  assert.equal(
    text,
    [
      'listening for remote nodes on https://10.0.0.5:7420',
      '  local — ONLINE — 1/4 job(s)',
      '  gpu-box — ONLINE — 2/2 job(s) superswarm 2026.12.3, seen 5s ago',
      '  old — REVOKED — 0/1 job(s), seen 2m ago',
      'revoke one with: superswarm nodes revoke <name>',
    ].join('\n'),
  );
  assert.match(
    renderNodes({ nodes: [NODES[0]], remote: null }),
    /^not listening for remote nodes: superswarm invite starts that\n {2}local/,
  );
});

test('status names the node a job runs on, and lists the remote nodes', () => {
  const run = {
    id: 'r1',
    status: 'EXECUTING',
    plan_path: 'p.md',
    reason: null,
    budget: {},
    spent_micros: 0,
    spent_tokens: 0,
    run_branch: 'swarm/r1',
    tasks: [{ id: 't1', n: 1, title: 'One', status: 'IMPLEMENTING', epic: 'main', fix_round: 0 }],
    epics: [{ id: 'e1', slug: 'main', status: 'EXECUTING', merged: 0, total: 1 }],
    leased: [
      { id: 'j1', kind: 'IMPLEMENT', lease_node: 'node_1', n: 1, epic: 'main', updated_at: 0 },
    ],
    rulings: [],
    events: [],
  };
  const text = renderStatus({ runs: [run], nodes: NODES, activeJobs: 0 }, { now: 1000 });
  assert.match(text, /IMPLEMENT task 1 on gpu-box \(1s\)/);
  assert.match(text, /\nnodes: gpu-box online$/);
});
