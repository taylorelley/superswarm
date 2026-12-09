// @ts-check
/**
 * A node's view of a repository: one partial-clone cache of the exchange
 * repo, and one worktree per job. The local node reaches the exchange over
 * file://; a remote node (phase 3) uses the same code over HTTPS.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { git, gitOut } from '../git.js';

export const repoKeyFor = (/** @type {string} */ originUrl) =>
  crypto.createHash('sha256').update(originUrl).digest('hex').slice(0, 16);

const EXCLUDE_LINE = '/.superagent/swarm/';

/** @param {{ home: string, originUrl: string, repoKey: string }} o */
export const createWorkspace = ({ home, originUrl, repoKey }) => {
  const cachePath = path.join(home, 'cache', `${repoKey}.git`);
  const worktrees = path.join(home, 'worktrees');

  /** @type {Promise<unknown>} */
  let chain = Promise.resolve();
  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  const serial = (fn) => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  };

  /** @type {Promise<void> | null} */
  let ready = null;
  const ensureCache = () =>
    (ready ??= (async () => {
      if (!fs.existsSync(path.join(cachePath, 'HEAD'))) {
        fs.mkdirSync(path.dirname(cachePath), { recursive: true });
        await git(path.dirname(cachePath), [
          'clone',
          '-q',
          '--bare',
          '--filter=blob:none',
          '--no-tags',
          originUrl,
          cachePath,
        ]);
      }
      const email = (
        await git(cachePath, ['config', 'user.email'], { allowFail: true })
      ).stdout.trim();
      if (!email) {
        await git(cachePath, ['config', 'user.name', 'superswarm']);
        await git(cachePath, ['config', 'user.email', 'superswarm@localhost']);
      }
      const exclude = path.join(cachePath, 'info', 'exclude');
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      const text = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
      if (!text.split('\n').includes(EXCLUDE_LINE))
        fs.appendFileSync(exclude, `\n${EXCLUDE_LINE}\n`);
    })().catch((error) => {
      ready = null;
      throw error;
    }));

  const dirFor = (/** @type {string} */ jobId) => path.join(worktrees, jobId);

  const removeUnlocked = async (/** @type {string} */ jobId) => {
    const dir = dirFor(jobId);
    await git(cachePath, ['worktree', 'remove', '--force', dir], { allowFail: true });
    fs.rmSync(dir, { recursive: true, force: true });
    await git(cachePath, ['worktree', 'prune'], { allowFail: true });
  };

  return {
    cachePath,
    /** @param {string} jobId @param {string} sha */
    prepare: (jobId, sha) =>
      serial(async () => {
        await ensureCache();
        await git(cachePath, ['fetch', '-q', '--no-tags', 'origin', sha]);
        const dir = dirFor(jobId);
        if (fs.existsSync(dir)) await removeUnlocked(jobId);
        fs.mkdirSync(worktrees, { recursive: true });
        await git(cachePath, ['worktree', 'add', '-q', '--detach', dir, sha]);
        const scratch = path.join(dir, '.superagent', 'swarm', jobId);
        fs.mkdirSync(scratch, { recursive: true });
        return { dir, scratch };
      }),
    head: (/** @type {string} */ dir) => gitOut(dir, ['rev-parse', 'HEAD']),
    push: async (/** @type {string} */ dir, /** @type {string} */ ref) => {
      await git(dir, ['push', '-q', '--no-verify', 'origin', `HEAD:${ref}`]);
    },
    remove: (/** @type {string} */ jobId) => serial(() => removeUnlocked(jobId)),
  };
};
