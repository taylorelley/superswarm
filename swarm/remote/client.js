// @ts-check
/**
 * A remote node's connection to its broker: the node protocol over HTTPS,
 * with the broker's certificate pinned by fingerprint. Same shape as the
 * local client (swarm/client-local.js), so the node daemon cannot tell
 * them apart.
 */
import https from 'node:https';
import tls from 'node:tls';
import crypto from 'node:crypto';
import net from 'node:net';
import { PROTOCOL, PROTOCOL_HEADER } from './protocol.js';

/** @param {Buffer} der */
const pemOf = (der) =>
  `-----BEGIN CERTIFICATE-----\n${der
    .toString('base64')
    .match(/.{1,64}/g)
    ?.join('\n')}\n-----END CERTIFICATE-----\n`;

/**
 * The certificate a broker presents, unverified: a joining node compares
 * its fingerprint with the one in the join token before trusting it.
 * @param {string} url @param {number} [timeoutMs]
 * @returns {Promise<{ cert: string, fingerprint: string }>}
 */
export const fetchPeerCert = (url, timeoutMs = 10000) =>
  new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:') {
      reject(new Error(`the broker URL must be https:// (got ${url})`));
      return;
    }
    const socket = tls.connect({ ...endpoint(u), rejectUnauthorized: false });
    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      reject(new Error(`no answer from ${url} within ${timeoutMs / 1000}s`));
    });
    socket.once('secureConnect', () => {
      const peer = socket.getPeerCertificate();
      socket.end();
      if (!peer?.raw) reject(new Error(`${url} presented no certificate`));
      else
        resolve({
          cert: pemOf(peer.raw),
          fingerprint: new crypto.X509Certificate(peer.raw).fingerprint256,
        });
    });
    socket.once('error', (error) => reject(new Error(`cannot reach ${url}: ${error.message}`)));
  });

/**
 * Where to connect for a broker URL: its host without IPv6 brackets
 * (`URL.hostname` keeps them), and the TLS server name (none for an IP).
 * @param {URL} u
 */
export const endpoint = (u) => {
  const host = u.hostname.replace(/^\[(.*)\]$/, '$1');
  return { host, port: Number(u.port || 443), servername: net.isIP(host) ? undefined : host };
};

/** An error from the broker, with its HTTP status. A 5xx is worth retrying. */
export class BrokerError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.name = 'BrokerError';
    this.status = status;
    this.retryable = status >= 500;
  }
}

/** The broker could not be reached: worth retrying. @param {string} message */
const unreachable = (message) => Object.assign(new Error(message), { retryable: true });

/** TLS codes for a certificate that does not chain to the pinned one. */
const CERT_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_SIGNATURE_FAILURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/**
 * The broker answered with a certificate other than the pinned one: retrying
 * cannot help, the node has to join again.
 * @param {string} url @param {string} detail
 */
const wrongCertificate = (url, detail) =>
  Object.assign(
    new Error(
      `the broker at ${url} presented a certificate this node does not trust (${detail}); if the broker made a new certificate, join again with \`superswarm join <token> --replace\``,
    ),
    { retryable: false, certificate: true },
  );

/**
 * @param {{ url: string, cert: string, fingerprint: string, nodeId?: string, credential?: string, timeoutMs?: number }} o
 */
