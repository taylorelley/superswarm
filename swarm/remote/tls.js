// @ts-check
/**
 * The broker's TLS certificate: self-signed, made once with openssl, kept in
 * `.superswarm/tls/`. Nodes pin its SHA-256 fingerprint, which travels in the
 * join token, so no certificate authority is involved. The certificate
 * names every host an invite has used; a new host means a new certificate
 * (and a new fingerprint: nodes that joined before must join again).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

/** "AB:CD:…", the form Node's `cert.fingerprint256` uses. @param {string} certPem */
export const fingerprintOf = (certPem) => new crypto.X509Certificate(certPem).fingerprint256;

/** @param {string} host */
const sanEntry = (host) =>
  /^[\d.]+$/.test(host) || host.includes(':') ? `IP:${host}` : `DNS:${host}`;

/**
 * Whether `key` is the private key of `cert`. A stop between the two renames
 * of a replacement leaves a new key beside the old certificate.
 * @param {string} cert @param {string} key
 */
const keyMatches = (cert, key) => {
  try {
    return new crypto.X509Certificate(cert).checkPrivateKey(crypto.createPrivateKey(key));
  } catch {
    return false;
  }
};

/**
 * The certificate for `hosts`, made (or remade) if it does not name them all.
 * @param {string} swarmDir @param {string[]} hosts
 * @returns {{ cert: string, key: string, fingerprint: string, hosts: string[], created: boolean }}
 */
export const ensureCert = (swarmDir, hosts) => {
  const dir = path.join(swarmDir, 'tls');
  const certFile = path.join(dir, 'cert.pem');
  const keyFile = path.join(dir, 'key.pem');
  const hostsFile = path.join(dir, 'hosts.json');
  /** @type {string[]} */
  let known = [];
  if (fs.existsSync(certFile) && fs.existsSync(keyFile) && fs.existsSync(hostsFile)) {
    known = JSON.parse(fs.readFileSync(hostsFile, 'utf8'));
    const cert = fs.readFileSync(certFile, 'utf8');
    const key = fs.readFileSync(keyFile, 'utf8');
    if (hosts.every((h) => known.includes(h)) && keyMatches(cert, key)) {
      return {
        cert,
        key,
        fingerprint: fingerprintOf(cert),
        hosts: known,
        created: false,
      };
    }
  }
  const all = [...new Set(['127.0.0.1', 'localhost', ...known, ...hosts])];
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpKey = `${keyFile}.tmp-${process.pid}`;
  const tmpCert = `${certFile}.tmp-${process.pid}`;
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      tmpKey,
      '-out',
      tmpCert,
      '-days',
      '3650',
      '-subj',
      '/CN=superswarm broker',
      '-addext',
      `subjectAltName=${all.map(sanEntry).join(',')}`,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  fs.chmodSync(tmpKey, 0o600);
  fs.renameSync(tmpKey, keyFile);
  fs.renameSync(tmpCert, certFile);
  fs.writeFileSync(hostsFile, JSON.stringify(all));
  const cert = fs.readFileSync(certFile, 'utf8');
  return {
    cert,
    key: fs.readFileSync(keyFile, 'utf8'),
    fingerprint: fingerprintOf(cert),
    hosts: all,
    created: true,
  };
};

/** Whether openssl is on PATH (the broker needs it to make its certificate). */
export const hasOpenssl = () => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
