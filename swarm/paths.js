// @ts-check
/** Where swarm state lives. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The package root (the directory holding package.json). */
export const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** This superswarm's version, from package.json. */
export const packageVersion = () =>
  JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version;

/** The per-repository state directory. @param {string} repoRoot */
export const swarmDirFor = (repoRoot) => path.join(repoRoot, '.swarm');

/** Create `.swarm/`, ignored by git as a whole. @param {string} repoRoot */
export const ensureSwarmDir = (repoRoot) => {
  const dir = swarmDirFor(repoRoot);
  fs.mkdirSync(dir, { recursive: true });
  const ignore = path.join(dir, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
  return dir;
};

/**
 * Where node caches and worktrees live: `swarm.home`, else
 * $SUPERSWARM_HOME, else ~/.superswarm.
 * @param {{ home?: string | null }} swarm @param {Record<string, string | undefined>} [env]
 */
export const homeDir = (swarm, env = process.env) =>
  swarm.home || env.SUPERSWARM_HOME || path.join(os.homedir(), '.superswarm');
