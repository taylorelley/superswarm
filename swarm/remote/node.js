// @ts-check
/**
 * The remote node: joining a broker with a join token, the saved
 * enrollment, and the loop that leases and runs jobs over HTTPS.
 * An enrollment lives in `<home>/enrollments/<key>.json` (mode 0600)
 * with the broker's pinned certificate beside it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRemoteClient, fetchPeerCert, BrokerError } from './client.js';
import { readToken } from './tokens.js';
import { createNodeDaemon } from '../node/daemon.js';
import { createWorkspace, repoKeyFor } from '../node/workspace.js';
import { loadWorkflow } from '../workflows.js';
import { createSemaphore } from '../semaphore.js';
import { uploadRef } from './git-http.js';
import { packageVersion } from '../paths.js';

/**
 * @typedef {{
 *   url: string, fingerprint: string, nodeId: string, credential: string, name: string,
 *   maxAgentJobs: number, maxVerify: number,
 *   runner: string, opencode: { url: string | null, headers: Record<string, string> },
 *   joinedAt: number,
 * }} Enrollment
 */

/** What this machine offers, and the agent-job slots to suggest. */
export const profileMachine = () => {
  const cpus = os.availableParallelism();
  return {
    hostname: os.hostname(),
    platform: `${os.platform()} ${os.arch()}`,
    cpus,
    memoryGb: Math.round(os.totalmem() / 2 ** 30),
    suggestedJobs: Math.max(1, Math.min(4, Math.floor(cpus / 2))),
    suggestedVerify: Math.max(1, Math.floor(cpus / 2)),
  };
};

const enrollmentsDir = (/** @type {string} */ home) => path.join(home, 'enrollments');
const keyFor = (/** @type {string} */ url, /** @type {string} */ fingerprint) =>
  crypto.createHash('sha256').update(`${url} ${fingerprint}`).digest('hex').slice(0, 12);
/** @param {string} home @param {Enrollment} e */
export const certFileFor = (home, e) =>
  path.join(enrollmentsDir(home), `${keyFor(e.url, e.fingerprint)}.cert.pem`);

/** Every enrollment saved under `home`. @param {string} home @returns {Enrollment[]} */
export const readEnrollments = (home) => {
  const dir = enrollmentsDir(home);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
};

/** @param {string} home @param {Enrollment} e */
const forgetEnrollment = (home, e) => {
  const key = keyFor(e.url, e.fingerprint);
  fs.rmSync(path.join(enrollmentsDir(home), `${key}.json`), { force: true });
  fs.rmSync(path.join(enrollmentsDir(home), `${key}.cert.pem`), { force: true });
};

/** @param {string} home @param {Enrollment} e @param {string} cert */
const saveEnrollment = (home, e, cert) => {
  const dir = enrollmentsDir(home);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Joining a broker again replaces the earlier enrollment for its URL.
  for (const old of readEnrollments(home).filter((x) => x.url === e.url))
    forgetEnrollment(home, old);
  const file = path.join(dir, `${keyFor(e.url, e.fingerprint)}.json`);
  fs.writeFileSync(certFileFor(home, e), cert, { mode: 0o600 });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(e, null, 2), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
  return file;
};

/** The pinned certificate of an enrollment. @param {string} home @param {Enrollment} e */
const certOf = (home, e) => fs.readFileSync(certFileFor(home, e), 'utf8');

/**
 * Join the broker a token names: check the certificate it presents against
 * the token's fingerprint, trade the token for a node credential, save it.
 * With `replace`, the broker revokes a node already joined under this name
 * (after its certificate changed, say) and this machine forgets that
 * node's saved enrollment.
 * @param {{ token: string, home: string, name: string, maxAgentJobs: number, maxVerify: number, runner?: string, opencode?: { url: string | null, headers?: Record<string, string> }, replace?: boolean }} o
 * @returns {Promise<{ enrollment: Enrollment, file: string }>}
 */
