// @ts-check
/** Run git. The only place swarm code spawns it. */
import { execFile } from 'node:child_process';

export class GitError extends Error {
  /**
   * @param {string[]} args
   * @param {number} code
   * @param {string} stderr
   */
  constructor(args, code, stderr) {
    const tail = stderr.trim().split('\n').slice(-5).join('\n');
    super(`git ${args.join(' ')} failed (${code}): ${tail}`);
    this.args = args;
    this.code = code;
    this.stderr = stderr;
  }
}

const IDENTITY = ['-c', 'user.name=superswarm', '-c', 'user.email=superswarm@localhost'];

/**
 * @param {string} cwd
 * @param {string[]} args
 * @param {{ allowFail?: boolean, input?: string, env?: Record<string, string>, signal?: AbortSignal, timeoutMs?: number }} [opts]
 * @returns {Promise<{ stdout: string, stderr: string, code: number }>}
 */
export const git = (cwd, args, { allowFail = false, input, env, signal, timeoutMs } = {}) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      [...IDENTITY, ...args],
      {
        cwd,
        maxBuffer: 256 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
        ...(signal ? { signal } : {}),
        ...(timeoutMs ? { timeout: timeoutMs, killSignal: 'SIGKILL' } : {}),
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        if (error && !allowFail) reject(new GitError(args, code, String(stderr)));
        else resolve({ stdout: String(stdout), stderr: String(stderr), code });
      },
    );
    if (input !== undefined) child.stdin?.end(input);
  });

/** Trimmed stdout of a git command that must succeed. */
export const gitOut = async (/** @type {string} */ cwd, /** @type {string[]} */ args) =>
  (await git(cwd, args)).stdout.trim();

/** Whether `ancestor` is reachable from `descendant`. */
export const isAncestor = async (
  /** @type {string} */ cwd,
  /** @type {string} */ ancestor,
  /** @type {string} */ descendant,
) =>
  (await git(cwd, ['merge-base', '--is-ancestor', ancestor, descendant], { allowFail: true }))
    .code === 0;
