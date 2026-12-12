// @ts-check
/**
 * Git smart-HTTP for remote nodes, over the broker's own HTTPS server:
 * `git http-backend` run as a CGI program against the exchange repo only.
 *
 *   /git/exchange.git/…                         fetch (upload-pack) only
 *   /git/push/<job>/<epoch>/exchange.git/…      push (receive-pack) only
 *
 * The caller has authenticated the node and, for a push, checked that the
 * node holds that job's lease at that epoch. The backend then runs with
 * `SWARM_ALLOWED_REF` set to the job's upload ref, and a pre-receive hook
 * refuses every other ref update, deletes included.
 *
 * A node never writes a job's result ref. Its push lands in the job's
 * upload ref (`uploadRef`), scratch space nothing else reads; the broker
 * creates the result ref itself when it accepts the result, in the same
 * transaction that checks the lease. A push that arrives after its lease
 * was lost can only change its own upload ref.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const PRE_RECEIVE = `#!/bin/sh
# superswarm: a remote node may update only the upload ref of a job it holds.
status=0
while read -r old new ref; do
  case "$new" in
    *[!0]*) ;;
    *) echo "superswarm: refusing to delete $ref"; status=1; continue ;;
  esac
  if [ -z "$SWARM_ALLOWED_REF" ] || [ "$ref" != "$SWARM_ALLOWED_REF" ]; then
    echo "superswarm: refusing to update $ref (this push may update only $SWARM_ALLOWED_REF)"
    status=1
  fi
done
exit $status
`;

/**
 * Where a remote node pushes a job's commits: scratch, read only by the
 * broker when that job's result is accepted.
 * @param {string} runId @param {string} jobId @param {number} epoch
 */
export const uploadRef = (runId, jobId, epoch) => `refs/swarm/${runId}/in/${jobId}/${epoch}`;

/** Write the hook the backend uses. @param {string} swarmDir */
export const ensureGitHooks = (swarmDir) => {
  const dir = path.join(swarmDir, 'hooks');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'pre-receive');
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== PRE_RECEIVE)
    fs.writeFileSync(file, PRE_RECEIVE);
  fs.chmodSync(file, 0o755);
  return dir;
};

const FETCH = /^\/git\/exchange\.git(\/info\/refs|\/git-upload-pack)$/;
const PUSH =
  /^\/git\/push\/(job_[0-9a-f]+)\/(\d+)\/exchange\.git(\/info\/refs|\/git-receive-pack)$/;

/**
 * What a /git/ path asks for, or null when it is not one this server offers.
 * @param {string} pathname @param {URLSearchParams} query
 * @returns {{ push: false, suffix: string } | { push: true, jobId: string, epoch: number, suffix: string } | null}
 */
export const parseGitPath = (pathname, query) => {
  const service = query.get('service');
  let m = pathname.match(FETCH);
  if (m) {
    if (m[1] === '/info/refs' && service !== 'git-upload-pack') return null;
    return { push: false, suffix: m[1] };
  }
  m = pathname.match(PUSH);
  if (m) {
    if (m[3] === '/info/refs' && service !== 'git-receive-pack') return null;
    return { push: true, jobId: m[1], epoch: Number(m[2]), suffix: m[3] };
  }
  return null;
};

/**
 * Hand one request to `git http-backend`.
 * @param {{ req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, swarmDir: string, hooksDir: string, suffix: string, push: boolean, nodeId: string, allowedRef?: string | null }} o
 */
export const serveGit = ({
  req,
  res,
  swarmDir,
  hooksDir,
  suffix,
  push,
  nodeId,
  allowedRef = null,
}) =>
  new Promise((resolve) => {
    const url = new URL(req.url ?? '/', 'https://localhost');
    /** @type {[string, string][]} */
    const config = [
      ['http.uploadpack', push ? 'false' : 'true'],
      ['http.receivepack', push ? 'true' : 'false'],
      ['core.hooksPath', hooksDir],
      ['receive.fsckObjects', 'true'],
      ['receive.denyDeletes', 'true'],
    ];
    /** @type {NodeJS.ProcessEnv} */
    const env = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      GIT_PROJECT_ROOT: swarmDir,
      GIT_HTTP_EXPORT_ALL: '1',
      PATH_INFO: `/exchange.git${suffix}`,
      QUERY_STRING: url.search.slice(1),
      REQUEST_METHOD: req.method ?? 'GET',
      CONTENT_TYPE: req.headers['content-type'] ?? '',
      REMOTE_USER: nodeId,
      REMOTE_ADDR: req.socket.remoteAddress ?? '',
      GIT_CONFIG_COUNT: String(config.length),
      ...Object.fromEntries(
        config.flatMap(([k, v], i) => [
          [`GIT_CONFIG_KEY_${i}`, k],
          [`GIT_CONFIG_VALUE_${i}`, v],
        ]),
      ),
    };
    if (req.headers['content-length']) env.CONTENT_LENGTH = String(req.headers['content-length']);
    if (req.headers['content-encoding'])
      env.HTTP_CONTENT_ENCODING = String(req.headers['content-encoding']);
    if (req.headers['git-protocol']) env.GIT_PROTOCOL = String(req.headers['git-protocol']);
    if (allowedRef) env.SWARM_ALLOWED_REF = allowedRef;

    const child = spawn('git', ['http-backend'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    req.pipe(child.stdin);
    child.stdin.on('error', () => {});
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    /** @type {Buffer} */
    let head = Buffer.alloc(0);
    let headersSent = false;
    // A slow client must slow git down, not make the broker buffer whole packs.
    /** @param {Buffer} chunk */
    const forward = (chunk) => {
      if (res.write(chunk)) return;
      child.stdout.pause();
      res.once('drain', () => child.stdout.resume());
    };
    child.stdout.on('data', (/** @type {Buffer} */ chunk) => {
      if (headersSent) {
        forward(chunk);
        return;
      }
      head = Buffer.concat([head, chunk]);
      let end = head.indexOf('\r\n\r\n');
      let sep = 4;
      if (end < 0) {
        end = head.indexOf('\n\n');
        sep = 2;
      }
      if (end < 0) return;
      let status = 200;
      /** @type {Record<string, string>} */
      const headers = {};
      for (const line of head.subarray(0, end).toString('utf8').split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i < 0) continue;
        const name = line.slice(0, i).trim();
        const value = line.slice(i + 1).trim();
        if (name.toLowerCase() === 'status') status = Number(value.split(' ')[0]) || 200;
        else headers[name] = value;
      }
      res.writeHead(status, headers);
      headersSent = true;
      const rest = head.subarray(end + sep);
      if (rest.length) forward(rest);
    });
    let settled = false;
    /** @param {number | null} code @param {string} [why] */
    const finish = (code, why) => {
      if (settled) return;
      settled = true;
      if (!headersSent) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end(why ?? `git http-backend failed (${code}): ${stderr.slice(-500)}`);
      } else res.end();
      resolve(code);
    };
    child.on('error', (error) => finish(null, `could not run git http-backend: ${error.message}`));
    child.on('close', (code) => finish(code));
    // A client that drops mid-request must not leave the backend waiting on stdin.
    res.on('close', () => {
      if (!res.writableFinished && child.exitCode === null) child.kill();
      // A paused pipe never drains: close it so what git spawned sees EPIPE and exits.
      if (!res.writableFinished) child.stdout.destroy();
    });
  });
