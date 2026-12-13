// @ts-check
/**
 * Superswarm's OpenCode 2 plugin, the server part (the package's main
 * export). It adds two things, and only when the swarm is enabled
 * (`enabled` in superswarm.json, and `SUPERSWARM_DISABLE` unset):
 *
 * - the `swarm-execution` skill, so the agent knows how to hand a plan to
 *   the swarm and follow a run;
 * - the `/swarm` command, which runs the superswarm CLI for this project and
 *   hands its output to the session.
 *
 * Superswarm registers no agents: the workers are the agents of whichever
 * workflow a run uses (superagent's roster for superagent plans, installed
 * with superagent). The sidebar panel is the TUI part (`./tui.js`).
 *
 * A V2 plugin is a plain `{ id, setup }` object, so this stays
 * dependency-free. Every hook and transform body is guarded.
 */
import { loadSettings } from '../swarm/config.js';
import { discoverSkills, registerSkills } from './skills.js';
import { swarmReport } from './command.js';
import { guard, guardSync, guardHook, debug, warn } from './log.js';

export const COMMAND = {
  name: 'swarm',
  description: 'Show the superswarm run, or start, pause, resume or cancel one',
};

/**
 * `deps` is not part of OpenCode's call signature: tests pass a fake
 * `report` instead of running the CLI.
 * @param {any} ctx
 * @param {{ report?: typeof swarmReport, env?: NodeJS.ProcessEnv }} [deps]
 */
export const setup = async (ctx, deps = {}) => {
  const directory = ctx.location?.directory ?? process.cwd();
  const settings = guardSync('settings', () =>
    loadSettings({ repoRoot: directory, env: deps.env ?? process.env, warn }),
  );
  if (!settings?.swarm?.enabled) {
    debug('swarm disabled: no skill or command registered');
    return undefined;
  }
  const report = deps.report ?? swarmReport;
  const skills = discoverSkills();

  await ctx.skill.transform((/** @type {any} */ editor) =>
    guardSync('skill transform', () => registerSkills(editor, skills)),
  );

  // The command editor can only add, and adding would shadow the user's own
  // `/swarm`, so a name already taken is left alone.
  const existing = await guard(
    'command list',
    async () =>
      new Set(((await ctx.command.list())?.data ?? []).map((/** @type {any} */ c) => c.name)),
    new Set(),
  );
  if (existing?.has(COMMAND.name)) {
    warn('a /swarm command already exists; superswarm leaves it alone (use the superswarm CLI)');
  } else {
    await ctx.command.transform((/** @type {any} */ editor) =>
      guardSync('command transform', () =>
        editor.add({
          ...COMMAND,
          execute: guardHook(
            '/swarm',
            async (/** @type {any} */ { sessionID, prompt, delivery }) => {
              const text = await report(prompt?.text ?? '', { projectDir: directory });
              if (text) await ctx.session.prompt({ ...prompt, sessionID, text, delivery });
            },
          ),
        }),
      ),
    );
  }
  debug(`registered ${skills.length} skill(s) and /swarm`);
  return undefined;
};

export default { id: 'superswarm', setup };
