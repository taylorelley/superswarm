// @ts-check
/**
 * A node's view of a repository: one partial-clone cache of the exchange
 * repo, and one worktree per job. The local node reaches the exchange over
 * file://; a remote node over HTTPS, with `gitConfig` (its credential
 * header and the broker's certificate) set for every git call and kept in
 * a private file the cache's config includes, so git commands an agent
 * runs in a worktree can fetch missing objects too. The values never go
 * on a command line. `gitEnv` adds variables to the node's own git
 * calls (a remote node points GIT_SSL_CAINFO, which outranks the config, at
 * the broker's certificate). A remote node pushes each result to its own
 * job's URL (`pushUrl`), which the broker checks against the lease; a push
 * the broker could not be reached for is retried for up to `pushRetryMs`
 * (a 4xx answer, such as a lost lease, is final).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { git, gitOut } from '../git.js';

export const repoKeyFor = (/** @type {string} */ originUrl) =>
  crypto.createHash('sha256').update(originUrl).digest('hex').slice(0, 16);

const EXCLUDE_LINE = '/.superagent/swarm/';
const CREDENTIALS_FILE = 'superswarm-credentials.config';

/** A git config value, quoted. @param {string} v */
const quote = (v) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/**
 * `section.sub.section.name` entries as git config file text.
 * @param {[string, string][]} entries
 */
export const configText = (entries) =>
  entries
    .map(([key, value]) => {
      const first = key.indexOf('.');
      const last = key.lastIndexOf('.');
      const section = key.slice(0, first);
      const sub = first === last ? null : key.slice(first + 1, last);
      const head = sub === null ? `[${section}]` : `[${section} ${quote(sub)}]`;
      return `${head}\n\t${key.slice(last + 1)} = ${quote(value)}\n`;
    })
    .join('');

/**
 * @param {{ home: string, originUrl: string, repoKey: string, gitConfig?: [string, string][], gitEnv?: Record<string, string>, pushUrl?: (ref: string) => string, pushRef?: (ref: string) => string, pushRetryMs?: number, retryDelaysMs?: number[] }} o
 */
export const createWorkspace = ({
  home,
  originUrl,
  repoKey,
  gitConfig = [],
  gitEnv = {},
  pushUrl,
  pushRef = (ref) => ref,
  pushRetryMs = 0,
  retryDelaysMs = [1000, 2000, 5000, 10_000, 30_000],
}) => {
  const cachePath = path.join(home, 'cache', `${repoKey}.git`);
  const worktrees = path.join(home, 'worktrees');
  /** @type {Record<string, string>} */
  const env = {
    ...gitEnv,
    ...(gitConfig.length
      ? {
          GIT_CONFIG_COUNT: String(gitConfig.length),
          ...Object.fromEntries(
            gitConfig.flatMap(([k, v], i) => [
              [`GIT_CONFIG_KEY_${i}`, k],
              [`GIT_CONFIG_VALUE_${i}`, v],
            ]),
          ),
        }
      : {}),
  };
  /** git with this workspace's config. @param {string} cwd @param {string[]} args @param {{ allowFail?: boolean, signal?: AbortSignal, timeoutMs?: number }} [o] */
  const g = (cwd, args, o = {}) => git(cwd, args, { ...o, env });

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
        await g(path.dirname(cachePath), [
          'clone',
          '-q',
          '--bare',
          '--filter=blob:none',
          '--no-tags',
          originUrl,
          cachePath,
        ]);
      }
      if (gitConfig.length) {
        // Written private from the start (mode on create, then an atomic rename).
        const file = path.join(cachePath, CREDENTIALS_FILE);
        fs.rmSync(`${file}.tmp`, { force: true });
        fs.writeFileSync(`${file}.tmp`, configText(gitConfig), { mode: 0o600 });
        fs.renameSync(`${file}.tmp`, file);
        const included = (
          await git(cachePath, ['config', '--get-all', 'include.path'], { allowFail: true })
        ).stdout.split('\n');
        if (!included.includes(CREDENTIALS_FILE))
          await git(cachePath, ['config', '--add', 'include.path', CREDENTIALS_FILE]);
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
    await g(cachePath, ['worktree', 'remove', '--force', dir], { allowFail: true });
    fs.rmSync(dir, { recursive: true, force: true });
    await git(cachePath, ['worktree', 'prune'], { allowFail: true });
  };

  return {
    cachePath,
    /** @param {string} jobId @param {string} sha */
    prepare: (jobId, sha) =>
      serial(async () => {
        await ensureCache();
        await g(cachePath, ['fetch', '-q', '--no-tags', 'origin', sha]);
        const dir = dirFor(jobId);
        if (fs.existsSync(dir)) await removeUnlocked(jobId);
        fs.mkdirSync(worktrees, { recursive: true });
        await g(cachePath, ['worktree', 'add', '-q', '--detach', dir, sha]);
        const scratch = path.join(dir, '.superagent', 'swarm', jobId);
        fs.mkdirSync(scratch, { recursive: true });
        return { dir, scratch };
      }),
    head: (/** @type {string} */ dir) => gitOut(dir, ['rev-parse', 'HEAD']),
    /**
     * Push HEAD to the job's ref. A job that was lost or stopped (`signal`,
     * unless its reason is 'deadline': that job's result is still wanted)
     * stops retrying at once; retries also end with the `pushRetryMs` budget,
     * which bounds a hung attempt too.
     * @param {string} dir @param {string} ref @param {{ signal?: AbortSignal }} [opts]
     */
    push: async (dir, ref, { signal } = {}) => {
      const end = Date.now() + pushRetryMs;
      const cancelled = () => Boolean(signal?.aborted && signal.reason !== 'deadline');
      // Only a lost or stopped job interrupts git itself.
      const attempt = new AbortController();
      const onAbort = () => {
        if (cancelled()) attempt.abort();
      };
      signal?.addEventListener('abort', onAbort);
      try {
        for (let i = 0; ; i += 1) {
          try {
            await g(
              dir,
              [
                'push',
                '-q',
                '--no-verify',
                pushUrl ? pushUrl(ref) : 'origin',
                `HEAD:${pushRef(ref)}`,
              ],
              {
                signal: attempt.signal,
                ...(pushRetryMs > 0 ? { timeoutMs: Math.max(1000, end - Date.now()) } : {}),
              },
            );
            return;
          } catch (error) {
            const refused = /returned error: 4\d\d/.test(/** @type {any} */ (error)?.stderr ?? '');
            if (refused || cancelled() || Date.now() >= end) throw error;
            await new Promise((resolve) => {
              const timer = setTimeout(
                done,
                Math.min(retryDelaysMs[Math.min(i, retryDelaysMs.length - 1)], end - Date.now()),
              );
              function done() {
                clearTimeout(timer);
                attempt.signal.removeEventListener('abort', done);
                resolve(undefined);
              }
              attempt.signal.addEventListener('abort', done);
            });
            if (cancelled() || Date.now() >= end) throw error;
          }
        }
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
    },
    remove: (/** @type {string} */ jobId) => serial(() => removeUnlocked(jobId)),
  };
};
