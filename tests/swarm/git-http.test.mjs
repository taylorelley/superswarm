import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawnSync } from 'node:child_process';
import { parseGitPath, ensureGitHooks, serveGit } from '../../swarm/remote/git-http.js';
import { ensureExchange } from '../../swarm/exchange.js';
import { makeRepo, tmpDir } from './helpers/git-fixture.mjs';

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

/** A plain-HTTP server whose every request goes to serveGit; `done` collects each call's outcome. */
const gitServer = async (t, { push = true } = {}) => {
  const repo = await makeRepo();
  const swarmDir = path.join(repo, '.superswarm');
  fs.mkdirSync(swarmDir);
  await ensureExchange({ repoRoot: repo, swarmDir });
  const hooksDir = ensureGitHooks(swarmDir);
  /** @type {Promise<unknown>[]} */
  const calls = [];
  const server = http.createServer((req, res) => {
    calls.push(
      serveGit({
        req,
        res,
        swarmDir,
        hooksDir,
        suffix: '/git-receive-pack',
        push,
        nodeId: 'n1',
        allowedRef: 'refs/swarm/r1/in/job_1/1',
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.closeAllConnections() || server.close());
  return { port: server.address().port, calls };
};

test('a git http-backend that cannot start is a 500, not a dead broker', async (t) => {
  const s = await gitServer(t);
  const saved = process.env.PATH;
  process.env.PATH = tmpDir('swarm-empty-path');
  let status;
  try {
    status = await new Promise((resolve, reject) => {
      const r = http.request(
        { host: '127.0.0.1', port: s.port, method: 'POST', path: '/x' },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        },
      );
      r.on('error', reject);
      r.end('0000');
    });
  } finally {
    process.env.PATH = saved;
  }
  assert.equal(status, 500);
  await Promise.race([
    Promise.all(s.calls),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('serveGit never resolved')), 3000),
    ),
  ]);
});

test('a client that drops mid-push does not leave git http-backend running', async (t) => {
  const s = await gitServer(t);
  const socket = net.connect(s.port, '127.0.0.1');
  await new Promise((resolve) => socket.once('connect', resolve));
  socket.write(
    'POST /x HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n' +
      'Content-Type: application/x-git-receive-pack-request\r\n\r\n7\r\n0030abc\r\n',
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(s.calls.length, 1);
  socket.destroy();
  await Promise.race([
    Promise.all(s.calls),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('serveGit still waiting on a dropped client')), 3000),
    ),
  ]);
});

test('a client that does not read does not make the broker buffer the whole pack', async (t) => {
  // A stand-in `git` that answers with CGI headers and then 200 MB.
  const bin = tmpDir('swarm-fake-git');
  fs.writeFileSync(
    path.join(bin, 'git'),
    '#!/bin/sh\nprintf "Status: 200 OK\\r\\nContent-Type: application/octet-stream\\r\\n\\r\\n"\nhead -c 200000000 /dev/zero\n',
    { mode: 0o755 },
  );
  const dir = tmpDir('swarm-fake-git-root');
  let res;
  const server = http.createServer((req, r) => {
    res = r;
    const saved = process.env.PATH;
    process.env.PATH = `${bin}:${saved}`;
    try {
      serveGit({
        req,
        res: r,
        swarmDir: dir,
        hooksDir: dir,
        suffix: '/git-upload-pack',
        push: false,
        nodeId: 'n1',
      });
    } finally {
      process.env.PATH = saved;
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const socket = net.connect(server.address().port, '127.0.0.1');
  t.after(() => {
    socket.destroy();
    server.closeAllConnections();
    server.close();
  });
  socket.pause(); // never read
  socket.write('GET /x HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.ok(res, 'the request arrived');
  assert.ok(
    res.writableLength < 20_000_000,
    `the broker buffered ${res.writableLength} bytes for a client that is not reading`,
  );
});
