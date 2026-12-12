import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveSettings } from '../../core/config.js';
import { commandsToRegister as coreCommandsToRegister } from '../../core/commands.js';
import { commandsToRegister, expandCommand } from '../../.opencode/lib/commands.js';
import { swarmReport, runSwarmCli } from '../../.opencode/lib/swarm-command.js';
import { cliRepo } from './helpers/cli-env.mjs';

test('/swarm registers in OpenCode only, and only while the swarm is enabled', () => {
  const names = (s, existing) => commandsToRegister(s, existing).commands.map((c) => c.name);
  assert.ok(names(resolveSettings({})).includes('swarm'));
  assert.ok(
    !names(resolveSettings({ projectFile: { swarm: { enabled: false } } })).includes('swarm'),
  );
  assert.ok(
    !coreCommandsToRegister(resolveSettings({})).commands.some((c) => c.name === 'swarm'),
    'not in Claude Code',
  );
  const { conflicts } = commandsToRegister(resolveSettings({}), new Set(['swarm']));
  assert.deepEqual(conflicts, [{ kind: 'command', name: 'swarm' }]);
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

test('expandCommand routes /swarm and a real CLI call works', async () => {
  const { repo } = await cliRepo({
    plan: '# P\n\n### Task 1: One\n\n**Files:**\n- Create: `a.txt`\n',
  });
  const text = await expandCommand('swarm', 'status', {
    settings: resolveSettings({}),
    projectDir: repo,
  });
  assert.match(text, /No swarm runs yet/);
  const missing = await runSwarmCli(['status'], { cwd: repo, node: 'no-such-node-binary' });
  assert.equal(missing.code, 127);
});
