import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { git, gitOut, isAncestor, GitError } from '../../swarm/git.js';
import {
  ensureExchange,
  fetchBase,
  createRunRefs,
  casRef,
  syncBack,
  runBranch,
  epicBranch,
  jobRef,
  exchangePath,
} from '../../swarm/exchange.js';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

test('ref names never nest a branch under another branch', () => {
  assert.equal(runBranch('r1'), 'swarm/r1');
  assert.equal(epicBranch('r1', 'main'), 'swarm-epic/r1/main');
  assert.equal(jobRef('r1', 'job_a', 2), 'refs/swarm/r1/j/job_a/2');
});

test('git rejects with GitError unless allowFail is set', async () => {
  const repo = await makeRepo();
  await assert.rejects(git(repo, ['rev-parse', 'no-such-ref']), GitError);
  const r = await git(repo, ['rev-parse', 'no-such-ref'], { allowFail: true });
  assert.notEqual(r.code, 0);
});

test('the exchange repo gets the base, run refs, CAS updates and syncs back', async () => {
  const repo = await makeRepo();
  const head = await gitOut(repo, ['rev-parse', 'HEAD']);
  const swarmDir = path.join(tmpDir('swarm-dir'), '.swarm');
  const exchange = await ensureExchange({ repoRoot: repo, swarmDir });
  assert.equal(exchange, exchangePath(swarmDir));
  assert.equal(await ensureExchange({ repoRoot: repo, swarmDir }), exchange, 'idempotent');

  writeFile(repo, 'later.txt', 'x\n');
  const later = await commitAll(repo, 'later');
  const base = await fetchBase({ exchange, repoRoot: repo, runId: 'r1' });
  assert.equal(base, later);
  assert.ok(await isAncestor(exchange, head, base));

  await createRunRefs({ exchange, runId: 'r1', baseSha: base, epicSlug: 'main' });
  await assert.rejects(createRunRefs({ exchange, runId: 'r1', baseSha: base, epicSlug: 'main' }));
  assert.equal(await gitOut(exchange, ['rev-parse', 'refs/heads/swarm-epic/r1/main']), base);

  assert.equal(await casRef(exchange, 'refs/heads/swarm/r1', head, base), true);
  assert.equal(await casRef(exchange, 'refs/heads/swarm/r1', base, base), false, 'stale old value');

  await syncBack({ repoRoot: repo, exchange, runId: 'r1' });
  assert.equal(await gitOut(repo, ['rev-parse', 'refs/heads/swarm/r1']), head);
});
