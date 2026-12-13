// @ts-check
/**
 * The exchange repo: a bare clone under `.superswarm/` that holds every swarm
 * ref. Nodes fetch from and push to it; the user's own repository is only
 * ever written by `syncBack`, and only the `swarm/<run>` branch.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { git, gitOut } from './git.js';

export const runBranch = (/** @type {string} */ runId) => `swarm/${runId}`;
export const epicBranch = (/** @type {string} */ runId, /** @type {string} */ slug) =>
  `swarm-epic/${runId}/${slug}`;
/** A run's stacked-PR layer: one branch per integrated epic, in integration order. */
export const stackBranch = (
  /** @type {string} */ runId,
  /** @type {number} */ index,
  /** @type {string} */ slug,
) => `swarm-stack/${runId}/${String(index).padStart(2, '0')}-${slug}`;
export const jobRef = (
  /** @type {string} */ runId,
  /** @type {string} */ jobId,
  /** @type {number} */ epoch,
) => `refs/swarm/${runId}/j/${jobId}/${epoch}`;

export const exchangePath = (/** @type {string} */ swarmDir) => path.join(swarmDir, 'exchange.git');

/**
 * Create the exchange repo if it does not exist yet.
 * @param {{ repoRoot: string, swarmDir: string }} o
 */
export const ensureExchange = async ({ repoRoot, swarmDir }) => {
  const dir = exchangePath(swarmDir);
  if (!fs.existsSync(path.join(dir, 'HEAD'))) {
    fs.mkdirSync(swarmDir, { recursive: true });
    await git(swarmDir, ['clone', '-q', '--bare', '--local', '--no-tags', repoRoot, dir]);
    for (const [key, value] of [
      ['uploadpack.allowFilter', 'true'],
      ['uploadpack.allowAnySHA1InWant', 'true'],
      ['gc.auto', '0'],
    ]) {
      await git(dir, ['config', key, value]);
    }
  }
  return dir;
};

/**
 * Bring the user's current HEAD into the exchange repo for a new run.
 * @param {{ exchange: string, repoRoot: string, runId: string }} o
 */
export const fetchBase = async ({ exchange, repoRoot, runId }) => {
  const ref = `refs/swarm/${runId}/base`;
  await git(exchange, ['fetch', '-q', '--no-tags', repoRoot, `+HEAD:${ref}`]);
  return gitOut(exchange, ['rev-parse', ref]);
};

/**
 * Create the run branch at `runSha` (the base, or the commit adding the
 * run's contracts) and, for a flat run, its one epic branch. Epic branches
 * of a run plan are created when the merge queue first needs them.
 * @param {{ exchange: string, runId: string, baseSha: string, runSha?: string, epicSlug?: string | null }} o
 */
export const createRunRefs = async ({
  exchange,
  runId,
  baseSha,
  runSha = baseSha,
  epicSlug = null,
}) => {
  await git(exchange, ['update-ref', `refs/heads/${runBranch(runId)}`, runSha, '']);
  if (epicSlug) {
    await git(exchange, ['update-ref', `refs/heads/${epicBranch(runId, epicSlug)}`, runSha, '']);
  }
};

/**
 * Create `ref` at `sha` unless it exists. Returns its current value.
 * @param {string} exchange @param {string} ref @param {string} sha
 */
export const ensureRef = async (exchange, ref, sha) => {
  const current = await git(exchange, ['rev-parse', '-q', '--verify', ref], { allowFail: true });
  if (current.code === 0) return current.stdout.trim();
  await git(exchange, ['update-ref', ref, sha, '']);
  return sha;
};

/**
 * Commit `files` on top of `parent` in a bare repository, without a
 * worktree: a throwaway index, `hash-object`, `write-tree`, `commit-tree`.
 * Returns the new commit; no ref moves.
 * @param {{ repo: string, parent: string, files: { path: string, content: string }[], message: string }} o
 */
export const commitFiles = async ({ repo, parent, files, message }) => {
  const index = path.join(os.tmpdir(), `superswarm-index-${crypto.randomBytes(6).toString('hex')}`);
  const env = { GIT_INDEX_FILE: index };
  try {
    await git(repo, ['read-tree', parent], { env });
    for (const f of files) {
      const blob = (
        await git(repo, ['hash-object', '-w', '--stdin'], { input: f.content })
      ).stdout.trim();
      await git(repo, ['update-index', '--add', '--cacheinfo', `100644,${blob},${f.path}`], {
        env,
      });
    }
    const tree = (await git(repo, ['write-tree'], { env })).stdout.trim();
    return (await git(repo, ['commit-tree', tree, '-p', parent, '-m', message])).stdout.trim();
  } finally {
    fs.rmSync(index, { force: true });
  }
};

/** Move `ref` from `oldSha` to `newSha`; false if it no longer points at `oldSha`. */
export const casRef = async (
  /** @type {string} */ exchange,
  /** @type {string} */ ref,
  /** @type {string} */ newSha,
  /** @type {string} */ oldSha,
) => (await git(exchange, ['update-ref', ref, newSha, oldSha], { allowFail: true })).code === 0;

/**
 * Move every ref in `updates` in one `update-ref --stdin` transaction: all
 * move or none do. `oldSha` null means the ref must not exist yet. False if
 * any ref no longer holds its `oldSha`.
 * @param {string} exchange
 * @param {{ ref: string, newSha: string, oldSha: string | null }[]} updates
 */
export const casRefs = async (exchange, updates) => {
  const lines = ['start\n'];
  for (const u of updates) {
    lines.push(
      u.oldSha === null
        ? `create ${u.ref} ${u.newSha}\n`
        : `update ${u.ref} ${u.newSha} ${u.oldSha}\n`,
    );
  }
  lines.push('prepare\n', 'commit\n');
  const input = lines.join('');
  return (await git(exchange, ['update-ref', '--stdin'], { input, allowFail: true })).code === 0;
};

/**
 * Copy the run branch into the user's repository.
 * @param {{ repoRoot: string, exchange: string, runId: string }} o
 */
export const syncBack = async ({ repoRoot, exchange, runId }) => {
  const branch = runBranch(runId);
  await git(repoRoot, [
    'fetch',
    '-q',
    '--no-tags',
    exchange,
    `+refs/heads/${branch}:refs/heads/${branch}`,
  ]);
};

/**
 * Point each stack branch at its layer's commit in the exchange repo, then
 * copy them into the user's repository.
 * @param {{ repoRoot: string, exchange: string, runId: string, layers: { branch: string, sha: string }[] }} o
 */
export const publishStack = async ({ repoRoot, exchange, runId, layers }) => {
  for (const layer of layers) {
    await git(exchange, ['update-ref', `refs/heads/${layer.branch}`, layer.sha]);
  }
  await git(repoRoot, [
    'fetch',
    '-q',
    '--no-tags',
    exchange,
    `+refs/heads/swarm-stack/${runId}/*:refs/heads/swarm-stack/${runId}/*`,
  ]);
};
