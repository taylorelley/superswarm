import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, gitOut } from '../../../swarm/git.js';

export const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));

export const writeFile = (dir, rel, text) => {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

export const commitAll = async (dir, message) => {
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '--allow-empty', '-m', message]);
  return gitOut(dir, ['rev-parse', 'HEAD']);
};

export const makeRepo = async () => {
  const dir = tmpDir('swarm-repo');
  await git(dir, ['init', '-q', '-b', 'main']);
  writeFile(dir, 'README.md', 'hello\n');
  await commitAll(dir, 'init');
  return dir;
};