export const joinBroker = async ({
  token,
  home,
  name,
  maxAgentJobs,
  maxVerify,
  runner = 'opencode',
  opencode = { url: null },
  replace = false,
}) => {
  const payload = readToken(token);
  const url = payload.url.replace(/\/+$/, '');
  const peer = await fetchPeerCert(url);
  if (peer.fingerprint !== payload.fp) {
    throw new Error(
      `the broker at ${url} presented certificate ${peer.fingerprint}, but the token is for ${payload.fp}. ` +
        'Something between you and the broker may be intercepting the connection; not joining.',
    );
  }
  const client = createRemoteClient({ url, cert: peer.cert, fingerprint: payload.fp });
  const r = await client.join({
    token,
    name,
    maxAgentJobs,
    maxVerify,
    versions: { superswarm: packageVersion(), node: process.version },
    replace,
  });
  /** @type {Enrollment} */
  const enrollment = {
    url,
    fingerprint: payload.fp,
    nodeId: r.nodeId,
    credential: r.credential,
    name,
    maxAgentJobs,
    maxVerify,
    runner,
    opencode: { url: opencode.url ?? null, headers: opencode.headers ?? {} },
    joinedAt: Date.now(),
  };
  const replaced = new Set(r.replaced ?? []);
  const dir = enrollmentsDir(home);
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!f.endsWith('.json')) continue;
    const old = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (!replaced.has(old.nodeId)) continue;
    fs.rmSync(path.join(dir, f), { force: true });
    fs.rmSync(certFileFor(home, old), { force: true });
  }
  return { enrollment, file: saveEnrollment(home, enrollment, peer.cert) };
};

/** The job's id and epoch from its result ref. @param {string} ref */
const jobOfRef = (ref) => {
  const m = ref.match(/^refs\/swarm\/([^/]+)\/j\/([^/]+)\/(\d+)$/);
  if (!m) throw new Error(`not a job ref: ${ref}`);
  return { runId: m[1], jobId: m[2], epoch: m[3] };
};

/**
 * Run this node for one enrollment until `stop()` or `signal` (`done` then
 * settles with 'stopped'), or until the broker says the node was revoked,
 * must be upgraded, or is refused for the broker's workflow pack (`done`
 * settles with the reason). While the broker cannot be reached, it waits
 * and retries every `retryMs`.
 * @param {{ enrollment: Enrollment, home: string, runnerFactory: (swarm: any) => { run: (req: any) => Promise<any> }, log?: (msg: string) => void, retryMs?: number, signal?: AbortSignal }} o
 */
