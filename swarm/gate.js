// @ts-check
/**
 * Deterministic gates: the scope guard over a task's commits, and the
 * check commands (`verify`) run against a tree. No LLM is involved.
 */
import { spawn } from 'node:child_process';
import { git } from './git.js';
import { globMatches } from './globs.js';

export const ALWAYS_PROTECTED = ['.superswarm/**', '.swarm/**', '.superagent/**'];

/**
 * Parse `git diff --raw -z` output.
 * @param {string} raw
 * @returns {{ oldMode: string, newMode: string, status: string, paths: string[] }[]}
 */
export const parseRawDiff = (raw) => {
  const parts = raw.split('\0');
  const out = [];
  for (let i = 0; i < parts.length; i += 1) {
    const meta = parts[i];
    if (!meta.startsWith(':')) continue;
    const [oldMode, newMode, , , status] = meta.slice(1).split(' ');
    const two = status.startsWith('R') || status.startsWith('C');
    const paths = two ? [parts[i + 1], parts[i + 2]] : [parts[i + 1]];
    i += two ? 2 : 1;
    out.push({ oldMode, newMode, status, paths });
  }
  return out;
};

/**
 * Check that the commits in `base..head` stay inside `writeGlobs`.
 * @param {{ cwd: string, base: string, head: string, writeGlobs: string[], protectedGlobs?: string[], maxChangedFiles?: number }} o
 */
export const scopeGuard = async ({
  cwd,
  base,
  head,
  writeGlobs,
  protectedGlobs = [],
  maxChangedFiles = 100,
}) => {
  /** @type {string[]} */
  const violations = [];
  const merges = (await git(cwd, ['rev-list', '--merges', `${base}..${head}`])).stdout.trim();
  if (merges) {
    violations.push(
      `merge commits are not allowed in a task's range: ${merges.split('\n').join(', ')}`,
    );
  }
  const raw = (await git(cwd, ['diff', '--raw', '-z', '-M', '--no-abbrev', base, head])).stdout;
  const entries = parseRawDiff(raw);
  const files = [...new Set(entries.flatMap((e) => e.paths))];
  if (files.length > maxChangedFiles) {
    violations.push(`${files.length} files changed; the limit is ${maxChangedFiles}`);
  }
  const protectedAll = [...ALWAYS_PROTECTED, ...protectedGlobs];
  for (const entry of entries) {
    if (entry.oldMode === '160000' || entry.newMode === '160000') {
      violations.push(`submodule change: ${entry.paths.join(' -> ')}`);
    }
    for (const p of entry.paths) {
      if (protectedAll.some((g) => globMatches(g, p))) violations.push(`protected path: ${p}`);
      else if (!writeGlobs.some((g) => globMatches(g, p))) {
        violations.push(`outside this task's Files: ${p}`);
      }
    }
  }
  return { ok: violations.length === 0, violations: [...new Set(violations)], files };
};

/**
 * Run a shell command, keeping the tail of its output.
 * @param {string} command
 * @param {{ cwd: string, timeoutMs?: number, tailLines?: number }} o
 * @returns {Promise<{ ok: boolean, code: number, output: string, timedOut: boolean }>}
 */
export const runCheck = (command, { cwd, timeoutMs = 20 * 60000, tailLines = 100 }) =>
  new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      detached: process.platform !== 'win32',
      env: { ...process.env, CI: '1' },
    });
    let out = '';
    const keep = (/** @type {Buffer} */ chunk) => {
      out += chunk.toString();
      if (out.length > 1_000_000) out = out.slice(-500_000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, timeoutMs);
    const finish = (/** @type {number} */ code) => {
      clearTimeout(timer);
      const output = out.replace(/\n$/, '').split('\n').slice(-tailLines).join('\n');
      resolve({ ok: code === 0 && !timedOut, code, output, timedOut });
    };
    child.on('error', (error) => {
      out += `\n${error.message}`;
      finish(-1);
    });
    child.on('close', (code) => finish(code ?? -1));
  });

/**
 * Run a check, and once more if it failed without timing out.
 * @param {string} command
 * @param {{ cwd: string, timeoutMs?: number, tailLines?: number }} opts
 */
export const runCheckTwice = async (command, opts) => {
  const first = await runCheck(command, opts);
  if (first.ok || first.timedOut) return { ...first, flaky: false };
  const second = await runCheck(command, opts);
  return { ...second, flaky: second.ok };
};
