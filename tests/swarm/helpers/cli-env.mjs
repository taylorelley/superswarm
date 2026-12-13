/** A throwaway repository wired to the fake runner, and a way to run the CLI in it. */
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, writeFile, commitAll, tmpDir } from './git-fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const CLI = path.resolve(here, '../../../swarm/cli.js');
export const FAKE_RUNNER = path.join(here, 'fake-runner-module.mjs');

/** @param {{ plan: string, swarm?: object, env?: object, files?: Record<string, string> }} o */
export const cliRepo = async ({ plan, swarm = {}, env = {}, files = {} }) => {
  const repo = await makeRepo();
  writeFile(repo, 'docs/plan.md', plan);
  for (const [rel, text] of Object.entries(files)) writeFile(repo, rel, text);
  writeFile(
    repo,
    'superswarm.json',
    JSON.stringify({ runner: FAKE_RUNNER, maxAgentJobs: 4, ...swarm }, null, 2),
  );
  await commitAll(repo, 'plan and config');
  const fullEnv = {
    ...process.env,
    OPENCODE_CONFIG_DIR: tmpDir('swarm-occfg'),
    SUPERSWARM_CONFIG_DIR: tmpDir('swarm-cfg'),
    SUPERSWARM_HOME: tmpDir('swarm-home'),
    ...env,
  };
  /** @param {string[]} args @returns {Promise<{ code: number, stdout: string, stderr: string }>} */
  const cli = (args) =>
    new Promise((resolve) => {
      execFile(
        process.execPath,
        [CLI, ...args],
        { cwd: repo, env: fullEnv },
        (error, stdout, stderr) =>
          resolve({
            code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
            stdout,
            stderr,
          }),
      );
    });
  return { repo, cli, env: fullEnv };
};
