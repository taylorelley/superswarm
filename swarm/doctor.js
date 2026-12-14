// @ts-check
/** `superswarm doctor`: check what a swarm run needs, one line per check. */
import { execFileSync } from 'node:child_process';
import { createOpenCodeRunner } from './node/runner-opencode.js';
import fs from 'node:fs';
import path from 'node:path';
import { runningBroker } from './broker/process.js';
import { hasOpenssl } from './remote/tls.js';
import { readEnrollments, certFileFor } from './remote/node.js';
import { createRemoteClient } from './remote/client.js';
import { PROTOCOL, upgradeCommand } from './remote/protocol.js';
import { homeDir, swarmDirFor, needsStateMigration, LEGACY_STATE_DIR } from './paths.js';
import { loadWorkflow, packSource } from './workflows.js';

/** @param {string} v @returns {number[]} */
const parts = (v) => v.replace(/^v/, '').split('.').map(Number);
/** @param {number[]} a @param {number[]} b */
const atLeast = (a, b) => {
  for (let i = 0; i < b.length; i += 1) {
    if ((a[i] ?? 0) !== b[i]) return (a[i] ?? 0) > b[i];
  }
  return true;
};

/**
 * One line per broker this machine joined as a remote node: reachable,
 * same certificate, same protocol (or the command that upgrades).
 * @param {string} home
 */
export const enrollmentChecks = async (home) => {
  const checks = [];
  for (const e of readEnrollments(home)) {
    const name = `node ${e.name}`;
    try {
      const cert = fs.readFileSync(certFileFor(home, e), 'utf8');
      const hello = await createRemoteClient({
        url: e.url,
        cert,
        fingerprint: e.fingerprint,
      }).hello();
      checks.push(
        hello.protocol === PROTOCOL
          ? { name, ok: true, detail: `${e.url}: broker superswarm ${hello.version}` }
          : {
              name,
              ok: false,
              detail: `${e.url} runs superswarm ${hello.version} (protocol ${hello.protocol}); upgrade this node: ${upgradeCommand(hello.version)}`,
            },
      );
    } catch (error) {
      checks.push({ name, ok: false, detail: `${e.url}: ${/** @type {Error} */ (error).message}` });
    }
  }
  return checks;
};

/**
 * @param {{ repoRoot: string | null, settings: any, workflow?: import('./pack-api.js').WorkflowPack | null }} o
 * @returns {Promise<{ name: string, ok: boolean, detail: string }[]>}
 */
export const runDoctor = async ({ repoRoot, settings, workflow = null }) => {
  const checks = [];
  /** @param {string} name @param {boolean} ok @param {string} detail */
  const add = (name, ok, detail) => checks.push({ name, ok, detail });

  add(
    'node',
    atLeast(parts(process.version), [22, 13]),
    `${process.version} (needs 22.13 or later)`,
  );
  try {
    const v = execFileSync('git', ['--version'], { encoding: 'utf8' }).trim();
    add('git', atLeast(parts(v.split(' ')[2] ?? '0'), [2, 38]), `${v} (needs 2.38 or later)`);
  } catch {
    add('git', false, 'git is not on PATH');
  }
  add('repository', Boolean(repoRoot), repoRoot ?? 'not inside a git repository');
  if (repoRoot && needsStateMigration(repoRoot))
    add('state', false, `swarm state is still in ${LEGACY_STATE_DIR}/: run superswarm migrate`);
  const swarm = settings.swarm;
  add(
    'enabled',
    swarm.enabled,
    swarm.enabled ? 'on' : 'off (superswarm.json, or SUPERSWARM_DISABLE)',
  );
  if (settings.legacy?.length)
    add(
      'config',
      true,
      `read from superagent.json (${settings.legacy.join(', ')}); run superswarm migrate to move it to superswarm.json`,
    );
  add(
    'verify',
    true,
    swarm.verify ? `"${swarm.verify}"` : 'not set: only per-task **Verify:** lines run',
  );

  /** @type {import('./workflows.js').WorkflowPack | null} */
  let pack = workflow;
  if (!pack) {
    try {
      pack = await loadWorkflow(swarm, repoRoot ?? undefined);
    } catch (error) {
      add('workflow', false, /** @type {Error} */ (error).message);
    }
  }
  if (pack) {
    const from = packSource(pack);
    add('workflow', true, `${pack.id} ${pack.version}${from ? ` from ${from}` : ''}`);
  }

  if (swarm.runner !== 'opencode') {
    add('runner', true, `test runner module ${swarm.runner}`);
  } else if (!swarm.opencode.url) {
    add(
      'opencode',
      false,
      'opencode.url is not set: run `opencode serve` and set it in superswarm.json (docs/swarm.md)',
    );
  } else {
    try {
      const runner = createOpenCodeRunner({
        url: swarm.opencode.url,
        headers: swarm.opencode.headers,
      });
      const directory = repoRoot ?? process.cwd();
      const prefix = settings.agents?.prefix ?? '';
      const wanted = pack?.agents ?? [];
      /** @param {string[]} listed */
      const stillMissing = (listed) =>
        wanted.map((a) => `${prefix}${a}`).filter((a) => !listed.includes(a));
      let missing = stillMissing(await runner.listAgents(directory));
      // A fresh directory lazily initializes its agents server-side, so a
      // first listing can transiently miss agents that are really there.
      // Re-check a bounded number of times (3 listings total) before
      // reporting missing; bounded so doctor stays fast when an agent
      // truly is absent.
      for (let attempt = 1; missing.length > 0 && attempt < 3; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        missing = stillMissing(await runner.listAgents(directory));
      }
      add(
        'opencode',
        missing.length === 0,
        missing.length
          ? `reachable, but missing agents: ${missing.join(', ')}`
          : `${swarm.opencode.url}: roster present`,
      );
    } catch (error) {
      add('opencode', false, `${swarm.opencode.url}: ${/** @type {Error} */ (error).message}`);
    }
  }
  if (repoRoot) {
    const remote = fs.existsSync(path.join(swarmDirFor(repoRoot), 'remote.json'));
    const openssl = hasOpenssl();
    add(
      'openssl',
      openssl || !remote,
      openssl
        ? 'present (makes the certificate remote nodes pin)'
        : 'not on PATH: `superswarm invite` needs it to make the broker certificate',
    );
  }
  checks.push(...(await enrollmentChecks(homeDir(swarm))));
  if (repoRoot) {
    const info = await runningBroker(repoRoot);
    add(
      'broker',
      true,
      info ? `running (pid ${info.pid}, port ${info.port})` : 'not running; starts on demand',
    );
  }
  return checks;
};
