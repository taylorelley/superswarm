import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  signToken,
  verifyToken,
  readToken,
  ensureSecret,
  newCredential,
  hashCredential,
} from '../../swarm/remote/tokens.js';
import { PROTOCOL, upgradeCommand } from '../../swarm/remote/protocol.js';
import { tmpDir } from './helpers/git-fixture.mjs';

const PAYLOAD = { v: 1, id: 'inv_1', url: 'https://h:1', fp: 'AA:BB', exp: 2000 };

test('a join token verifies only with its secret and only before it expires', () => {
  const token = signToken('s1', PAYLOAD);
  assert.deepEqual(verifyToken('s1', token, 1000), PAYLOAD);
  assert.throws(() => verifyToken('s2', token, 1000), /not issued by this broker/);
  assert.throws(() => verifyToken('s1', token, 2000), /expired/);
  const forged = Buffer.from(JSON.stringify({ ...PAYLOAD, exp: 9e15 })).toString('base64url');
  assert.throws(() => verifyToken('s1', `${forged}.${token.split('.')[1]}`, 1000), /not issued/);
  assert.throws(() => verifyToken('s1', `${token}x`, 1000), /not issued/);
  try {
    verifyToken('s2', token, 1000);
  } catch (error) {
    assert.equal(error.status, 401);
  }
});

test('anyone can read a token, so a node can find its broker', () => {
  assert.deepEqual(readToken(` ${signToken('s', PAYLOAD)}\n`), PAYLOAD);
  for (const bad of ['nonsense', 'a.b.c', `${Buffer.from('{').toString('base64url')}.x`]) {
    assert.throws(() => readToken(bad), /not a superswarm join token/);
  }
  const v2 = signToken('s', { ...PAYLOAD, v: 2 });
  assert.throws(() => readToken(v2), /newer superswarm/);
});

test('the broker secret is made once, private', () => {
  const dir = tmpDir('swarm-secret');
  const a = ensureSecret(dir);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(ensureSecret(dir), a);
  assert.equal(fs.statSync(path.join(dir, 'secret')).mode & 0o777, 0o600);
});

test('credentials are random and stored as a hash', () => {
  const a = newCredential();
  assert.notEqual(a, newCredential());
  assert.match(a, /^[\w-]{43}$/);
  assert.match(hashCredential(a), /^[0-9a-f]{64}$/);
  assert.equal(hashCredential(a), hashCredential(a));
});

test('the upgrade command names the broker version', () => {
  assert.equal(PROTOCOL, 1);
  assert.equal(upgradeCommand('2026.12.3'), 'npx github:taylorelley/superswarm#v2026.12.3 node');
});
