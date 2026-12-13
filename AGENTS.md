# Superswarm: Contributor Guidelines

## What This Repo Is

Superswarm is a durable, distributed swarm engine for agent workflows on
[OpenCode](https://opencode.ai) 2: a broker process, a SQLite job board,
leases with fencing, a merge queue, budgets, and worker nodes on this
machine or others. It knows no workflow of its own: a **workflow pack** says
which jobs exist and how they run.

The superagent workflow pack lives in the
[superagent](https://github.com/taylorelley/superagent) repository
(`swarm-pack/`), which is a separate install. Superswarm finds it in the
installed superagent (`swarm/workflows.js`, `docs/swarm.md`) and keeps no
copy. Read `docs/specs/2026-12-13-standalone-superswarm-design.md` before
changing the pack interface, and `docs/specs/2026-12-09-superswarm-design.md`
for the engine's original design.

Superswarm began as a fork of superagent. It no longer is one: there is no
upstream merge, and superagent's agents, skills and Claude Code plugin were
removed. Don't open PRs against `taylorelley/superagent` or
`obra/superpowers` from this tree.

## Layout

- `swarm/`: the engine. Broker, scheduler, store and schema, node daemon,
  remote nodes, git store, config, CLI. `swarm/workflows.js` defines the
  pack interface and finds packs; `swarm/pack-api.js` is what packs get,
  published on `globalThis` by `swarm/engine-api.js`.
- `plugin/`: the OpenCode plugin. `server.js` adds the `swarm-execution`
  skill and `/swarm`; `tui.js` is the sidebar panel, laid out by
  `panel.js`.
- `skills/swarm-execution/`: the one skill, and its `scripts/swarm` CLI
  wrapper.
- `docs/swarm.md`: the user guide. `docs/specs/`: designs. `docs/plans/`:
  past implementation plans.
- `tests/swarm/`: the engine, plugin and superagent pack tests; see
  `docs/testing.md`.
- `scripts/`: release and lint scripts.

## Scope

- **OpenCode only, for now.** Claude Code support is phase D of the
  standalone design.
- **The engine knows no workflow.** Nothing in `swarm/` imports anything
  outside `swarm/`, and no workflow logic lives there: job kinds, statuses
  and prompts belong to packs. `tests/swarm/boundary.test.mjs` enforces the
  imports.
- **The pack interface is a contract.** It is versioned (engine API 1).
  Keep changes to it additive; a breaking change needs a new engine API and
  a matching superagent pack ready. A superagent workflow change belongs in
  superagent, with a test here if the engine is involved.
- **Zero dependencies.** Superswarm ships no runtime dependencies: built-in
  SQLite (`node:sqlite`), Web Crypto and Node's own modules. The panel uses
  the host's OpenTUI and Solid.
- **JavaScript with JSDoc**, `// @ts-check`, Node 22.13 or later.

## Making Changes

- Run `bash tests/swarm/run-tests.sh` before opening a PR. It needs a
  superagent checkout for the pack: it clones one, or set `SUPERAGENT_DIR`
  to yours (see `docs/testing.md`).
- CI also runs ESLint, Prettier and shellcheck (`npm run lint`,
  `npm run format:check`, `bash scripts/lint-shell.sh --all`).
- Keep each PR to one change, and fill in the PR template.
- Don't bump the version by hand. Every merge to `main` is released
  automatically with a CalVer version; see `.github/RELEASING.md`.
