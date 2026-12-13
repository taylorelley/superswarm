// @ts-check
/**
 * Finding, starting and talking to the per-repository broker process.
 * `.superswarm/broker.json` (mode 0600) holds its port and bearer token while it
 * runs; `.superswarm/broker.lock` holds its pid so two can never run at once.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { swarmDirFor } from '../paths.js';

/** @typedef {{ pid: number, port: number, token: string, version: string, startedAt: number }} BrokerInfo */

export const brokerInfoPath = (/** @type {string} */ repoRoot) =>
  path.join(swarmDirFor(repoRoot), 'broker.json');
const lockPath = (/** @type {string} */ repoRoot) =>
  path.join(swarmDirFor(repoRoot), 'broker.lock');
export const brokerLogPath = (/** @type {string} */ repoRoot) =>
  path.join(swarmDirFor(repoRoot), 'broker.log');

/** @param {string} repoRoot @returns {BrokerInfo | null} */
export const readBrokerInfo = (repoRoot) => {
  try {
    return JSON.parse(fs.readFileSync(brokerInfoPath(repoRoot), 'utf8'));
  } catch {
    return null;
  }
};

/** @param {string} repoRoot @param {BrokerInfo} info */
export const writeBrokerInfo = (repoRoot, info) => {
  const file = brokerInfoPath(repoRoot);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(info), { mode: 0o600 });
  fs.renameSync(tmp, file);
};

/**
 * Whether `pid` is a running process. A killed broker whose parent never
 * reaps it stays a zombie (common in containers, where PID 1 may not reap
 * orphans), and signal 0 still reaches a zombie; on Linux /proc tells.
 * @param {number} pid
 */
export const alive = (pid) => {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return /** @type {any} */ (error).code === 'EPERM';
  }
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z';
  } catch {
    return true;
  }
};

/**
 * Take the broker lock, or throw if a live broker holds it.
 * @param {string} repoRoot @returns {() => void} release
 */
export const acquireLock = (repoRoot) => {
  const file = lockPath(repoRoot);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
      return () => {
        try {
          if (fs.readFileSync(file, 'utf8') === String(process.pid)) fs.rmSync(file);
        } catch {
          /* already gone */
        }
      };
    } catch (error) {
      if (/** @type {any} */ (error).code !== 'EEXIST') throw error;
      const pid = Number(fs.readFileSync(file, 'utf8'));
      if (pid && alive(pid)) {
        throw new Error(`a superswarm broker is already running for this repository (pid ${pid})`, {
          cause: error,
        });
      }
      fs.rmSync(file, { force: true });
    }
  }
  throw new Error('could not take the broker lock');
};

/**
 * Call the broker's API.
 * @param {BrokerInfo} info @param {string} method @param {string} route @param {unknown} [body]
 */
export const callBroker = async (info, method, route, body) => {
  const response = await fetch(`http://127.0.0.1:${info.port}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${info.token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `broker answered ${response.status}`);
  return data;
};

/** @param {BrokerInfo | null} info */
const healthy = async (info) => {
  if (!info || !alive(info.pid)) return false;
  try {
    await callBroker(info, 'GET', '/api/health');
    return true;
  } catch {
    return false;
  }
};

/** The running broker's info, or null. @param {string} repoRoot */
export const runningBroker = async (repoRoot) => {
  const info = readBrokerInfo(repoRoot);
  return (await healthy(info)) ? info : null;
};

/**
 * Return the running broker, starting one (detached) if needed.
 * @param {string} repoRoot @param {{ cliPath: string, timeoutMs?: number, env?: NodeJS.ProcessEnv }} o
 * @returns {Promise<BrokerInfo>}
 */
export const ensureBroker = async (repoRoot, { cliPath, timeoutMs = 20000, env = process.env }) => {
  const existing = await runningBroker(repoRoot);
  if (existing) return existing;
  fs.mkdirSync(swarmDirFor(repoRoot), { recursive: true });
  const log = fs.openSync(brokerLogPath(repoRoot), 'a');
  const child = spawn(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', cliPath, 'broker', '--repo', repoRoot],
    { cwd: repoRoot, detached: true, stdio: ['ignore', log, log], env },
  );
  fs.closeSync(log);
  let exited = false;
  child.once('exit', () => {
    exited = true;
  });
  child.unref();
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const info = readBrokerInfo(repoRoot);
    if (info && info.pid === child.pid && (await healthy(info))) return info;
    if (exited) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const tail = fs
    .readFileSync(brokerLogPath(repoRoot), 'utf8')
    .trim()
    .split('\n')
    .slice(-15)
    .join('\n');
  throw new Error(`the superswarm broker did not start. From ${brokerLogPath(repoRoot)}:\n${tail}`);
};
