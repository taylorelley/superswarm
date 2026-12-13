// @ts-check
/**
 * The superswarm commands. `swarm/cli.js` is the executable; it loads this
 * module after hiding node:sqlite's experimental-feature warning.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { loadSettings } from './config.js';
import { migrate } from './migrate.js';
import { createBroker } from './broker/broker.js';
import { startHttp } from './broker/http.js';
import {
  acquireLock,
  ensureBroker,
  runningBroker,
  callBroker,
  writeBrokerInfo,
  brokerInfoPath,
} from './broker/process.js';
import { createRunner as createOpenCodeRunner } from './node/runner-opencode.js';
import { renderNodes } from './render.js';
import { loadWorkflow } from './workflows.js';
import { runDoctor } from './doctor.js';
import { packageVersion, homeDir, swarmDirFor, needsStateMigration } from './paths.js';
import { createOpenCodeRunner as openCodeRunnerAt } from './node/runner-opencode.js';
import { profileMachine, joinBroker, readEnrollments, runRemoteNode } from './remote/node.js';
import { readToken } from './remote/tokens.js';

const CLI_PATH = fileURLToPath(new URL('./cli.js', import.meta.url));
const USAGE = `  superswarm start <plan.md> [--budget-usd N] [--budget-tokens N]
                                start a run (starts the broker if needed)
  superswarm status [--json] [--all]
  superswarm wait [run] [--timeout <s>]
  superswarm pause|cancel|sync [run]   (run defaults to the latest)
  superswarm resume [run] [--budget-usd +N] [--budget-tokens +N]
  superswarm rulings [run]      what the lead and the architect decided
  superswarm stack [run]        one branch per integrated epic, for stacked PRs
  superswarm retry <task-or-epic-id>
  superswarm stop               stop this repository's broker
  superswarm invite [--host H] [--port P] [--ttl 24h] [--uses 1] [--json]
                                a join token for a remote node, and the command to run there
  superswarm nodes [revoke <name>]
                                list the broker's nodes, or revoke a remote one
  superswarm join [url] --token T [--name N] [--max-jobs N] [--opencode-url U] [--replace] [--yes]
                                on a remote machine: join a broker, then work for it
  superswarm node [--broker url]
                                on a remote machine: work for the broker it joined
  superswarm doctor             check what a run needs
  superswarm migrate [--user]   move .swarm/ to .superswarm/ and superagent.json's swarm
                                settings to superswarm.json (--user: your user settings too)
  superswarm broker [--repo D]  run the broker in the foreground (internal)`;

const VALUE_FLAGS = [
  'repo',
  'timeout',
  'budget-usd',
  'budget-tokens',
  'host',
  'port',
  'ttl',
  'uses',
  'token',
  'name',
  'max-jobs',
  'opencode-url',
  'runner',
  'broker',
];
const BOOLEAN_FLAGS = ['json', 'all', 'help', 'yes', 'replace', 'user'];

/** @param {string[]} argv */
const parseArgs = (argv) => {
  /** @type {string[]} */
  const positional = [];
  /** @type {Record<string, string | boolean>} */
  const flags = {};
  /** @type {string[]} */
  const unknown = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [key, inline] = a.slice(2).split(/=(.*)/s);
      const next = argv[i + 1];
      if (!VALUE_FLAGS.includes(key) && !BOOLEAN_FLAGS.includes(key)) unknown.push(a);
      else if (VALUE_FLAGS.includes(key) && inline !== undefined) flags[key] = inline;
      else if (VALUE_FLAGS.includes(key) && next !== undefined) {
        flags[key] = next;
        i += 1;
      } else flags[key] = true;
    } else positional.push(a);
  }
  return { positional, flags, unknown };
};

/**
 * A non-negative number from a flag, `+N` allowed; undefined when absent.
 * @param {string | boolean | undefined} value @param {string} name
 */
const amount = (value, name) => {
  if (value === undefined) return undefined;
  const n = Number(String(value).trim().replace(/^\+/, ''));
  if (typeof value !== 'string' || !value.trim() || !Number.isFinite(n) || n < 0) {
    throw new Error(`--${name} needs a number, e.g. --${name} 20`);
  }
  return n;
};