export const runRemoteNode = async ({
  enrollment: e,
  home,
  runnerFactory,
  workflow: given,
  log = () => {},
  retryMs = 5000,
  signal,
}) => {
  const client = createRemoteClient({
    url: e.url,
    cert: certOf(home, e),
    fingerprint: e.fingerprint,
    nodeId: e.nodeId,
    credential: e.credential,
  });
  const info = {
    maxAgentJobs: e.maxAgentJobs,
    maxVerify: e.maxVerify,
    versions: { superswarm: packageVersion(), node: process.version },
  };

  /** @type {(reason: string) => void} */
  let finish = () => {};
  /** @type {Promise<string>} */
  const done = new Promise((resolve) => {
    finish = resolve;
  });
  let stopped = false;
  /** @type {ReturnType<typeof createNodeDaemon> | null} */
  let daemon = null;
  const stop = async (/** @type {string} */ reason = 'stopped') => {
    if (stopped) return;
    stopped = true;
    await daemon?.stop();
    finish(reason);
  };
  if (signal?.aborted) void stop('stopped');
  signal?.addEventListener('abort', () => void stop('stopped'), { once: true });
  /** A refusal that retrying will not fix ends the node. @param {unknown} error */
  const fatal = (error) => {
    if (error instanceof BrokerError && error.status === 401) {
      void stop(`the broker no longer accepts this node (revoked?): ${error.message}`);
      return true;
    }
    if (error instanceof BrokerError && error.status === 426) {
      void stop(error.message);
      return true;
    }
    if (error instanceof BrokerError && error.status === 403) {
      // The broker refuses remote nodes for its workflow pack; retrying
      // will not change that.
      void stop(error.message);
      return true;
    }
    if (/** @type {any} */ (error)?.certificate) {
      void stop(/** @type {Error} */ (error).message);
      return true;
    }
    return false;
  };
  /** @template {any[]} A @template R @param {(...a: A) => Promise<R>} fn */
  const guarded =
    (fn) =>
    /** @param {A} a */
    async (...a) => {
      try {
        return await fn(...a);
      } catch (error) {
        fatal(error);
        throw error;
      }
    };

  // Register before building anything: the broker sends the job settings.
  for (let reported = false; ;) {
    if (stopped) return { stop, done, nodeId: e.nodeId };
    try {
      await client.register(info);
      break;
    } catch (error) {
      if (fatal(error)) return { stop, done, nodeId: e.nodeId };
      if (!reported)
        log(`waiting for the broker at ${e.url}: ${/** @type {Error} */ (error).message}`);
      reported = true;
      await new Promise((r) => setTimeout(r, retryMs));
    }
  }
  const settings = () => client.settings() ?? {};
  const auth = `Authorization: Bearer ${e.nodeId}.${e.credential}`;
  const workspace = createWorkspace({
    home,
    originUrl: `${e.url}/git/exchange.git`,
    repoKey: repoKeyFor(`${e.url} ${e.fingerprint}`),
    gitConfig: [
      [`http.${e.url}/.extraHeader`, auth],
      [`http.${e.url}/.sslCAInfo`, certFileFor(home, e)],
    ],
    gitEnv: { GIT_SSL_CAINFO: certFileFor(home, e) },
    pushUrl: (ref) => {
      const { jobId, epoch } = jobOfRef(ref);
      return `${e.url}/git/push/${jobId}/${epoch}/exchange.git`;
    },
    // The broker creates the result ref itself when it accepts the result.
    pushRef: (ref) => {
      const { runId, jobId, epoch } = jobOfRef(ref);
      return uploadRef(runId, jobId, Number(epoch));
    },
    // Finished work survives a broker restart: keep pushing while it is down.
    pushRetryMs: 10 * 60_000,
  });
  // The broker names its workflow; this node runs that pack's jobs, and
  // tells the broker which version, which leases only to a matching node.
  const workflow = given ?? (await loadWorkflow({ workflow: settings().workflow }));
  info.versions = { ...info.versions, packs: { [workflow.id]: workflow.version } };
  await client.register(info).catch((error) => {
    if (fatal(error)) throw error;
  });
  const runner = runnerFactory({ runner: e.runner, opencode: e.opencode });
  const ctx = {
    runner,
    workspace,
    get settings() {
      return settings();
    },
    verifySem: createSemaphore(e.maxVerify),
    agentName: (/** @type {string} */ key) => `${settings().agentsPrefix ?? ''}${key}`,
    setupCacheRoot: path.join(home, 'setup-cache'),
  };
  daemon = createNodeDaemon({
    client: {
      register: async () => e.nodeId,
      lease: guarded(client.lease),
      heartbeat: guarded(client.heartbeat),
      complete: guarded(client.complete),
      fail: guarded(client.fail),
    },
    info,
    maxAgentJobs: e.maxAgentJobs,
    heartbeatMs: settings().heartbeatMs ?? 30000,
    pollMs: settings().pollMs ?? 2000,
    execute: (job, signal) => workflow.runJob(job, /** @type {any} */ (ctx), signal),
    log,
  });
  if (!stopped) await daemon.start();
  log(`node ${e.name} is working for ${e.url} (${e.maxAgentJobs} agent slot(s))`);
  return { stop, done, nodeId: e.nodeId };
};
