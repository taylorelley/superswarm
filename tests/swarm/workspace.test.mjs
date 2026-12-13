import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { git, gitOut } from '../../swarm/git.js';
import { ensureExchange, fetchBase, createRunRefs, jobRef } from '../../swarm/exchange.js';
import { createWorkspace, repoKeyFor } from '../../swarm/node/workspace.js';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

const fixture = async () => {
  const repo = await makeRepo();
  const swarmDir = path.join(repo, '.superswarm');
  const exchange = await ensureExchange({ repoRoot: repo, swarmDir });
  const base = await fetchBase({ exchange, repoRoot: repo, runId: 'r1' });
  await createRunRefs({ exchange, runId: 'r1', baseSha: base, epicSlug: 'main' });
  const originUrl = pathToFileURL(exchange).href;
  const ws = createWorkspace({
    home: tmpDir('swarm-home'),
    originUrl,
    repoKey: repoKeyFor(originUrl),
  });
  return { exchange, base, ws };
};

test('prepare checks out the sha with an ignored scratch directory', async () => {
  const { base, ws } = await fixture();
  const { dir, scratch } = await ws.prepare('job_1', base);
  assert.equal(await ws.head(dir), base);
  assert.equal(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), 'hello\n');
  assert.equal(scratch, path.join(dir, '.superagent', 'swarm', 'job_1'));
  fs.writeFileSync(path.join(scratch, 'brief.md'), 'brief');
  assert.equal(await gitOut(dir, ['status', '--porcelain']), '', 'scratch is ignored');
  assert.ok(fs.existsSync(path.join(ws.cachePath, 'HEAD')));
});

test('commits pushed from a worktree land on the job ref', async () => {
  const { exchange, base, ws } = await fixture();
  const { dir } = await ws.prepare('job_2', base);
  writeFile(dir, 'src/a.js', 'a\n');
  const head = await commitAll(dir, 'task');
  await ws.push(dir, jobRef('r1', 'job_2', 1));
  assert.equal(await gitOut(exchange, ['rev-parse', jobRef('r1', 'job_2', 1)]), head);
  await ws.remove('job_2');
  assert.equal(fs.existsSync(dir), false);
  const list = await gitOut(ws.cachePath, ['worktree', 'list']);
  assert.ok(!list.includes('job_2'));
});

test('concurrent prepares on one cache do not collide', async () => {
  const { base, ws } = await fixture();
  const dirs = await Promise.all(['a', 'b', 'c', 'd'].map((id) => ws.prepare(`job_${id}`, base)));
  assert.equal(new Set(dirs.map((d) => d.dir)).size, 4);
  for (const { dir } of dirs) assert.equal(await ws.head(dir), base);
});

test('prepare can check out a commit pushed by another job', async () => {
  const { base, ws } = await fixture();
  const one = await ws.prepare('job_x', base);
  writeFile(one.dir, 'x.txt', 'x\n');
  const head = await commitAll(one.dir, 'x');
  await ws.push(one.dir, jobRef('r1', 'job_x', 1));
  await ws.remove('job_x');
  const two = await ws.prepare('job_y', head);
  assert.equal(fs.readFileSync(path.join(two.dir, 'x.txt'), 'utf8'), 'x\n');
  await git(two.dir, ['status']);
});

test('a remote workspace keeps its git config private and pushes to the job URL', async () => {
  const { exchange, base } = await fixture();
  const originUrl = pathToFileURL(exchange).href;
  // A second bare repo stands in for the broker's per-job push URL.
  const pushTarget = path.join(tmpDir('swarm-push'), 'push.git');
  await git(path.dirname(pushTarget), ['clone', '-q', '--bare', exchange, pushTarget]);
  const pushed = [];
  const home = tmpDir('swarm-home');
  const options = {
    home,
    originUrl,
    repoKey: repoKeyFor(originUrl),
    gitConfig: [['http.https://broker.test/.extraHeader', 'Authorization: Bearer node_1.secret']],
    gitEnv: { SUPERSWARM_TEST_MARKER: '1' },
    pushUrl: (ref) => {
      pushed.push(ref);
      return pathToFileURL(pushTarget).href;
    },
  };
  const ws = createWorkspace(options);
  const { dir } = await ws.prepare('job_r', base);
  assert.equal(
    await gitOut(ws.cachePath, ['config', 'http.https://broker.test/.extraHeader']),
    'Authorization: Bearer node_1.secret',
  );
  // The secret lives only in a private file the config includes, never in argv.
  const creds = path.join(ws.cachePath, 'superswarm-credentials.config');
  assert.equal(fs.statSync(creds).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(path.join(ws.cachePath, 'config'), 'utf8').includes('secret'));
  assert.ok(fs.readFileSync(creds, 'utf8').includes('node_1.secret'));
  // A restarted node rewrites the file without including it twice.
  await createWorkspace(options).prepare('job_2', base);
  assert.deepEqual(
    (await gitOut(ws.cachePath, ['config', '--get-all', 'include.path'])).split('\n'),
    ['superswarm-credentials.config'],
  );
  writeFile(dir, 'r.txt', 'r\n');
  const head = await commitAll(dir, 'r');
  const ref = jobRef('r1', 'job_r', 2);
  await ws.push(dir, ref);
  assert.deepEqual(pushed, [ref]);
  assert.equal(await gitOut(pushTarget, ['rev-parse', ref]), head);
  assert.equal(
    (await git(exchange, ['rev-parse', '-q', '--verify', ref], { allowFail: true })).code,
    1,
  );
});

