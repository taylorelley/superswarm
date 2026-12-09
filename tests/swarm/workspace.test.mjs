import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { git, gitOut } from '../../swarm/git.js';
import { ensureExchange, fetchBase, createRunRefs, jobRef } from '../../swarm/exchange.js';
import { createWorkspace, repoKeyFor } from '../../swarm/node/workspace.js';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

const fixture = async () => {
  const repo = await makeRepo();
  const swarmDir = path.join(repo, '.swarm');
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
