// @ts-check
/**
 * The exchange repo: a bare clone under `.swarm/` that holds every swarm
 * ref. Nodes fetch from and push to it; the user's own repository is only
 * ever written by `syncBack`, and only the `swarm/<run>` branch.
 */
import fs from 'node:fs';
import path from 'node:path';
import { git, gitOut } from './git.js';

export const runBranch = (/** @type {string} */ runId) => `swarm/${runId}`;
export const epicBranch = (/** @type {string} */ runId, /** @type {string} */ slug) =>
  `swarm-epic/${runId}/${slug}`;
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
 * Create the run branch and the epic branch at the base commit.
 * @param {{ exchange: string, runId: string, baseSha: string, epicSlug: string }} o
 */
export const createRunRefs = async ({ exchange, runId, baseSha, epicSlug }) => {
  await git(exchange, ['update-ref', `refs/heads/${runBranch(runId)}`, baseSha, '']);
  await git(exchange, ['update-ref', `refs/heads/${epicBranch(runId, epicSlug)}`, baseSha, '']);
};

/** Move `ref` from `oldSha` to `newSha`; false if it no longer points at `oldSha`. */
export const casRef = async (
  /** @type {string} */ exchange,
  /** @type {string} */ ref,
  /** @type {string} */ newSha,
  /** @type {string} */ oldSha,
) => (await git(exchange, ['update-ref', ref, newSha, oldSha], { allowFail: true })).code === 0;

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
