import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseGitPath, ensureGitHooks } from '../../swarm/remote/git-http.js';
import { tmpDir } from './helpers/git-fixture.mjs';

const q = (s) => new URLSearchParams(s);

test('fetches go only to the exchange path, pushes only to a job path', () => {
  assert.deepEqual(parseGitPath('/git/exchange.git/info/refs', q('service=git-upload-pack')), {
    push: false,
    suffix: '/info/refs',
  });
  assert.deepEqual(parseGitPath('/git/exchange.git/git-upload-pack', q('')), {
    push: false,
    suffix: '/git-upload-pack',
  });
  assert.equal(parseGitPath('/git/exchange.git/info/refs', q('service=git-receive-pack')), null);
  assert.equal(parseGitPath('/git/exchange.git/git-receive-pack', q('')), null);
  assert.deepEqual(
    parseGitPath('/git/push/job_0123456789ab/3/exchange.git/git-receive-pack', q('')),
    { push: true, jobId: 'job_0123456789ab', epoch: 3, suffix: '/git-receive-pack' },
  );
  assert.equal(
    parseGitPath(
      '/git/push/job_0123456789ab/3/exchange.git/info/refs',
      q('service=git-upload-pack'),
    ),
    null,
  );
  assert.equal(
    parseGitPath('/git/push/job_0123456789ab/3/exchange.git/git-upload-pack', q('')),
    null,
  );
  for (const p of [
    '/git/../secret',
    '/git/other.git/info/refs',
    '/git/exchange.git/HEAD',
    '/git/exchange.git/objects/info/packs',
  ]) {
    assert.equal(parseGitPath(p, q('service=git-upload-pack')), null, p);
  }
});

const ZERO = '0'.repeat(40);
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

/** Run the hook with ref-update lines on stdin. */
const hook = (dir, lines, allowed) =>
  spawnSync(path.join(dir, 'pre-receive'), {
    input: lines.map((l) => l.join(' ')).join('\n') + '\n',
    env: { PATH: process.env.PATH, ...(allowed ? { SWARM_ALLOWED_REF: allowed } : {}) },
    encoding: 'utf8',
  });

test('the pre-receive hook lets a push update only its own job ref', () => {
  const dir = ensureGitHooks(tmpDir('swarm-hooks'));
  assert.equal(fs.statSync(path.join(dir, 'pre-receive')).mode & 0o111, 0o111);
  const ref = 'refs/swarm/r1/j/job_1/2';
  assert.equal(hook(dir, [[ZERO, A, ref]], ref).status, 0);
  assert.equal(hook(dir, [[A, B, ref]], ref).status, 0);
  const other = hook(
    dir,
    [
      [ZERO, A, ref],
      [ZERO, A, 'refs/heads/swarm/r1'],
    ],
    ref,
  );
  assert.equal(other.status, 1);
  assert.match(other.stdout, /refusing to update refs\/heads\/swarm\/r1/);
  const del = hook(dir, [[A, ZERO, ref]], ref);
  assert.equal(del.status, 1);
  assert.match(del.stdout, /refusing to delete/);
  assert.equal(hook(dir, [[ZERO, A, ref]], null).status, 1, 'no allowed ref: nothing goes');
  assert.equal(ensureGitHooks(path.dirname(dir)), dir, 'writing it again is harmless');
});