/**
 * A whole number of at least `min` from a flag; undefined when absent.
 * @param {string | boolean | undefined} value @param {string} name @param {number} [min]
 */
const whole = (value, name, min = 1) => {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (typeof value !== 'string' || !Number.isInteger(n) || n < min)
    throw new Error(`--${name} needs a whole number of at least ${min}`);
  return n;
};

/** `90s`, `30m`, `24h`, `7d` (a bare number is hours) in milliseconds. @param {string | boolean | undefined} value */
export const duration = (value) => {
  if (value === undefined) return undefined;
  const m = String(value)
    .trim()
    .match(/^(\d+(?:\.\d+)?)\s*([smhd]?)$/);
  if (typeof value !== 'string' || !m || Number(m[1]) <= 0)
    throw new Error('--ttl needs a duration such as 30m, 24h or 7d');
  const unit = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] || 'h'] ?? 3_600_000;
  return Math.round(Number(m[1]) * unit);
};

/** A log that drops a line repeating the one before it. */
const makeLog = () => {
  let last = '';
  return (/** @type {string} */ msg) => {
    if (msg === last) return;
    last = msg;
    console.log(`${new Date().toISOString()} ${msg}`);
  };
};

/** @param {string} question */
const confirm = async (question) => {
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
};

/**
 * Work for a broker this machine joined, until stopped (or revoked).
 * @param {import('./remote/node.js').Enrollment} enrollment @param {string} home
 */
const runNodeForeground = async (enrollment, home) => {
  const log = makeLog();
  const runnerFactory =
    enrollment.runner === 'opencode'
      ? createOpenCodeRunner
      : (await import(pathToFileURL(enrollment.runner).href)).createRunner;
  // The daemon's timers do not hold the process open; this does, until the node stops.
  const keepAlive = setInterval(() => {}, 1 << 30);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  try {
    const node = await runRemoteNode({
      enrollment,
      home,
      runnerFactory,
      log,
      signal: controller.signal,
    });
    const reason = await node.done;
    log(`node ${enrollment.name} stopped: ${reason}`);
    return reason === 'stopped' ? 0 : 1;
  } finally {
    // Also when the node fails to start, so the error ends the process.
    clearInterval(keepAlive);
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
  }
};

/**
 * `superswarm join`: check this machine, ask, trade the token for a node
 * credential, then work. Never installs anything.
 * @param {string | undefined} urlArg @param {Record<string, string | boolean>} flags
 */
