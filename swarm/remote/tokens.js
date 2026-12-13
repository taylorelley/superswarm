// @ts-check
/**
 * Join tokens: `<payload>.<signature>`, both base64url. The payload is JSON
 * ({ v, id, url, fp, exp }); the signature is HMAC-SHA256 over the encoded
 * payload with the broker's secret (`.superswarm/secret`). How many times a token
 * may be used is kept by the broker (the `invites` table), not in the token.
 * Node credentials are random and stored only as a SHA-256 hash.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** @typedef {{ v: 1, id: string, url: string, fp: string, exp: number }} TokenPayload */

/** The broker's signing secret, made on first use. @param {string} swarmDir */
export const ensureSecret = (swarmDir) => {
  const file = path.join(swarmDir, 'secret');
  if (!fs.existsSync(file)) {
    try {
      fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
    } catch (error) {
      if (/** @type {any} */ (error).code !== 'EEXIST') throw error;
    }
  }
  return fs.readFileSync(file, 'utf8').trim();
};

/** @param {string} secret @param {string} body */
const sign = (secret, body) => crypto.createHmac('sha256', secret).update(body).digest('base64url');

/** @param {string} secret @param {TokenPayload} payload */
export const signToken = (secret, payload) => {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(secret, body)}`;
};

/** A bad token is the caller's doing: 401 when a broker is asked to accept it. @param {string} message */
const malformed = (message) => Object.assign(new Error(message), { status: 401 });

/**
 * The payload, unverified: what a node reads to find the broker and its
 * fingerprint. Throws on a malformed token.
 * @param {string} token @returns {TokenPayload}
 */
export const readToken = (token) => {
  const [body, mac, extra] = String(token).trim().split('.');
  if (!body || !mac || extra !== undefined) throw malformed('that is not a superswarm join token');
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw malformed('that is not a superswarm join token');
  }
  if (payload?.v !== 1 || typeof payload.url !== 'string' || typeof payload.fp !== 'string')
    throw malformed('that is not a superswarm join token (or it is from a newer superswarm)');
  return payload;
};

/**
 * The payload if `token` was signed with `secret` and has not expired.
 * @param {string} secret @param {string} token @param {number} now @returns {TokenPayload}
 */
export const verifyToken = (secret, token, now) => {
  const payload = readToken(token);
  const [body, mac] = String(token).trim().split('.');
  const want = Buffer.from(sign(secret, body));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got))
    throw Object.assign(new Error('the join token was not issued by this broker'), { status: 401 });
  if (!(payload.exp > now))
    throw Object.assign(new Error('the join token has expired; ask for a new invite'), {
      status: 401,
    });
  return payload;
};

export const newCredential = () => crypto.randomBytes(32).toString('base64url');
export const hashCredential = (/** @type {string} */ credential) =>
  crypto.createHash('sha256').update(credential).digest('hex');
