/**
 * A runner module for end-to-end tests (`swarm.runner` points here).
 * Implementers create each `- Create: \`path\`` file from their brief and
 * commit; a brief line `FAKE: stray-once` makes the first attempt also
 * write `stray.txt`, which the gate retry then removes. Reviewers approve.
 * FAKE_RUNNER_DELAY_MS slows each turn; FAKE_RUNNER_LOG gets one JSON line
 * per turn start and end.
 */
import fs from 'node:fs';
import path from 'node:path';
import { git } from '../../../swarm/git.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const record = (event) => {
  if (process.env.FAKE_RUNNER_LOG) {
    fs.appendFileSync(
      process.env.FAKE_RUNNER_LOG,
      `${JSON.stringify({ t: Date.now(), ...event })}\n`,
    );
  }
};

const commitAll = async (dir, message) => {
  await git(dir, ['add', '-A', '--', '.', ':!.superagent']);
  await git(dir, ['commit', '-q', '--allow-empty', '-m', message]);
};

export const createRunner = () => {
  let sessions = 0;
  return {
    run: async ({ agent, directory, prompt, sessionID, signal }) => {
      const id = sessionID ?? `ses_e2e_${++sessions}`;
      const n = Number(prompt.match(/task (\d+)/)?.[1] ?? 0);
      record({ event: 'start', agent, n, directory });
      await sleep(Number(process.env.FAKE_RUNNER_DELAY_MS ?? 0));
      if (signal?.aborted) throw new Error('aborted');
      let text;
      if (agent.includes('implementer')) {
        const stray = prompt.match(/outside this task's Files: (\S+)/g);
        if (stray) {
          for (const line of stray) {
            fs.rmSync(path.join(directory, line.split(': ')[1]), { force: true });
          }
          await commitAll(directory, 'remove stray files');
        } else {
          const briefPath = prompt.match(/brief(?: first)?: (\S+?\.md)/)?.[1];
          const brief = briefPath ? fs.readFileSync(briefPath, 'utf8') : '';
          for (const [, rel] of brief.matchAll(/^- Create: `([^`]+)`/gm)) {
            const file = path.join(directory, rel);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.appendFileSync(file, `// written for task ${n}\n`);
          }
          const scratch = path.dirname(briefPath ?? directory);
          const marker = path.join(scratch, 'stray-done');
          if (/^FAKE: stray-once$/m.test(brief) && !fs.existsSync(marker)) {
            fs.writeFileSync(path.join(directory, 'stray.txt'), 'oops\n');
            fs.writeFileSync(marker, '');
          }
          await commitAll(directory, `task ${n}`);
        }
        const reportPath = prompt.match(/full report to (\S+?\.md)/)?.[1];
        if (reportPath) fs.writeFileSync(reportPath, `**Status:** DONE\nTask ${n} done.\n`);
        text = '**Status:** DONE';
      } else {
        text = 'Checked.\nSWARM-VERDICT: approve';
      }
      record({ event: 'end', agent, n });
      return {
        sessionID: id,
        text,
        outcome: 'succeeded',
        costUsd: 0.001,
        inputTokens: 1,
        outputTokens: 1,
        model: 'fake/e2e',
      };
    },
    interrupt: async () => {},
  };
};