const joinCommand = async (urlArg, flags) => {
  if (typeof flags.token !== 'string')
    throw new Error('usage: superswarm join [url] --token <token>');
  const payload = readToken(flags.token);
  if (urlArg && urlArg.replace(/\/+$/, '') !== payload.url.replace(/\/+$/, ''))
    throw new Error(`the token is for ${payload.url}, not ${urlArg}`);
  const home = homeDir({});
  const profile = profileMachine();
  const settings = settingsFor(process.cwd());
  const runner =
    typeof flags.runner === 'string' ? path.resolve(process.cwd(), flags.runner) : 'opencode';
  const opencode = {
    url:
      (typeof flags['opencode-url'] === 'string' ? flags['opencode-url'] : null) ??
      settings.swarm.opencode.url ??
      'http://127.0.0.1:4096',
    headers: settings.swarm.opencode.headers ?? {},
  };
  const name =
    typeof flags.name === 'string'
      ? flags.name
      : profile.hostname.replace(/[^\w.-]+/g, '-').slice(0, 64) || 'node';
  const maxAgentJobs = whole(flags['max-jobs'], 'max-jobs') ?? profile.suggestedJobs;

  const problems = [];
  const gitCheck = (await runDoctor({ repoRoot: null, settings })).find((c) => c.name === 'git');
  if (gitCheck && !gitCheck.ok) problems.push(`git: ${gitCheck.detail}`);
  if (runner === 'opencode') {
    try {
      await openCodeRunnerAt({ url: opencode.url, headers: opencode.headers }).listAgents(home);
    } catch (error) {
      problems.push(
        `OpenCode is not answering at ${opencode.url} (${/** @type {Error} */ (error).message}). ` +
          'Install OpenCode, start `opencode serve --port 4096`, or pass --opencode-url. superswarm does not install it for you.',
      );
    }
  }
  if (problems.length) throw new Error(`this machine is not ready:\n  ${problems.join('\n  ')}`);

  console.log(`broker:  ${payload.url}`);
  console.log(
    `machine: ${profile.hostname}, ${profile.platform}, ${profile.cpus} CPUs, ${profile.memoryGb} GB`,
  );
  console.log(
    `node:    ${name}, ${maxAgentJobs} agent job(s) at once, ${profile.suggestedVerify} check(s) at once`,
  );
  console.log(`agents:  ${runner === 'opencode' ? `OpenCode at ${opencode.url}` : runner}`);
  console.log(
    'Jobs from this broker run commands on this machine as you, in worktrees under ' + home + '.',
  );
  if (!flags.yes) {
    if (!process.stdin.isTTY) throw new Error('add --yes to join without being asked');
    if (!(await confirm('Join? [y/N] '))) {
      console.log('not joined');
      return 1;
    }
  }
  const { enrollment, file } = await joinBroker({
    token: flags.token,
    home,
    name,
    maxAgentJobs,
    maxVerify: profile.suggestedVerify,
    runner,
    opencode,
    replace: flags.replace === true,
  });
  console.log(`joined as ${name}; credentials saved in ${file}`);
  console.log('Working now. Stop with Ctrl-C; start again later with: superswarm node');
  return runNodeForeground(enrollment, home);
};

/** @param {string} dir */
const repoRootFrom = (dir) => {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
};

/** @param {string} repoRoot */
const settingsFor = (repoRoot) => loadSettings({ repoRoot });

/** @param {any} swarm @param {string} repoRoot */
const loadRunnerFactory = async (swarm, repoRoot) => {
  if (swarm.runner === 'opencode') return createOpenCodeRunner;
  const mod = await import(pathToFileURL(path.resolve(repoRoot, swarm.runner)).href);
  if (typeof mod.createRunner !== 'function')
    throw new Error(`${swarm.runner} does not export createRunner`);
  return mod.createRunner;
};

