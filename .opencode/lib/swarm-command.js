/**
 * `/swarm`: run the superswarm CLI for this project and hand its output to
 * the session. The CLI needs Node 22.13 or later on PATH; OpenCode itself
 * may run the plugin under another runtime, so this never uses
 * process.execPath.
 *
 *   /swarm                 status of the latest run
 *   /swarm start <plan>    start a run
 *   /swarm pause|resume|cancel|sync|retry|rulings|stack|stop|doctor|nodes ...
 *
 * Not `invite`: its join token is a credential, and this command's output
 * goes into the session. The human runs `superswarm invite` in a terminal.
 */
import { execFile } from 'child_process';
import path from 'path';
import { packageRoot } from './paths.js';

export const SWARM_CLI = path.join(packageRoot, 'swarm', 'cli.js');
const ALLOWED = new Set([
  'status',
  'start',
  'pause',
  'resume',
  'cancel',
  'sync',
  'retry',
  'rulings',
  'stack',
  'stop',
  'doctor',
  'nodes',
]);

/** @returns {Promise<{ code: number, output: string }>} */
export const runSwarmCli = (args, { cwd, node = 'node', timeoutMs = 60000 } = {}) =>
  new Promise((resolve) => {
    execFile(
      node,
      ['--disable-warning=ExperimentalWarning', SWARM_CLI, ...args],
      { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const output = `${stdout}${stderr}`.trim();
        if (error && error.code === 'ENOENT') {
          resolve({
            code: 127,
            output: 'superswarm needs Node 22.13 or later on PATH (`node` was not found).',
          });
        } else
          resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, output });
      },
    );
  });

/** The text `/swarm <args>` expands to. */
export const swarmReport = async (args, { projectDir, run = runSwarmCli }) => {
  const words = String(args ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const [command = 'status', ...rest] = words;
  if (command === 'invite') {
    return [
      'A join token is a credential, so `/swarm` does not make one: it would land in this conversation.',
      'Your human partner runs `superswarm invite` in a terminal in this project; see docs/swarm.md, "Remote nodes".',
      '',
      'Tell your human partner this and stop. Do not take any other action.',
    ].join('\n');
  }
  if (!ALLOWED.has(command)) {
    return [
      `\`/swarm ${command}\` is not a swarm command. Use one of: ${[...ALLOWED].join(', ')}.`,
      '',
      'Tell your human partner this and stop. Do not take any other action.',
    ].join('\n');
  }
  const { code, output } = await run([command, ...rest], { cwd: projectDir });
  return [
    `\`superswarm ${[command, ...rest].join(' ')}\`${code === 0 ? '' : ` failed (exit ${code})`}:`,
    '',
    '```',
    output || '(no output)',
    '```',
    '',
    'Report this to your human partner and stop. Do not take any other action.',
  ].join('\n');
};
