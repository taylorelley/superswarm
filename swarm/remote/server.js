// @ts-check
/**
 * The broker's HTTPS server for remote nodes: the node protocol under
 * /node/v1/ and git smart-HTTP under /git/. It listens only after an
 * invite (`superswarm invite`), on the host and port the invite chose.
 * Every route but `hello` and `join` needs a node credential; every route
 * but `hello` needs the node to speak this broker's protocol version.
 */
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { git } from '../git.js';
import { jobRef } from '../exchange.js';
import { verifyToken } from './tokens.js';
import { PROTOCOL, PROTOCOL_HEADER, upgradeCommand } from './protocol.js';
import { parseGitPath, serveGit, ensureGitHooks, uploadRef } from './git-http.js';

const MAX_BODY = 16 * 1024 * 1024;
/** A join request is a token and a few names: it needs no more. */
const MAX_JOIN_BODY = 64 * 1024;

/**
 * Spend a remote node reports, reduced to numbers the budget can add up.
 * @param {any} usage
 */
export const cleanUsage = (usage) => {
  if (!usage || typeof usage !== 'object') return undefined;
  const n = (/** @type {unknown} */ v) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
  return {
    costUsd: n(usage.costUsd),
    inputTokens: Math.round(n(usage.inputTokens)),
    outputTokens: Math.round(n(usage.outputTokens)),
    model: typeof usage.model === 'string' ? usage.model.slice(0, 200) : 'unknown',
  };
};

/** @param {number} status @param {string} message */
const httpError = (status, message) => Object.assign(new Error(message), { status });

/**
 * @param {{
 *   scheduler: ReturnType<typeof import('../scheduler.js').createScheduler>,
 *   store: import('../store.js').Store,
 *   exchange: string,
 *   swarmDir: string,
 *   cert: string,
 *   key: string,
 *   secret: string,
 *   host: string,
 *   port: number,
 *   version: string,
 *   jobSettings: () => object,
 *   remoteRefusal?: () => string | null,
 *   onChange?: () => void,
 *   log?: (msg: string) => void,
 *   now?: () => number,
 * }} o
 * @returns {Promise<{ server: https.Server, port: number, close: () => Promise<void> }>}
 */
