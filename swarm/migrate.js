// @ts-check
/**
 * `superswarm migrate`: move a repository set up while superswarm was a
 * superagent fork to standalone superswarm. It moves `.swarm/` to
 * `.superswarm/` and copies the `swarm` section of superagent.json (and its
 * `agents.prefix`) to superswarm.json, at the project level and, with
 * `user`, at the user level. superagent.json itself is never changed. The
 * database moves to the current schema the next time the broker opens it.
 * Safe to run twice: each step is skipped once done.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { alive } from './broker/process.js';
import { STATE_DIR, LEGACY_STATE_DIR } from './paths.js';
import { CONFIG_FILE, readJsonc, userConfigDir, legacyPresetOff } from './config.js';

/** A legacy broker still running in `dir`, by its lock file's pid, or null. @param {string} dir */
const legacyBrokerPid = (dir) => {
  for (const name of ['broker.lock', 'broker.json']) {
    try {
      const text = fs.readFileSync(path.join(dir, name), 'utf8').trim();
      const pid = name === 'broker.json' ? JSON.parse(text).pid : Number(text);
      if (Number.isInteger(pid) && pid > 0 && alive(pid)) return pid;
    } catch {
      // absent or unreadable: no broker there
    }
  }
  return null;
};

/**
 * Write superswarm.json in `dir` from the swarm section of `legacyFile`,
 * unless `dir` already has one or the old file has nothing to copy.
 * A superagent preset that turned the swarm off (`presetOff`) is carried
 * over as `enabled: false` unless the section sets `enabled` itself.
 * @param {string} dir @param {string} legacyFile @param {string[]} done @param {(m: string) => void} warn
 * @param {string | null} [presetOff]
 */
const copyConfig = (dir, legacyFile, done, warn, presetOff = null) => {
  if (
    fs.existsSync(path.join(dir, CONFIG_FILE)) ||
    fs.existsSync(path.join(dir, `${CONFIG_FILE}c`))
  )
    return;
  const old = readJsonc(legacyFile, warn);
  if (!old && !presetOff) return;
  const swarm = old?.value.swarm;
  const values = swarm && typeof swarm === 'object' && !Array.isArray(swarm) ? { ...swarm } : {};
  if (typeof old?.value.agents?.prefix === 'string' && old.value.agents.prefix)
    values.agentPrefix = old.value.agents.prefix;
  if (presetOff && !('enabled' in values)) values.enabled = false;
  if (!Object.keys(values).length) return;
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, CONFIG_FILE);
  fs.writeFileSync(target, `${JSON.stringify(values, null, 2)}\n`);
  const from = old ? old.path : `superagent's preset "${presetOff}"`;
  done.push(
    `copied the swarm settings in ${from} to ${target} (${old ? `${old.path} is unchanged; its swarm section is no longer read` : 'the swarm stays off'})`,
  );
};

/**
 * @param {{ repoRoot: string | null, user?: boolean, env?: Record<string, string | undefined>, warn?: (m: string) => void }} o
 * @returns {Promise<string[]>} what was done, one line each
 */
export const migrate = async ({
  repoRoot,
  user = false,
  env = process.env,
  warn = (m) => console.error(`superswarm: ${m}`),
}) => {
  /** @type {string[]} */
  const done = [];
  if (repoRoot) {
    const from = path.join(repoRoot, LEGACY_STATE_DIR);
    const to = path.join(repoRoot, STATE_DIR);
    if (fs.existsSync(from)) {
      const pid = legacyBrokerPid(from);
      if (pid)
        throw new Error(
          `a broker from before the move is still running (pid ${pid}); stop it with the superswarm version that started it, then run migrate again`,
        );
      if (fs.existsSync(to)) {
        warn(
          `both ${LEGACY_STATE_DIR}/ and ${STATE_DIR}/ exist; leaving ${LEGACY_STATE_DIR}/ alone`,
        );
      } else {
        fs.renameSync(from, to);
        // Merge-queue worktrees were registered at their old paths: forget
        // them; the broker makes new ones when it needs them.
        const exchange = path.join(to, 'exchange.git');
        fs.rmSync(path.join(to, 'integration'), { recursive: true, force: true });
        if (fs.existsSync(exchange))
          await git(exchange, ['worktree', 'prune'], { allowFail: true });
        done.push(`moved ${from} to ${to}`);
      }
    }
    copyConfig(
      repoRoot,
      path.join(repoRoot, '.opencode', 'superagent.json'),
      done,
      warn,
      legacyPresetOff({ repoRoot, env, warn }),
    );
  }
  if (user) {
    const legacyDir = env.OPENCODE_CONFIG_DIR || path.join(os.homedir(), '.config', 'opencode');
    copyConfig(
      userConfigDir(env),
      path.join(legacyDir, 'superagent.json'),
      done,
      warn,
      legacyPresetOff({ env, warn }),
    );
  }
  return done;
};