/** The broker, in this process, until it is told to stop or goes idle. @param {string} repoRoot */
const runBrokerForeground = async (repoRoot) => {
  const release = acquireLock(repoRoot);
  const log = (/** @type {string} */ msg) => console.log(`${new Date().toISOString()} ${msg}`);
  const settings = settingsFor(repoRoot);
  const runnerFactory = await loadRunnerFactory(settings.swarm, repoRoot);
  /** @type {() => Promise<void>} */
  let shutdown = async () => {};
  const broker = await createBroker({
    repoRoot,
    settings,
    runnerFactory,
    log,
    onIdle: () => void shutdown(),
  });
  const token = crypto.randomBytes(24).toString('hex');
  const version = packageVersion();
  const { server, port } = await startHttp({
    broker,
    token,
    onShutdown: () => void shutdown(),
    version,
  });
  writeBrokerInfo(repoRoot, { pid: process.pid, port, token, version, startedAt: Date.now() });
  log(`broker ${version} listening on 127.0.0.1:${port} for ${repoRoot}`);
  let stopping = false;
  shutdown = async () => {
    if (stopping) return;
    stopping = true;
    log('broker stopping');
    server.close();
    await broker.stop();
    fs.rmSync(brokerInfoPath(repoRoot), { force: true });
    release();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
};

/** @param {string[]} argv */
export const main = async (argv) => {
  const { positional, flags, unknown } = parseArgs(argv);
  if (unknown.length) {
    console.error(`unknown flag ${unknown.join(', ')}\nusage:\n${USAGE}`);
    return 2;
  }
  const [command, ...rest] = positional;
  const repoRoot = repoRootFrom(typeof flags.repo === 'string' ? flags.repo : process.cwd());

  if (!command || flags.help || command === 'help') {
    console.log(`usage:\n${USAGE}`);
    return command ? 0 : 2;
  }
  if (command === 'join') return joinCommand(rest[0], flags);
  if (command === 'node') {
    const home = homeDir({});
    const all = readEnrollments(home);
    const chosen =
      typeof flags.broker === 'string'
        ? all.filter((e) => e.url === flags.broker.replace(/\/+$/, ''))
        : all;
    if (!all.length)
      throw new Error(
        `this machine has not joined a broker (looked in ${home}); run superswarm join`,
      );
    if (chosen.length !== 1)
      throw new Error(`pick a broker with --broker: ${all.map((e) => e.url).join(', ')}`);
    return runNodeForeground(chosen[0], home);
  }
  if (command === 'doctor') {
    const settings = repoRoot ? settingsFor(repoRoot) : settingsFor(process.cwd());
    const checks = await runDoctor({ repoRoot, settings });
    for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}: ${c.detail}`);
    return checks.every((c) => c.ok) ? 0 : 1;
  }
  if (command === 'migrate') {
    const done = await migrate({ repoRoot, user: flags.user === true });
    for (const line of done) console.log(line);
    if (!done.length) console.log('nothing to migrate');
    return 0;
  }
  if (!repoRoot) throw new Error('not inside a git repository');
  if (needsStateMigration(repoRoot))
    throw new Error(
      'this repository keeps its swarm state in .swarm/ from before superswarm stood alone; run superswarm migrate first',
    );
  const settings = settingsFor(repoRoot);
  if (!settings.swarm.enabled && command !== 'stop') {
    throw new Error(
      'the swarm is disabled (enabled is false in superswarm.json, or SUPERSWARM_DISABLE is set)',
    );
  }

  const broker = () => ensureBroker(repoRoot, { cliPath: CLI_PATH });
  /** The repository's workflow pack, which renders its runs. */
  const workflow = () => loadWorkflow(settings.swarm, repoRoot);
  const run = rest[0] ?? 'latest';

  switch (command) {
    case 'broker':
      await runBrokerForeground(repoRoot);
      return null;
    case 'start': {
      if (!rest[0]) throw new Error('usage: superswarm start <plan.md>');
      const planPath = path.relative(repoRoot, path.resolve(process.cwd(), rest[0]));
      const budget = {
        usd: amount(flags['budget-usd'], 'budget-usd'),
        tokens: amount(flags['budget-tokens'], 'budget-tokens'),
      };
      const r = await callBroker(await broker(), 'POST', '/api/runs', { planPath, budget });
      for (const w of r.warnings) console.log(`warning: ${w}`);
      const shape = (await workflow()).render.started(r);
      console.log(`started run ${r.runId}: ${shape}. The result lands on branch ${r.branch}.`);
      console.log('Follow it with: superswarm status');
      return 0;
    }
    case 'status': {
      const info = await runningBroker(repoRoot);
      if (!info && !fs.existsSync(path.join(swarmDirFor(repoRoot), 'swarm.db'))) {
        console.log(
          flags.json
            ? JSON.stringify({ runs: [], nodes: [], activeJobs: 0 })
            : 'No swarm runs yet.',
        );
        return 0;
      }
      const status = await callBroker(info ?? (await broker()), 'GET', '/api/status');
      console.log(
        flags.json
          ? JSON.stringify(status, null, 2)
          : (await workflow()).render.status(status, { all: Boolean(flags.all) }),
      );
      return 0;
    }
    case 'wait': {
      const timeoutMs = Number(flags.timeout ?? 0) * 1000;
      const end = timeoutMs ? Date.now() + timeoutMs : Infinity;
      for (;;) {
        const status = await callBroker(await broker(), 'GET', '/api/status');
        const r =
          run === 'latest'
            ? status.runs[0]
            : status.runs.find((/** @type {any} */ x) => x.id === run);
        if (!r) throw new Error(`no run ${run}`);
        if (['DONE', 'FAILED', 'CANCELLED', 'PAUSED'].includes(r.status)) {
          console.log((await workflow()).render.status({ ...status, runs: [r] }));
          return r.status === 'DONE' ? 0 : 1;
        }
        if (Date.now() > end) {
          console.log(`still ${r.status} after ${flags.timeout}s`);
          return 1;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    case 'rulings': {
      const r = await callBroker(await broker(), 'GET', `/api/runs/${encodeURIComponent(run)}`);
      console.log(
        flags.json ? JSON.stringify(r.rulings, null, 2) : (await workflow()).render.rulings(r),
      );
      return 0;
    }
    case 'stack': {
      const r = await callBroker(
        await broker(),
        'POST',
        `/api/runs/${encodeURIComponent(run)}/stack`,
      );
      console.log(flags.json ? JSON.stringify(r, null, 2) : (await workflow()).render.stack(r));
      return 0;
    }
    case 'pause':
    case 'resume':
    case 'cancel':
    case 'sync': {
      const body =
        command === 'resume'
          ? {
              addUsd: amount(flags['budget-usd'], 'budget-usd') ?? 0,
              addTokens: amount(flags['budget-tokens'], 'budget-tokens') ?? 0,
            }
          : undefined;
      const r = await callBroker(
        await broker(),
        'POST',
        `/api/runs/${encodeURIComponent(run)}/${command}`,
        body,
      );
      console.log(
        command === 'sync'
          ? `branch ${r.branch} updated in your repository`
          : r.ok === 'raised'
            ? 'budget raised (the run was already running)'
            : r.ok
              ? `${command}d`
              : `nothing to ${command}`,
      );
      return 0;
    }
    case 'retry': {
      if (!rest[0]) throw new Error('usage: superswarm retry <task-or-epic-id>');
      const r = await callBroker(
        await broker(),
        'POST',
        `/api/retry/${encodeURIComponent(rest[0])}`,
      );
      console.log((await workflow()).render.retried(r));
      return 0;
    }
    case 'invite': {
      const r = await callBroker(await broker(), 'POST', '/api/invite', {
        host: typeof flags.host === 'string' ? flags.host : null,
        port: whole(flags.port, 'port', 0) ?? null,
        ttlMs: duration(flags.ttl ?? '24h'),
        uses: whole(flags.uses, 'uses') ?? 1,
      });
      if (flags.json) {
        console.log(JSON.stringify(r, null, 2));
        return 0;
      }
      console.log(
        `Listening for remote nodes on ${r.url} (certificate ${r.fingerprint.slice(0, 23)}…).`,
      );
      console.log(
        `This token lets ${r.uses} node(s) join until ${new Date(r.expiresAt).toISOString()}. On the remote machine run:\n`,
      );
      console.log(`  ${r.command}\n`);
      console.log(
        'Keep the broker running while nodes work: it stops after idleExitMinutes (superswarm.json) with no run.',
      );
      return 0;
    }
    case 'nodes': {
      if (rest[0] === 'revoke') {
        if (!rest[1]) throw new Error('usage: superswarm nodes revoke <name>');
        const r = await callBroker(
          await broker(),
          'POST',
          `/api/nodes/${encodeURIComponent(rest[1])}/revoke`,
        );
        console.log(
          `revoked ${r.revoked.join(', ')}${r.requeued ? `; ${r.requeued} job(s) it held went back to the queue` : ''}`,
        );
        return 0;
      }
      if (rest[0]) throw new Error('usage: superswarm nodes [revoke <name>]');
      const r = await callBroker(await broker(), 'GET', '/api/nodes');
      console.log(flags.json ? JSON.stringify(r, null, 2) : renderNodes(r));
      return 0;
    }
    case 'stop': {
      const info = await runningBroker(repoRoot);
      if (!info) {
        console.log('no broker is running for this repository');
        return 0;
      }
      await callBroker(info, 'POST', '/api/shutdown');
      console.log(`broker ${info.pid} is stopping; unfinished runs resume when it next starts`);
      return 0;
    }
    default:
      console.error(`unknown command: ${command}\nusage:\n${USAGE}`);
      return 2;
  }
};
