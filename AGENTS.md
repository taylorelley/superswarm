# Superswarm — Contributor Guidelines

## What This Repo Is

Superswarm is a fork of [Superagent](https://github.com/taylorelley/superagent)
that adds a swarm execution backend: a broker process, a durable job
blackboard, and worker nodes on this machine or others. The design is
`docs/specs/2026-12-09-superswarm-design.md`; read it before working on the
swarm layer.

Superagent is itself a fork of [Superpowers](https://github.com/obra/superpowers)
for OpenCode 2 and Claude Code. Superswarm keeps that whole tree so upstream
changes keep merging cleanly, with these differences:

- **OpenCode only.** Superswarm targets OpenCode 2. `claude-code/` and
  `.claude-plugin/` are inherited and kept for upstream merges, and their
  tests must stay green, but they are not supported or advertised. Swarm
  features are not added to them, and Superagent's host-parity rule does not
  apply to the swarm layer. Claude Code support may come later (the design
  covers it as an MCP-based coordinator).
- **Distribution names only.** The package, the OpenCode plugin ids
  (`superswarm`, `superswarm.tui`), the repository URLs, the update checker's
  target and the panel's brand are `superswarm`. Internal names stay
  Superagent's: the `superagent` agent, the `superagent:` skill namespace,
  `superagent.json`, `.superagent/`, `SUPERAGENT_*` variables, and file names
  such as `.opencode/plugins/superagent.js`. Renaming those would conflict on
  every upstream merge, so don't.
- Support for other harnesses (Codex, Cursor, Gemini CLI, and the rest) stays
  removed. Don't open PRs against `taylorelley/superagent` or
  `obra/superpowers` from this tree.

## Upstream Sync

`upstream` is `https://github.com/taylorelley/superagent.git`. To take upstream
changes, branch, run `git fetch upstream && git merge upstream/main`, resolve,
run every test suite, and open a PR. Merge rather than rebase, so the shared
history stays intact. Changes to inherited files should be small and local,
so these merges stay cheap. New swarm code goes under `swarm/` (engine) or
`packs/` (workflow), and its own skills. `tests/swarm/boundary.test.mjs`
keeps the engine free of workflow code.

## Layout

- `skills/` — the skills, one directory each with a `SKILL.md`, shared by both hosts
- `core/` — everything both hosts share: roster, config, presets, permissions, board, ownership, routing, council, bootstrap, tool maps, prompt extraction, panel layout
- `.opencode/plugins/superagent.js` — the OpenCode server plugin entry point
- `.opencode/lib/` — OpenCode modules (registration, skills, commands, update installer, TUI data); shims re-export what moved to `core/`
- `.opencode/prompts/` — agent prompts (both hosts read them)
- `.opencode/tui/` — the OpenCode TUI sidebar panel entry point
- `.claude-plugin/` — the Claude Code plugin manifest and marketplace
- `claude-code/` — the Claude Code hooks module (`superagent.js`) and its pure translations (`lib/`)
- `swarm/` — the swarm engine: broker, scheduler, node daemon, remote nodes, git store, CLI. It knows no workflow: `swarm/workflows.js` defines the pack interface and loads packs, and `swarm/pack-api.js` is the only engine module a pack may import
- `packs/superagent/`: the superagent workflow as a pack (run plans, transitions, merge queue, job runners, prompts). It moves to the superagent repository in phase B of `docs/specs/2026-12-13-standalone-superswarm-design.md`
- `docs/specs/` — design records, including the swarm design
- `docs/superagent.md` — the agent-team layer: roster, per-slot model routing, job board, council
- `docs/claude-code.md` — how the team lands in Claude Code, and where the hosts differ
- `tests/` — plugin and script tests; see `docs/testing.md`

## Scope

- **OpenCode only for new work.** No manifests, hooks, bootstrap shims, docs,
  or skill content for another harness. The inherited Claude Code plugin is
  maintained only as far as upstream merges require.
- **Shared logic lives in `core/`.** It must run in both hosts: no Node
  modules and no host globals (a Claude Code hooks module has no `process` or
  `fetch`; ESLint enforces this). Host I/O stays in each host's adapter, and a
  Claude Code hooks module may call the mods API only from its own file.
- **Skills stay host-neutral.** They name actions, not tools; each host's
  tool map (`core/tool-map.js`) translates.
- **Zero dependencies.** The plugin ships no runtime dependencies. This holds
  for the swarm layer too: it uses built-in SQLite (`node:sqlite`, `bun:sqlite`)
  and Web Crypto, not npm packages. A skill may
  shell out to a tool the user may already have (a forge CLI, `gh-stack`) only
  if it detects the tool at runtime and works fully without it, as
  `finishing-a-development-branch` and `using-stacked-prs` do.
- **General-purpose.** Skills and configuration for a specific project, team,
  domain, or third-party service belong in a separate plugin.

## Making Changes

- Use `superagent:writing-skills` when creating or editing a skill.
- Run the plugin tests before opening a PR: `bash tests/opencode/run-tests.sh`
  and `bash tests/claude-code/run-tests.sh`, plus the suite for whatever else
  you touched (see `docs/testing.md`).
  CI also runs ESLint, Prettier, and shellcheck (`npm run lint`,
  `npm run format:check`, `bash scripts/lint-shell.sh --all`).
- Keep each PR to one change, and fill in the PR template.
- Don't bump the version by hand. Every merge to `main` is released
  automatically with a CalVer version; see `.github/RELEASING.md`.