export const createRemoteClient = ({
  url,
  cert,
  fingerprint,
  nodeId,
  credential,
  timeoutMs = 30000,
}) => {
  const base = new URL(url);
  /** @type {any} */
  let settings = null;

  /**
   * @param {string} method @param {string} route @param {unknown} [body]
   * @returns {Promise<any>}
   */
  const request = (method, route, body) =>
    pinnedSocket().then(
      (socket) => send(socket, method, route, body),
      (error) => Promise.reject(connectError(error)),
    );

  /**
   * A TLS connection to the broker, checked against the pinned certificate
   * before anything is sent on it. The check does not rely on Node calling
   * `checkServerIdentity` (Node 22.13 does not for an IP address): the
   * fingerprint is compared here, after the handshake.
   * @returns {Promise<import('node:tls').TLSSocket>}
   */
  const pinnedSocket = () =>
    new Promise((resolve, reject) => {
      const socket = tls.connect({
        ...endpoint(base),
        ca: cert,
        checkServerIdentity: () => undefined,
      });
      socket.setTimeout(timeoutMs, () =>
        socket.destroy(new Error(`no answer from ${url} within ${timeoutMs / 1000}s`)),
      );
      socket.once('error', reject);
      socket.once('secureConnect', () => {
        socket.removeListener('error', reject);
        socket.setTimeout(0);
        const peer = socket.getPeerCertificate();
        const seen = peer?.raw ? new crypto.X509Certificate(peer.raw).fingerprint256 : '(none)';
        if (!socket.authorized || seen !== fingerprint) {
          socket.destroy();
          reject(
            Object.assign(
              new Error(
                `the broker's certificate (${seen}) is not the one this node joined (${fingerprint})`,
              ),
              { pinMismatch: true },
            ),
          );
        } else resolve(socket);
      });
    });

  /** @param {any} error */
  const connectError = (error) =>
    error?.pinMismatch || CERT_CODES.has(error?.code)
      ? wrongCertificate(url, error.message)
      : unreachable(`cannot reach ${url}: ${error?.message}`);

  /**
   * @param {import('node:tls').TLSSocket} socket
   * @param {string} method @param {string} route @param {unknown} [body]
   * @returns {Promise<any>}
   */
  const send = (socket, method, route, body) =>
    new Promise((resolve, reject) => {
      const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
      const req = https.request(
        {
          ...endpoint(base),
          path: route,
          method,
          // With no agent and a createConnection, Node sends on this socket.
          createConnection: () => socket,
          headers: {
            [PROTOCOL_HEADER]: String(PROTOCOL),
            ...(credential ? { authorization: `Bearer ${nodeId}.${credential}` } : {}),
            ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}),
          },
          timeout: timeoutMs,
        },
        (res) => {
          /** @type {Buffer[]} */
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          // A connection cut after the headers ends neither the body nor the request.
          res.on('close', () => {
            if (!res.complete)
              reject(unreachable(`the broker at ${url} closed the connection mid-answer`));
          });
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            /** @type {any} */
            let parsed;
            try {
              parsed = text ? JSON.parse(text) : {};
            } catch {
              parsed = { error: text.trim() };
            }
            const status = res.statusCode ?? 0;
            if (status >= 200 && status < 300) resolve(parsed);
            else
              reject(
                new BrokerError(
                  status,
                  /** @type {any} */ (parsed).error ?? `the broker answered ${status}`,
                ),
              );
          });
        },
      );
      req.on('timeout', () =>
        req.destroy(new Error(`no answer from ${url} within ${timeoutMs / 1000}s`)),
      );
      req.on('error', (error) =>
        reject(error instanceof BrokerError ? error : connectError(error)),
      );
      req.end(data);
    });

  return {
    /** The broker's protocol and version; needs no credential. */
    hello: () => request('GET', '/node/v1/hello'),
    /** @param {any} info */
    join: (info) => request('POST', '/node/v1/join', info),
    /** @param {any} info @returns {Promise<string>} */
    register: async (info) => {
      const r = await request('POST', '/node/v1/register', info);
      settings = r.settings;
      return r.nodeId;
    },
    /** The job settings the broker sent at register. */
    settings: () => settings,
    /** @param {string} _nodeId @param {number} capacity */
    lease: async (_nodeId, capacity) =>
      (await request('POST', '/node/v1/lease', { capacity })).jobs,
    /** @param {string} _nodeId @param {{ id: string, epoch: number }[]} leases */
    heartbeat: (_nodeId, leases) => request('POST', '/node/v1/heartbeat', { leases }),
    /** @param {string} _nodeId @param {string} jobId @param {number} epoch @param {any} result */
    complete: async (_nodeId, jobId, epoch, result) => {
      await request('POST', '/node/v1/complete', { jobId, epoch, result });
    },
    /** @param {string} _nodeId @param {string} jobId @param {number} epoch @param {string} error @param {any} [usage] */
    fail: async (_nodeId, jobId, epoch, error, usage) => {
      await request('POST', '/node/v1/fail', { jobId, epoch, error, usage });
    },
  };
};
