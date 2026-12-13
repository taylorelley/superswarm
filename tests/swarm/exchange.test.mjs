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
  stackBranch,
  commitFiles,
  ensureRef,
  publishStack,
  casRefs,
} from '../../swarm/exchange.js';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

test('ref names never nest a branch under another branch', () => {
  assert.equal(runBranch('r1'), 'swarm/r1');
  assert.equal(epicBranch('r1', 'main'), 'swarm-epic/r1/main');
  assert.equal(jobRef('r1', 'job_a', 2), 'refs/swarm/r1/j/job_a/2');
  assert.equal(stackBranch('r1', 2, 'api'), 'swarm-stack/r1/02-api');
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
  const swarmDir = path.join(tmpDir('swarm-dir'), '.superswarm');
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

test('commitFiles commits on a parent in a bare repo without moving refs', async () => {
  const repo = await makeRepo();
  const swarmDir = path.join(tmpDir('swarm-dir'), '.superswarm');
  const exchange = await ensureExchange({ repoRoot: repo, swarmDir });
  const base = await fetchBase({ exchange, repoRoot: repo, runId: 'r2' });
  const sha = await commitFiles({
    repo: exchange,
    parent: base,
    files: [
      { path: 'src/contracts/a.js', content: 'export const A = 1;\n' },
      { path: 'README.md', content: 'changed\n' },
    ],
    message: 'superswarm: contracts',
  });
  assert.equal(await gitOut(exchange, ['rev-parse', `${sha}^`]), base);
  assert.equal(
    await gitOut(exchange, ['show', `${sha}:src/contracts/a.js`]),
    'export const A = 1;',
  );
  assert.equal(await gitOut(exchange, ['show', `${sha}:README.md`]), 'changed');
  assert.equal(await gitOut(exchange, ['log', '-1', '--format=%s', sha]), 'superswarm: contracts');

  await createRunRefs({ exchange, runId: 'r2', baseSha: base, runSha: sha });
  assert.equal(await gitOut(exchange, ['rev-parse', 'refs/heads/swarm/r2']), sha);
  const missing = await git(
    exchange,
    ['rev-parse', '-q', '--verify', 'refs/heads/swarm-epic/r2/main'],
    { allowFail: true },
  );
  assert.notEqual(missing.code, 0, 'no epic branch without an epic slug');
  assert.equal(await ensureRef(exchange, 'refs/heads/swarm-epic/r2/a', sha), sha);
  assert.equal(
    await ensureRef(exchange, 'refs/heads/swarm-epic/r2/a', base),
    sha,
    'an existing ref is kept',
  );

  await publishStack({
    repoRoot: repo,
    exchange,
    runId: 'r2',
    layers: [
      { branch: stackBranch('r2', 1, 'a'), sha: base },
      { branch: stackBranch('r2', 2, 'b'), sha },
    ],
  });
  assert.equal(await gitOut(repo, ['rev-parse', 'refs/heads/swarm-stack/r2/01-a']), base);
  assert.equal(await gitOut(repo, ['rev-parse', 'refs/heads/swarm-stack/r2/02-b']), sha);
});

test('casRefs moves every ref in one transaction, or none', async () => {
  const repo = await makeRepo();
  const first = await gitOut(repo, ['rev-parse', 'HEAD']);
  writeFile(repo, 'later.txt', 'x\n');
  const second = await commitAll(repo, 'later');
  const swarmDir = path.join(tmpDir('swarm-dir'), '.superswarm');
  const exchange = await ensureExchange({ repoRoot: repo, swarmDir });
  await fetchBase({ exchange, repoRoot: repo, runId: 'r1' });
  await git(exchange, ['update-ref', 'refs/heads/a', first]);
  await git(exchange, ['update-ref', 'refs/heads/b', first]);
  const tip = (name) => gitOut(exchange, ['rev-parse', `refs/heads/${name}`]);

  // b's expected value is stale: nothing moves, not even a.
  assert.equal(
    await casRefs(exchange, [
      { ref: 'refs/heads/a', newSha: second, oldSha: first },
      { ref: 'refs/heads/b', newSha: second, oldSha: second },
    ]),
    false,
  );
  assert.equal(await tip('a'), first);
  assert.equal(await tip('b'), first);

  // A create of an existing ref also fails the batch.
  assert.equal(
    await casRefs(exchange, [
      { ref: 'refs/heads/c', newSha: second, oldSha: null },
      { ref: 'refs/heads/a', newSha: second, oldSha: null },
    ]),
    false,
  );
  assert.equal(
    await gitOut(exchange, ['rev-parse', '-q', '--verify', 'refs/heads/c'], {
      allowFail: true,
    }).catch(() => ''),
    '',
  );

  // A create and an update both land.
  assert.equal(
    await casRefs(exchange, [
      { ref: 'refs/heads/c', newSha: second, oldSha: null },
      { ref: 'refs/heads/b', newSha: second, oldSha: first },
    ]),
    true,
  );
  assert.equal(await tip('c'), second);
  assert.equal(await tip('b'), second);
  assert.equal(await tip('a'), first);
});
