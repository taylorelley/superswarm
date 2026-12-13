import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { panelSnapshot } from '../../packs/superagent/runs.js';
import {
  writePanelSnapshot,
  readPanelSnapshot,
  swarmPanelRows,
  panelExpired,
  FINISHED_VISIBLE_MS,
} from '../../swarm/panel.js';
import { renderPanel } from '../../core/panel.js';
import { tmpDir } from './helpers/git-fixture.mjs';

const RUN = {
  id: 'shop-1a2b3c',
  status: 'EXECUTING',
  reason: null,
  spent_micros: 1_250_000,
  spent_tokens: 42_000,
  budget: { usd: 20, tokens: null },
  tasks: [
    { status: 'MERGED' },
    { status: 'MERGED' },
    { status: 'IMPLEMENTING' },
    { status: 'ESCALATED' },
    { status: 'CANCELLED' },
  ],
  epics: [
    { slug: 'core', status: 'INTEGRATED', merged: 2, total: 2 },
    { slug: 'api', status: 'EXECUTING', merged: 0, total: 2 },
    { slug: 'cli', status: 'PLANNING', merged: 0, total: 0 },
  ],
  leased: [{ id: 'j1' }],
  rulings: [{}],
};

test('panelSnapshot summarises the latest run', () => {
  const snap = panelSnapshot(RUN, 5);
  assert.deepEqual(
    { ...snap, epics: snap.epics.length },
    {
      version: 1,
      at: 5,
      id: 'shop-1a2b3c',
      status: 'EXECUTING',
      reason: null,
      merged: 2,
      total: 4,
      escalated: 1,
      running: 1,
      spentUsd: 1.25,
      budgetUsd: 20,
      spentTokens: 42_000,
      budgetTokens: null,
      rulings: 1,
      epics: 3,
    },
  );
  assert.equal(panelSnapshot(undefined, 1), null);
});

test('the snapshot file is rewritten only when the run changes', () => {
  const dir = tmpDir('swarm-panel');
  const swarmDir = path.join(dir, '.superswarm');
  fs.mkdirSync(swarmDir);
  assert.equal(writePanelSnapshot(swarmDir, panelSnapshot(RUN, 1)), true);
  assert.equal(writePanelSnapshot(swarmDir, panelSnapshot(RUN, 2)), false, 'only the time moved');
  assert.equal(writePanelSnapshot(swarmDir, panelSnapshot({ ...RUN, status: 'PAUSED' }, 3)), true);
  assert.equal(readPanelSnapshot(dir, 10).status, 'PAUSED');
  assert.equal(readPanelSnapshot(tmpDir('swarm-none')), null);
});

test('a corrupt existing snapshot file is rewritten', () => {
  const dir = tmpDir('swarm-panel');
  const swarmDir = path.join(dir, '.superswarm');
  fs.mkdirSync(swarmDir);
  fs.writeFileSync(path.join(swarmDir, 'panel.json'), '{"version":');
  assert.equal(writePanelSnapshot(swarmDir, panelSnapshot(RUN, 1)), true);
  assert.equal(readPanelSnapshot(dir, 10).status, RUN.status);
});

test('a run that finished long ago leaves the panel', () => {
  const dir = tmpDir('swarm-panel-old');
  fs.mkdirSync(path.join(dir, '.superswarm'));
  writePanelSnapshot(
    path.join(dir, '.superswarm'),
    panelSnapshot({ ...RUN, status: 'DONE' }, 1_000),
  );
  assert.equal(readPanelSnapshot(dir, 2_000).status, 'DONE');
  assert.equal(readPanelSnapshot(dir, 1_000 + FINISHED_VISIBLE_MS + 1), null);
  // The TUI holds a snapshot it already read; it expires without a file change.
  const held = readPanelSnapshot(dir, 2_000);
  assert.equal(panelExpired(held, 2_000), false);
  assert.equal(panelExpired(held, 1_000 + FINISHED_VISIBLE_MS + 1), true);
  assert.equal(panelExpired({ ...held, status: 'EXECUTING' }, 1e15), false, 'unfinished stays');
  assert.equal(panelExpired(null), false);
});

test('swarmPanelRows lists the run, its epics and its spend', () => {
  const rows = swarmPanelRows(panelSnapshot(RUN, 1));
  assert.deepEqual(rows.header, { title: 'Swarm', right: '2/4', done: 2, total: 4 });
  assert.deepEqual(rows.rows, [
    { left: 'shop-1a2b3c', right: 'EXECUTING', tone: 'warning' },
    { left: 'core', right: '2/2 integrated' },
    { left: 'api', right: '0/2 executing' },
    { left: 'cli', right: 'planning' },
    { left: '1 running · 1 ruling', right: '$1.25/$20' },
  ]);
  const flat = swarmPanelRows(
    panelSnapshot(
      {
        ...RUN,
        status: 'PAUSED',
        reason: 'budget: spent $20.00 of $20.00',
        epics: [{ slug: 'main', status: 'EXECUTING', merged: 2, total: 4 }],
        budget: { usd: null, tokens: 50_000 },
        leased: [],
        rulings: [],
      },
      1,
    ),
  );
  assert.deepEqual(flat.rows, [
    { left: 'shop-1a2b3c', right: 'PAUSED', tone: 'warning' },
    { left: '⚠ budget: spent $20.00 of $20.00', tone: 'warning' },
    { left: '', right: '$1.25 · 42k/50k tok' },
  ]);
  assert.equal(swarmPanelRows(null), null);
});

const factory = () => ({
  box: (props, children = []) => ({ tag: 'box', props, children }),
  text: (props, children = []) => ({ tag: 'text', props, children }),
});
const texts = (node, out = []) => {
  if (node?.tag === 'text') for (const c of node.children) if (typeof c === 'string') out.push(c);
  for (const c of node?.children ?? []) if (typeof c === 'object') texts(c, out);
  return out;
};

test('the sidebar panel shows a Swarm section only when there is a run', () => {
  const theme = { text: 't', textMuted: 'm', accent: 'a', success: 's', warning: 'w' };
  const without = texts(renderPanel({ theme, now: 1 }, factory()));
  assert.ok(!without.includes('Swarm'));
  const withRun = texts(
    renderPanel({ theme, now: 1, swarm: swarmPanelRows(panelSnapshot(RUN, 1)) }, factory()),
  );
  const at = withRun.indexOf('Swarm');
  assert.ok(at >= 0, JSON.stringify(withRun));
  assert.ok(at < withRun.indexOf('Subagents'), 'the Swarm section comes before Subagents');
  for (const want of ['shop-1a2b3c', 'EXECUTING', 'api', '0/2 executing', '$1.25/$20']) {
    assert.ok(withRun.includes(want), `missing ${want}`);
  }
});

test('the rulings output shows findings a final re-review left', async () => {
  const { renderRulings } = await import('../../packs/superagent/render.js');
  const out = renderRulings({
    id: 'r1',
    rulings: [
      {
        entity_id: 'e1',
        at: 0,
        payload: {
          by: 'swarm',
          epic: 'core',
          ruling: 'merged with findings',
          findings: 'Minor: x',
        },
      },
    ],
  });
  assert.match(out, / {4}findings: Minor: x/);
});
