// @ts-check
/**
 * The broker's loopback HTTP API. Every request needs the bearer token
 * from `.superswarm/broker.json`; the server binds 127.0.0.1 only.
 */
import http from 'node:http';
import crypto from 'node:crypto';

/** @param {string} a @param {string} b */
const sameToken = (a, b) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/**
 * @param {{ broker: Awaited<ReturnType<typeof import('./broker.js').createBroker>>, token: string, onShutdown: () => void, version: string }} o
 * @returns {Promise<{ server: http.Server, port: number }>}
 */
export const startHttp = ({ broker, token, onShutdown, version }) => {
  /** @type {[string, RegExp, (m: RegExpMatchArray, body: any) => Promise<unknown> | unknown][]} */
  const routes = [
    ['GET', /^\/api\/health$/, () => ({ ok: true, version, pid: process.pid })],
    ['GET', /^\/api\/status$/, () => broker.status()],
    ['GET', /^\/api\/runs\/([\w.-]+)$/, (m) => broker.run(m[1])],
    [
      'POST',
      /^\/api\/runs$/,
      (_m, body) =>
        broker.startRun({ planPath: String(body.planPath ?? ''), budget: body.budget ?? {} }),
    ],
    ['POST', /^\/api\/runs\/([\w.-]+)\/pause$/, (m) => ({ ok: broker.pause(m[1]) })],
    [
      'POST',
      /^\/api\/runs\/([\w.-]+)\/resume$/,
      async (m, body) => ({
        ok: await broker.resume(m[1], {
          addUsd: body.addUsd,
          addTokens: body.addTokens,
        }),
      }),
    ],
    ['POST', /^\/api\/runs\/([\w.-]+)\/stack$/, (m) => broker.stack(m[1])],
    ['POST', /^\/api\/runs\/([\w.-]+)\/cancel$/, async (m) => ({ ok: await broker.cancel(m[1]) })],
    ['POST', /^\/api\/runs\/([\w.-]+)\/sync$/, (m) => broker.sync(m[1])],
    ['POST', /^\/api\/retry\/([\w-]+)$/, (m) => broker.retry(m[1])],
    [
      'POST',
      /^\/api\/invite$/,
      (_m, body) =>
        broker.invite({
          host: body.host ?? null,
          port: body.port ?? null,
          ttlMs: body.ttlMs,
          uses: body.uses,
        }),
    ],
    ['GET', /^\/api\/nodes$/, () => ({ nodes: broker.nodes(), remote: broker.remote() })],
    ['POST', /^\/api\/nodes\/([\w.-]+)\/revoke$/, (m) => broker.revoke(m[1])],
    [
      'POST',
      /^\/api\/shutdown$/,
      () => {
        setImmediate(onShutdown);
        return { ok: true };
      },
    ],
  ];

  const server = http.createServer(async (req, res) => {
    /** @param {number} code @param {unknown} data */
    const send = (code, data) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (!sameToken(req.headers.authorization ?? '', `Bearer ${token}`))
      return send(401, { error: 'bad token' });
    const url = new URL(req.url ?? '/', 'http://localhost');
    for (const [method, pattern, handler] of routes) {
      const m = url.pathname.match(pattern);
      if (!m || req.method !== method) continue;
      try {
        let text = '';
        for await (const chunk of req) text += chunk;
        return send(200, await handler(m, text ? JSON.parse(text) : {}));
      } catch (error) {
        const e = /** @type {any} */ (error);
        return send(e.status ?? 400, { error: e.message });
      }
    }
    return send(404, { error: `no route ${req.method} ${url.pathname}` });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = /** @type {import('node:net').AddressInfo} */ (server.address());
      resolve({ server, port: address.port });
    });
  });
};
