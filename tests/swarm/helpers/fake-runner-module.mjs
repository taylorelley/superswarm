/**
 * A runner module for end-to-end tests (`swarm.runner` points here).
 * Implementers create each `- Create: \`path\`` file from their brief and
 * commit; a brief line `FAKE: stray-once` makes the first attempt also
 * write `stray.txt`, which the gate retry then removes, and `FAKE: block`
 * makes the implementer report BLOCKED. The lead (oracle) plans an epic as
 * two tasks inside its first write path, and rules on an escalation by
 * dropping the brief's FAKE lines. Reviewers approve.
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

/** @param {string} prompt */
const briefOf = (prompt) => {
  const briefPath = prompt.match(/brief(?: first)?: (\S+?\.md)/)?.[1];
  return briefPath && fs.existsSync(briefPath) ? fs.readFileSync(briefPath, 'utf8') : '';
};

/** Two tasks inside the epic's first write path, the second after the first. */
const leadPlan = (prompt) => {
  const epic = fs.readFileSync(prompt.match(/run: (\S+epic\.md)/)[1], 'utf8');
  const slug = epic.match(/^# Epic ([^:]+):/m)[1];
  const glob = epic.match(/## Paths this epic may write\n\n- `([^`]+)`/)[1];
  const dir = glob.replace(/\/?\*\*.*$/, '');
  const file = (name) => (dir ? `${dir}/${name}` : name);
  return [
    'The plan.',
    '<<<SWARM-PLAN',
    `# ${slug} plan`,
    '',
    '## Task Order & Dependencies',
    '',
    '| Task | Agent | Depends on |',
    '|---|---|---|',
    '| 1 | implementer | — |',
    '| 2 | implementer | 1 |',
    '',
    `### Task 1: ${slug} first`,
    '',
    `- Create: \`${file('first.js')}\``,
    '',
    `### Task 2: ${slug} second`,
    '',
    `- Create: \`${file('second.js')}\``,
    'SWARM-PLAN>>>',
  ].join('\n');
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
      if (agent.includes('oracle') && prompt.includes('<<<SWARM-PLAN')) {
        text = leadPlan(prompt);
      } else if (agent.includes('oracle') && prompt.includes('escalation packet')) {
        const packet = JSON.parse(fs.readFileSync(prompt.match(/as JSON: (\S+\.json)/)[1], 'utf8'));
        const brief = packet.brief.replace(/^FAKE: .*\n?/gm, '');
        text = `Dropping the marker.\n<<<SWARM-DECISION\n${JSON.stringify({
          decision: 'revise_task',
          brief,
          ruling: 'the brief told the implementer to stop; the revised brief does not',
        })}\nSWARM-DECISION>>>`;
      } else if (agent.includes('implementer') && /^FAKE: block$/m.test(briefOf(prompt))) {
        const reportPath = prompt.match(/full report to (\S+?\.md)/)?.[1];
        if (reportPath)
          fs.writeFileSync(reportPath, '**Status:** BLOCKED\nThe brief says to stop.\n');
        text = '**Status:** BLOCKED';
      } else if (agent.includes('implementer')) {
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
