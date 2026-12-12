import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ensureCert, fingerprintOf, hasOpenssl } from '../../swarm/remote/tls.js';
import { tmpDir } from './helpers/git-fixture.mjs';

test('the certificate is made once and reused while it names the host', () => {
  assert.equal(hasOpenssl(), true);
  const dir = tmpDir('swarm-tls');
  const first = ensureCert(dir, ['127.0.0.1']);
  assert.equal(first.created, true);
  assert.match(first.fingerprint, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  assert.equal(first.fingerprint, fingerprintOf(first.cert));
  assert.equal(fs.statSync(path.join(dir, 'tls', 'key.pem')).mode & 0o777, 0o600);
  const again = ensureCert(dir, ['localhost']);
  assert.equal(again.created, false);
  assert.equal(again.fingerprint, first.fingerprint);
});

test('a new host means a new certificate that still names the old ones', () => {
  const dir = tmpDir('swarm-tls');
  const first = ensureCert(dir, ['127.0.0.1']);
  const moved = ensureCert(dir, ['10.1.2.3', 'build-box.local']);
  assert.equal(moved.created, true);
  assert.notEqual(moved.fingerprint, first.fingerprint);
  const names = new crypto.X509Certificate(moved.cert).subjectAltName;
  for (const want of [
    'IP Address:10.1.2.3',
    'IP Address:127.0.0.1',
    'DNS:build-box.local',
    'DNS:localhost',
  ]) {
    assert.ok(names.includes(want), `${want} in ${names}`);
  }
  assert.deepEqual(moved.hosts, ['127.0.0.1', 'localhost', '10.1.2.3', 'build-box.local']);
});

test('a key that does not belong to the certificate (an interrupted replacement) is remade', () => {
  const dir = tmpDir('swarm-tls');
  const first = ensureCert(dir, ['127.0.0.1']);
  const other = ensureCert(tmpDir('swarm-tls-other'), ['127.0.0.1']);
  fs.writeFileSync(path.join(dir, 'tls', 'key.pem'), other.key, { mode: 0o600 });
  const fixed = ensureCert(dir, ['127.0.0.1']);
  assert.equal(fixed.created, true);
  assert.notEqual(fixed.fingerprint, first.fingerprint);
  assert.equal(
    new crypto.X509Certificate(fixed.cert).checkPrivateKey(crypto.createPrivateKey(fixed.key)),
    true,
  );
  assert.equal(ensureCert(dir, ['127.0.0.1']).created, false, 'and the new pair is kept');
});
