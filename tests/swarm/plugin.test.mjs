// Superswarm's OpenCode plugin (plugin/): the server part registers the
// swarm-execution skill and /swarm while the swarm is enabled, and the TUI
// part shows the broker's panel snapshot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import server, { setup as serverSetup } from '../../plugin/server.js';
import tui from '../../plugin/tui.js';
import { swarmReport, runSwarmCli } from '../../plugin/command.js';
import { discoverSkills, splitFrontmatter } from '../../plugin/skills.js';
import { writePanelSnapshot } from '../../swarm/panel.js';
import { swarmDirFor } from '../../swarm/paths.js';
import { panelSnapshot } from '#superagent-pack/runs.js';
import { cliRepo } from './helpers/cli-env.mjs';
import { tmpDir } from './helpers/git-fixture.mjs';

/** A fake OpenCode 2 server context that records what the plugin adds. */
const fakeServer = ({ directory, commands = [] }) => {
  const added = { skills: [], commands: [], prompts: [] };
  const ctx = {
    location: { directory },
    skill: {
      transform: async (fn) =>
        fn({ get: () => undefined, add: (skill) => added.skills.push(skill) }),
    },
    command: {
      list: async () => ({ data: commands.map((name) => ({ name })) }),
      transform: async (fn) => fn({ add: (command) => added.commands.push(command) }),
    },
    session: { prompt: async (p) => added.prompts.push(p) },
  };
  return { ctx, added };
};

const isolatedEnv = (dir) => ({
  HOME: dir,
  SUPERSWARM_CONFIG_DIR: path.join(dir, 'config'),
  PATH: process.env.PATH,
});

test('the plugin entries are V2 plugins with superswarm ids', () => {
  assert.equal(server.id, 'superswarm');
  assert.equal(tui.id, 'superswarm.tui');
  assert.equal(typeof server.setup, 'function');
  assert.equal(typeof tui.setup, 'function');
  const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.exports['.'].import, './plugin/server.js');
  assert.equal(pkg.exports['./tui'].import, './plugin/tui.js');
});

test('the server part registers the skill and /swarm, which runs the CLI', async () => {
  const dir = tmpDir();
  const { ctx, added } = fakeServer({ directory: dir });
  const calls = [];
  const report = async (args, opts) => {
    calls.push({ args, opts });
    return `report for ${args}`;
  };
  await serverSetup(ctx, { report, env: isolatedEnv(dir) });
  assert.deepEqual(
    added.skills.map((s) => s.id),
    ['swarm-execution'],
  );
  assert.match(added.skills[0].description, /superswarm/);
  assert.ok(path.isAbsolute(added.skills[0].path));
  assert.deepEqual(
    added.commands.map((c) => c.name),
    ['swarm'],
  );
  await added.commands[0].execute({ sessionID: 's1', prompt: { text: 'status' } });
  assert.deepEqual(calls, [{ args: 'status', opts: { projectDir: dir } }]);
  assert.equal(added.prompts[0].text, 'report for status');
  assert.equal(added.prompts[0].sessionID, 's1');
});

test('nothing is registered while the swarm is off, and a taken /swarm is left alone', async () => {
  const dir = tmpDir();
  const off = fakeServer({ directory: dir });
  await serverSetup(off.ctx, { env: { ...isolatedEnv(dir), SUPERSWARM_DISABLE: '1' } });
  assert.deepEqual(off.added, { skills: [], commands: [], prompts: [] });

  const taken = fakeServer({ directory: dir, commands: ['swarm'] });
  await serverSetup(taken.ctx, { env: isolatedEnv(dir) });
  assert.equal(taken.added.skills.length, 1);
  assert.deepEqual(taken.added.commands, []);
});

test('/swarm runs the CLI and wraps its output', async () => {
  const calls = [];
  const run = async (args, opts) => {
    calls.push({ args, opts });
    return { code: 0, output: 'No swarm runs yet.' };
  };
  const text = await swarmReport('', { projectDir: '/p', run });
  assert.deepEqual(calls, [{ args: ['status'], opts: { cwd: '/p' } }]);
  assert.match(text, /No swarm runs yet\./);
  assert.match(text, /stop\. Do not take any other action/);
  await swarmReport('start docs/plan.md', { projectDir: '/p', run });
  assert.deepEqual(calls[1].args, ['start', 'docs/plan.md']);
  const refused = await swarmReport('rm -rf', { projectDir: '/p', run });
  assert.match(refused, /not a swarm command/);
  assert.equal(calls.length, 2);
  await swarmReport('nodes revoke box', { projectDir: '/p', run });
  assert.deepEqual(calls[2].args, ['nodes', 'revoke', 'box']);
  const invite = await swarmReport('invite --uses 2', { projectDir: '/p', run });
  assert.match(invite, /join token is a credential/);
  assert.match(invite, /`superswarm invite` in a terminal/);
  assert.equal(calls.length, 3, 'no token is made through /swarm');
});

