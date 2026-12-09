// @ts-check
/**
 * Project setup for a fresh worktree (`swarm.setup`, e.g. `npm ci`), with
 * the directories it produces cached by the contents of the lockfiles.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { runCheck } from './gate.js';

/**
 * @param {{ dir: string, setup: string | null, setupCache?: string[], keyFiles?: string[], cacheRoot: string }} o
 * @returns {Promise<{ ok: boolean, skipped?: boolean, cached?: boolean, output?: string }>}
 */
export const runSetup = async ({ dir, setup, setupCache = [], keyFiles = [], cacheRoot }) => {
  if (!setup) return { ok: true, skipped: true };
  const hash = crypto.createHash('sha256').update(setup);
  for (const file of keyFiles) {
    const full = path.join(dir, file);
    if (fs.existsSync(full)) hash.update(`\0${file}\0`).update(fs.readFileSync(full));
  }
  const entry = path.join(cacheRoot, hash.digest('hex').slice(0, 20));
  const copy = { recursive: true, verbatimSymlinks: true };

  if (setupCache.length && setupCache.every((d) => fs.existsSync(path.join(entry, d)))) {
    for (const d of setupCache) fs.cpSync(path.join(entry, d), path.join(dir, d), copy);
    return { ok: true, cached: true };
  }

  const result = await runCheck(setup, { cwd: dir });
  if (result.ok && setupCache.length && !fs.existsSync(entry)) {
    const staging = `${entry}.tmp-${process.pid}-${Date.now()}`;
    for (const d of setupCache) {
      const source = path.join(dir, d);
      if (fs.existsSync(source)) fs.cpSync(source, path.join(staging, d), copy);
    }
    try {
      if (fs.existsSync(staging)) fs.renameSync(staging, entry);
    } catch {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
  return { ok: result.ok, output: result.output };
};