test('a push the broker cannot take yet is retried; a 4xx refusal is not', async () => {
  const { exchange, base } = await fixture();
  const originUrl = pathToFileURL(exchange).href;
  const target = path.join(tmpDir('swarm-push-later'), 'push.git');
  let tries = 0;
  const ws = createWorkspace({
    home: tmpDir('swarm-home'),
    originUrl,
    repoKey: repoKeyFor(originUrl),
    pushUrl: () => {
      tries += 1;
      return pathToFileURL(target).href;
    },
    pushRetryMs: 60_000,
    retryDelaysMs: [20],
  });
  const { dir } = await ws.prepare('job_p', base);
  writeFile(dir, 'p.txt', 'p\n');
  const head = await commitAll(dir, 'p');
  const ref = jobRef('r1', 'job_p', 1);
  // The target appears only after the first attempts fail, like a broker coming back.
  setTimeout(() => void git(path.dirname(target), ['init', '-q', '--bare', target]), 100);
  await ws.push(dir, ref);
  assert.ok(tries > 1);
  assert.equal(await gitOut(target, ['rev-parse', ref]), head);

  // A broker that answers 4xx (a lost lease, say) is not asked again.
  const refusing = http.createServer((req, res) => {
    res.writeHead(409, { 'content-type': 'text/plain' });
    res.end('superswarm: the lease is gone\n');
  });
  await new Promise((resolve) => refusing.listen(0, '127.0.0.1', resolve));
  let refusals = 0;
  const refused = createWorkspace({
    home: tmpDir('swarm-home'),
    originUrl,
    repoKey: repoKeyFor(originUrl),
    pushUrl: () => {
      refusals += 1;
      return `http://127.0.0.1:${refusing.address().port}/git/push/job_p/1/exchange.git`;
    },
    pushRetryMs: 60_000,
    retryDelaysMs: [20],
  });
  const second = await refused.prepare('job_q', base);
  writeFile(second.dir, 'q.txt', 'q\n');
  await commitAll(second.dir, 'q');
  const started = Date.now();
  try {
    await assert.rejects(refused.push(second.dir, jobRef('r1', 'job_q', 1)), /409/);
  } finally {
    refusing.close();
  }
  assert.equal(refusals, 1, 'a refusal is final');
  assert.ok(Date.now() - started < 30_000);
});

test('an aborted job stops retrying its push, and the backoff is cut to the budget', async () => {
  const { exchange, base } = await fixture();
  const originUrl = pathToFileURL(exchange).href;
  let tries = 0;
  const missing = path.join(tmpDir('swarm-push-never'), 'nope.git');
  const make = (pushRetryMs) =>
    createWorkspace({
      home: tmpDir('swarm-home'),
      originUrl,
      repoKey: repoKeyFor(originUrl),
      pushUrl: () => {
        tries += 1;
        return pathToFileURL(missing).href;
      },
      pushRetryMs,
      retryDelaysMs: [60_000],
    });
  const ws = make(600_000);
  const { dir } = await ws.prepare('job_a', base);
  writeFile(dir, 'a.txt', 'a\n');
  await commitAll(dir, 'a');
  const ref = jobRef('r1', 'job_a', 1);

  const controller = new AbortController();
  const pushing = ws.push(dir, ref, { signal: controller.signal });
  const outcome = assert.rejects(pushing);
  const began = Date.now();
  while (tries < 1) await new Promise((r) => setTimeout(r, 10));
  controller.abort('lost');
  await outcome;
  assert.ok(Date.now() - began < 5000, 'the abort ended the backoff');
  assert.equal(tries, 1, 'no retry after the abort');

  // Without an abort, a backoff longer than the budget is cut to it.
  tries = 0;
  const short = make(300);
  const second = await short.prepare('job_b', base);
  writeFile(second.dir, 'b.txt', 'b\n');
  await commitAll(second.dir, 'b');
  const started = Date.now();
  await assert.rejects(short.push(second.dir, jobRef('r1', 'job_b', 1)));
  assert.ok(Date.now() - started < 5000, 'did not sleep the full 60s delay');
  assert.ok(tries >= 1);
});