test('/swarm against a real CLI, and without node on PATH', async () => {
  const { repo } = await cliRepo({
    plan: '# P\n\n### Task 1: One\n\n**Files:**\n- Create: `a.txt`\n',
  });
  const text = await swarmReport('status', { projectDir: repo });
  assert.match(text, /No swarm runs yet/);
  const missing = await runSwarmCli(['status'], { cwd: repo, node: 'no-such-node-binary' });
  assert.equal(missing.code, 127);
});

test('skills are read with their frontmatter', () => {
  assert.deepEqual(splitFrontmatter('---\nname: x\ndescription: "Use when y"\n---\nBody\n'), {
    frontmatter: { name: 'x', description: 'Use when y' },
    content: 'Body\n',
  });
  assert.deepEqual(
    discoverSkills().map((s) => s.id),
    ['swarm-execution'],
  );
});

/** A recording stand-in for OpenTUI and Solid. */
const fakeRuntime = () => {
  const box = (props, children = []) => ({ tag: 'box', props, children });
  const text = (props, children = []) => ({ tag: 'text', props, children });
  let value = 0;
  const watchers = [];
  return {
    h: { box, text },
    insert: (root, fn) => {
      const paint = () => {
        root.children = [].concat(fn() ?? []);
      };
      watchers.push(paint);
      paint();
    },
    createSignal: (initial) => {
      value = initial;
      return [() => value, (f) => ((value = f(value)), watchers.forEach((w) => w()))];
    },
  };
};
const textsOf = (node, out = []) => {
  if (node?.tag === 'text') for (const c of node.children) if (typeof c === 'string') out.push(c);
  for (const c of node?.children ?? []) if (typeof c === 'object') textsOf(c, out);
  return out;
};

test('the TUI part shows the latest run and follows the snapshot file', async () => {
  const dir = tmpDir();
  let slot = null;
  const context = {
    location: { directory: dir },
    ui: { slot: (s) => ((slot = s), () => {}) },
  };
  const runtime = fakeRuntime();
  const stop = await tui.setup(context, {
    loadRuntime: async () => runtime,
    env: isolatedEnv(dir),
    pollMs: 10,
  });
  assert.equal(slot.append, 'sidebar.content');
  const root = slot.render({ sessionID: 's1' });
  assert.deepEqual(textsOf(root), [], 'nothing outside a swarm');

  const swarmDir = swarmDirFor(dir);
  fs.mkdirSync(swarmDir, { recursive: true });
  const run = {
    id: 'shop-1a2b3c',
    status: 'EXECUTING',
    reason: null,
    spent_micros: 0,
    spent_tokens: 0,
    budget: null,
    epics: [],
    tasks: [{ status: 'MERGED' }, { status: 'IMPLEMENTING' }],
    leased: [{ id: 'j1' }],
    rulings: [],
  };
  writePanelSnapshot(swarmDir, panelSnapshot(run, Date.now()));
  await new Promise((r) => setTimeout(r, 100));
  const shown = textsOf(root);
  assert.equal(shown[0], 'Swarm', JSON.stringify(shown));
  assert.ok(shown.includes('shop-1a2b3c') && shown.includes('EXECUTING'), JSON.stringify(shown));
  stop();
});

test('the TUI part stays out of the way when the swarm is off or OpenTUI is missing', async () => {
  const dir = tmpDir();
  const context = { location: { directory: dir }, ui: { slot: () => assert.fail('no slot') } };
  assert.equal(
    await tui.setup(context, {
      loadRuntime: async () => fakeRuntime(),
      env: { ...isolatedEnv(dir), SUPERSWARM_DISABLE: '1' },
    }),
    undefined,
  );
  assert.equal(
    await tui.setup(context, { loadRuntime: async () => null, env: isolatedEnv(dir) }),
    undefined,
  );
});