export const startRemoteServer = ({
  scheduler,
  store,
  exchange,
  swarmDir,
  cert,
  key,
  secret,
  host,
  port,
  version,
  jobSettings,
  remoteRefusal,
  onChange = () => {},
  log = () => {},
  now = Date.now,
}) => {
  const hooksDir = ensureGitHooks(swarmDir);

  /** @param {import('node:http').IncomingMessage} req @param {number} [limit] */
  const readJson = async (req, limit = MAX_BODY) => {
    let size = 0;
    /** @type {Buffer[]} */
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw httpError(413, 'request body too large');
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      throw httpError(400, 'the request body is not JSON');
    }
  };

  /** @param {any} node @param {string} jobId @param {number} epoch */
  const leaseHeld = (node, jobId, epoch) =>
    store.get(
      "SELECT * FROM jobs WHERE id = ? AND status = 'LEASED' AND lease_node = ? AND lease_epoch = ?",
      jobId,
      node.id,
      epoch,
    );

  /**
   * A remote result may name only its own job's ref, and the node must have
   * pushed the commit it reports to that job's upload ref. Returns the step
   * that creates the result ref, for `scheduler.complete` to run inside the
   * transaction that checks the lease: the ref then exists only for a result
   * accepted under its lease, and is never moved once made.
   * @param {any} node @param {string} jobId @param {number} epoch @param {any} result
   * @returns {Promise<((job: any) => void) | undefined>}
   */
  const resultPublisher = async (node, jobId, epoch, result) => {
    if (!result || typeof result !== 'object') throw httpError(400, 'result must be an object');
    if (result.ref === null || result.ref === undefined) return undefined;
    const job = leaseHeld(node, jobId, epoch);
    if (!job) return undefined; // complete() answers 409 for a stale lease
    const want = jobRef(job.run_id, jobId, epoch);
    if (result.ref !== want) throw httpError(400, `result ref must be ${want}`);
    const upload = uploadRef(job.run_id, jobId, epoch);
    const r = await git(exchange, ['rev-parse', '--verify', '-q', `${upload}^{commit}`], {
      allowFail: true,
    });
    if (r.code !== 0 || r.stdout.trim() !== result.headSha)
      throw httpError(400, `the commit for ${want} was not pushed`);
    return () => {
      // Synchronous, inside the scheduler's transaction. An empty old value
      // makes git create the ref or fail: it is never moved. A ref already at
      // exactly this commit is what an earlier attempt of this same result left
      // (its transaction rolled back, or the broker died before committing it),
      // so it counts as made.
      try {
        const current = execFileSync('git', ['rev-parse', '--verify', '-q', want], {
          cwd: exchange,
          stdio: ['ignore', 'pipe', 'ignore'],
        })
          .toString()
          .trim();
        if (current === result.headSha) return;
      } catch {
        // no such ref yet
      }
      try {
        execFileSync('git', ['update-ref', want, result.headSha, ''], {
          cwd: exchange,
          stdio: ['ignore', 'ignore', 'pipe'],
        });
      } catch (error) {
        throw httpError(
          409,
          `could not create ${want}: ${String(/** @type {any} */ (error).stderr ?? error).trim()}`,
        );
      }
    };
  };

  /** Drop a job's upload refs once its result is in: they are scratch. @param {string} runId @param {string} jobId */
  const dropUploads = async (runId, jobId) => {
    const refs = await git(
      exchange,
      ['for-each-ref', '--format=%(refname)', `refs/swarm/${runId}/in/${jobId}/`],
      { allowFail: true },
    );
    for (const ref of refs.stdout.split('\n').filter(Boolean))
      await git(exchange, ['update-ref', '-d', ref], { allowFail: true });
  };

  /** @type {Record<string, (node: any, body: any) => Promise<unknown> | unknown>} */
  const nodeRoutes = {
    register: (node, body) => {
      // Backstop for a broker that should already have refused to listen:
      // never record the node, and never hand it job settings.
      const why = remoteRefusal?.();
      if (why) throw httpError(403, why);
      scheduler.registerNode({
        id: node.id,
        name: node.name,
        isLocal: false,
        maxAgentJobs: Math.max(0, Math.floor(Number(body.maxAgentJobs) || 0)),
        maxVerify: Math.max(1, Math.floor(Number(body.maxVerify) || 1)),
        versions: body.versions ?? {},
      });
      log(`node ${node.name} connected (${body.versions?.superswarm ?? '?'})`);
      const { workflow: workflowId, workflowVersion } = /** @type {any} */ (jobSettings());
      const pack = body.versions?.packs?.[workflowId];
      if (pack !== undefined && pack !== workflowVersion)
        log(
          `node ${node.name} runs workflow pack ${workflowId} ${pack}, not ${workflowVersion}: it gets no jobs until it matches`,
        );
      return { nodeId: node.id, name: node.name, settings: jobSettings() };
    },
    lease: (node, body) => {
      const current = store.get('SELECT max_agent_jobs FROM nodes WHERE id = ?', node.id);
      const capacity = Math.min(Number(body.capacity) || 0, current?.max_agent_jobs ?? 0);
      return { jobs: scheduler.lease(node.id, capacity) };
    },
    heartbeat: (node, body) =>
      scheduler.heartbeat(node.id, Array.isArray(body.leases) ? body.leases : []),
    complete: async (node, body) => {
      const jobId = String(body.jobId);
      const publish = await resultPublisher(node, jobId, Number(body.epoch), body.result);
      const result = { ...body.result, usage: cleanUsage(body.result.usage) };
      scheduler.complete(node.id, jobId, Number(body.epoch), result, publish);
      onChange();
      const runId = store.get('SELECT run_id FROM jobs WHERE id = ?', jobId)?.run_id;
      if (runId) await dropUploads(runId, jobId);
      return { ok: true };
    },
    fail: (node, body) => {
      scheduler.failJob(
        node.id,
        String(body.jobId),
        Number(body.epoch),
        String(body.error ?? 'unknown error'),
        cleanUsage(body.usage),
      );
      onChange();
      return { ok: true };
    },
  };

  const server = https.createServer({ cert, key }, async (req, res) => {
    /** @param {number} code @param {unknown} data */
    const send = (code, data) => {
      if (res.headersSent) return res.end();
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    try {
      /** @type {URL} */
      let url;
      try {
        url = new URL(req.url ?? '/', 'https://localhost');
      } catch {
        return send(400, { error: 'the request target is not valid' });
      }
      if (req.method === 'GET' && url.pathname === '/node/v1/hello')
        return send(200, { protocol: PROTOCOL, version });

      if (url.pathname.startsWith('/git/')) {
        const node = scheduler.authenticateNode(req.headers.authorization);
        if (!node) {
          res.writeHead(401, { 'www-authenticate': 'Bearer realm="superswarm"' });
          return res.end('superswarm: this node is not enrolled, or it was revoked\n');
        }
        const what = parseGitPath(url.pathname, url.searchParams);
        if (!what) return send(404, { error: 'no such repository path' });
        /** @type {string | null} */
        let allowedRef = null;
        if (what.push) {
          const job = leaseHeld(node, what.jobId, what.epoch);
          if (!job) {
            log(
              `refused a push from node ${node.name} for job ${what.jobId} epoch ${what.epoch}: it no longer holds that lease`,
            );
            res.writeHead(409, { 'content-type': 'text/plain' });
            return res.end(`superswarm: the lease on ${what.jobId} epoch ${what.epoch} is gone\n`);
          }
          allowedRef = uploadRef(job.run_id, what.jobId, what.epoch);
        }
        await serveGit({
          req,
          res,
          swarmDir,
          hooksDir,
          suffix: what.suffix,
          push: what.push,
          nodeId: node.id,
          allowedRef,
        });
        return undefined;
      }

      const m = url.pathname.match(/^\/node\/v1\/(\w+)$/);
      if (!m || req.method !== 'POST')
        return send(404, { error: `no route ${req.method} ${url.pathname}` });
      if (String(req.headers[PROTOCOL_HEADER] ?? '') !== String(PROTOCOL)) {
        return send(426, {
          error: `this broker runs superswarm ${version} (protocol ${PROTOCOL}); upgrade this node: ${upgradeCommand(version)}`,
          protocol: PROTOCOL,
          version,
        });
      }
      if (m[1] === 'join') {
        const body = await readJson(req, MAX_JOIN_BODY);
        const payload = verifyToken(secret, String(body.token ?? ''), now());
        const enrolled = scheduler.enrollNode({
          inviteId: payload.id,
          name: String(body.name ?? ''),
          maxAgentJobs: Math.max(0, Math.floor(Number(body.maxAgentJobs) || 0)),
          maxVerify: Math.max(1, Math.floor(Number(body.maxVerify) || 1)),
          versions: body.versions ?? {},
          replace: body.replace === true,
        });
        log(
          `node ${body.name} joined as ${enrolled.nodeId}` +
            (enrolled.replaced.length ? ` (replacing ${enrolled.replaced.join(', ')})` : ''),
        );
        return send(200, { ...enrolled, protocol: PROTOCOL, version });
      }
      const route = nodeRoutes[m[1]];
      if (!route) return send(404, { error: `no route ${req.method} ${url.pathname}` });
      const node = scheduler.authenticateNode(req.headers.authorization);
      if (!node) return send(401, { error: 'this node is not enrolled, or it was revoked' });
      const body = await readJson(req);
      // The node may have been revoked while its body was in flight.
      const current = scheduler.authenticateNode(req.headers.authorization);
      if (!current) return send(401, { error: 'this node is not enrolled, or it was revoked' });
      return send(200, await route(current, body));
    } catch (error) {
      const e = /** @type {any} */ (error);
      return send(e.status ?? 500, { error: e.message });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      const address = /** @type {import('node:net').AddressInfo} */ (server.address());
      resolve({
        server,
        port: address.port,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
};
