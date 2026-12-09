import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, gitOut } from '../../swarm/git.js';
import { scopeGuard, runCheck, runCheckTwice, parseRawDiff } from '../../swarm/gate.js';
import { createSemaphore } from '../../swarm/semaphore.js';
import { runSetup } from '../../swarm/setup.js';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

const setupRepo = async () => {
  const repo = await makeRepo();
  writeFile(repo, 'src/a.js', 'a\n');
  const base = await commitAll(repo, 'base');
  return { repo, base };
};

test('changes inside the write globs pass', async () => {
  const { repo, base } = await setupRepo();
  writeFile(repo, 'src/b.js', 'b\n');
  const head = await commitAll(repo, 'task');
  const r = await scopeGuard({ cwd: repo, base, head, writeGlobs: ['src/**'] });
  assert.deepEqual(r, { ok: true, violations: [], files: ['src/b.js'] });
});

test('out-of-scope, renamed-away and protected paths are violations', async () => {
  const { repo, base } = await setupRepo();
  writeFile(repo, 'other.js', 'x\n');
  fs.mkdirSync(path.join(repo, 'lib'));
  await git(repo, ['mv', 'src/a.js', 'lib/a.js']);
  writeFile(repo, '.github/workflows/ci.yml', 'on: push\n');
  writeFile(repo, '.superagent/notes.md', 'n\n');
  const head = await commitAll(repo, 'task');
  const r = await scopeGuard({
    cwd: repo,
    base,
    head,
    writeGlobs: ['src/**', '.github/**', '.superagent/**'],
    protectedGlobs: ['.github/**'],
  });
  assert.equal(r.ok, false);
  assert.ok(r.violations.includes("outside this task's Files: other.js"));
  assert.ok(r.violations.includes("outside this task's Files: lib/a.js"), 'rename target checked');
  assert.ok(r.violations.includes('protected path: .github/workflows/ci.yml'));
  assert.ok(r.violations.includes('protected path: .superagent/notes.md'));
});

test('merge commits and oversized diffs are violations', async () => {
  const { repo, base } = await setupRepo();
  await git(repo, ['checkout', '-q', '-b', 'side']);
  writeFile(repo, 'src/side.js', 's\n');
  await commitAll(repo, 'side');
  await git(repo, ['checkout', '-q', 'main']);
  writeFile(repo, 'src/main.js', 'm\n');
  await commitAll(repo, 'main');
  await git(repo, ['merge', '-q', '--no-ff', '--no-edit', 'side']);
  const head = await gitOut(repo, ['rev-parse', 'HEAD']);
  const r = await scopeGuard({ cwd: repo, base, head, writeGlobs: ['src/**'], maxChangedFiles: 1 });
  assert.ok(r.violations.some((v) => v.startsWith('merge commits are not allowed')));
  assert.ok(r.violations.includes('2 files changed; the limit is 1'));
});

test('parseRawDiff reads renames as two paths', () => {
  const raw = ':100644 100644 aaa bbb R100\0old.js\0new.js\0:000000 100644 000 ccc A\0x.js\0';
  assert.deepEqual(parseRawDiff(raw), [
    { oldMode: '100644', newMode: '100644', status: 'R100', paths: ['old.js', 'new.js'] },
    { oldMode: '000000', newMode: '100644', status: 'A', paths: ['x.js'] },
  ]);
});

test('runCheck reports success, failure with a tail, and timeouts', async () => {
  const cwd = tmpDir('swarm-check');
  assert.equal((await runCheck('true', { cwd })).ok, true);
  const fail = await runCheck('for i in 1 2 3; do echo line$i; done; exit 3', {
    cwd,
    tailLines: 2,
  });
  assert.equal(fail.ok, false);
  assert.equal(fail.code, 3);
  assert.equal(fail.output.trim(), 'line2\nline3');
  const slow = await runCheck('sleep 5', { cwd, timeoutMs: 200 });
  assert.equal(slow.timedOut, true);
  assert.equal(slow.ok, false);
});

test('runCheckTwice marks a pass on the second run as flaky', async () => {
  const cwd = tmpDir('swarm-flaky');
  const r = await runCheckTwice('test -f marker || { touch marker; exit 1; }', { cwd });
  assert.equal(r.ok, true);
  assert.equal(r.flaky, true);
  const solid = await runCheckTwice('exit 2', { cwd });
  assert.equal(solid.ok, false);
  assert.equal(solid.flaky, false);
});

test('the semaphore never exceeds its limit', async () => {
  const sem = createSemaphore(2);
  let active = 0;
  let peak = 0;
  const work = () =>
    sem.run(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 10));
      active -= 1;
    });
  await Promise.all(Array.from({ length: 8 }, work));
  assert.equal(peak, 2);
});

test('runSetup reuses cached directories for the same lockfiles', async () => {
  const cacheRoot = tmpDir('swarm-setup-cache');
  const counter = path.join(tmpDir('swarm-counter'), 'count');
  const setup = `echo run >> ${counter}; mkdir -p deps && echo ok > deps/x`;
  const one = tmpDir('swarm-wt1');
  const two = tmpDir('swarm-wt2');
  for (const dir of [one, two]) fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"v":1}');
  const opts = { setup, setupCache: ['deps'], keyFiles: ['package-lock.json'], cacheRoot };
  assert.equal((await runSetup({ dir: one, ...opts })).ok, true);
  const second = await runSetup({ dir: two, ...opts });
  assert.equal(second.cached, true);
  assert.equal(fs.readFileSync(path.join(two, 'deps/x'), 'utf8'), 'ok\n');
  assert.equal(fs.readFileSync(counter, 'utf8'), 'run\n', 'setup ran once');
  assert.equal((await runSetup({ dir: one, ...opts, setup: null })).skipped, true);
});
