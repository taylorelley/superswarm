# Superswarm

**A durable, distributed swarm that runs agent workflows on
[OpenCode](https://opencode.ai).**

Superswarm runs a workflow as a **swarm run**: a broker process for your
repository keeps a durable job board, leases each job to a worker on this
machine or another one you control, and carries on through OpenCode or
broker restarts without redoing finished work. It knows no workflow of its
own. A **workflow pack** says which jobs exist, what they mean and how they
run; superswarm schedules them, keeps the records, merges the results and
enforces budgets.

The first pack is [superagent](https://github.com/taylorelley/superagent)'s:
it runs an approved superagent plan with superagent's roster, reviews every
task, merges approved work one task at a time, and finishes as a
`swarm/<run>` branch (or one stacked branch per epic for a run plan).
Superagent is a separate install, and superswarm loads the pack from the
superagent you have installed, so it always matches your superagent.

> **Status: alpha.** Superswarm runs superagent plans today, including run
> plans with epics, contracts, leads and budgets, and remote nodes. General
> workflows that are not about code (the `pipeline` pack) and Claude Code
> support are planned: see the
> [standalone design](docs/specs/2026-12-13-standalone-superswarm-design.md).

## What it does

- **Durable runs.** Every job, lease and result is in a SQLite board under
  `.superswarm/`. Kill the broker mid-run and it resumes where it was.
- **Parallel workers.** Jobs run in their own git worktrees and OpenCode
  sessions, as many at once as your settings allow, on this machine and on
  remote nodes that join over pinned TLS.
- **Safe merges.** Work merges through a per-epic queue with fencing epochs,
  so a stale worker can never overwrite newer work.
- **Budgets.** A run can have a spend cap in dollars or tokens; it pauses
  when the cap is reached.
- **Workflows as packs.** The engine schedules and records; the pack decides
  what the jobs are. Packs implement a small, versioned interface (engine
  API 1), and a run moves to a newer pack version only at a safe point.

## Installation

You need Node 22.13 or later, git 2.38 or later, and
[OpenCode](https://opencode.ai) 2.

1. Install superswarm as an OpenCode plugin. It adds the `/swarm` command,
   the `swarm-execution` skill and a Swarm section in the sidebar:

   ```bash
   opencode plugin add github:taylorelley/superswarm
   ```

2. To run superagent plans, install superagent too, if you have not
   already. It brings the agents the workers use and the workflow pack:

   ```bash
   opencode plugin add github:taylorelley/superagent
   ```

3. Start an OpenCode server for the workers (`opencode serve --port 4096`)
   and tell superswarm where it is, in `superswarm.json` at the top of your
   repository or in `~/.config/superswarm/superswarm.json`:

   ```json
   { "opencode": { "url": "http://127.0.0.1:4096" }, "verify": "npm test" }
   ```

4. Check everything with `/swarm doctor` in OpenCode, or `npx superswarm
   doctor` in a terminal. Every line should say `ok`, including the
   `workflow` line, which shows the superagent pack and where it was found.

Full setup, settings and troubleshooting: [docs/swarm.md](docs/swarm.md).

### Used superswarm before it stood alone?

Superswarm used to be a fork of superagent that replaced it. It is now a
separate plugin that works alongside superagent:

1. Install superagent (step 2 above); superswarm no longer brings its
   agents or skills.
2. Run `superswarm migrate` in each repository you used it in. It moves
   `.swarm/` to `.superswarm/` and copies the `swarm` section of
   `superagent.json` into `superswarm.json` (`--user` does your user config
   too). Until then the old section is still read, and `doctor` says so.

## Using it with superagent

Write and approve a plan with superagent as usual. When superswarm is
installed, superagent's `writing-plans` offers the swarm as an execution
option, and `subagent-driven-development` offers it for long plans. Or
start a run yourself:

```text
/swarm start docs/superagent/plans/<plan>.md
/swarm             # status of the latest run
/swarm rulings     # what the lead and the architect decided
```

The run's progress shows in the sidebar. When it is done, superagent's
`finishing-a-development-branch` takes the `swarm/<run>` branch from there.

A run plan (with `## Contracts` and `## Epics`) can only run on the swarm:
superagent's `writing-plans` describes the format.

## Remote nodes

Other machines you control can join a broker and take jobs: run
`superswarm invite` on the broker's machine, then `superswarm join` on the
node with the token. Nodes need superagent installed too, at the same
version. See [docs/swarm.md](docs/swarm.md#remote-nodes).

## What's inside

- `swarm/`: the engine (broker, scheduler, job board, node daemon, remote
  nodes, git store, CLI). `swarm/workflows.js` defines the pack interface
  and finds packs.
- `plugin/`: the OpenCode plugin (`/swarm`, the skill, the sidebar panel).
- `skills/swarm-execution/`: the skill that teaches the agent the run
  lifecycle, and a `scripts/swarm` wrapper for the CLI.
- `docs/swarm.md`: setup, commands, settings and troubleshooting.
- `docs/specs/`: the designs.

## Contributing

See [AGENTS.md](AGENTS.md) and [docs/testing.md](docs/testing.md). Changes
to the superagent workflow itself (its prompts, review loop or plan format)
belong in the [superagent](https://github.com/taylorelley/superagent)
repository, which holds the pack.

## Credits

Superswarm began as a fork of
[Superagent](https://github.com/taylorelley/superagent), itself a fork of
[Superpowers](https://github.com/obra/superpowers) by
[Jesse Vincent](https://blog.fsck.com) and
[Prime Radiant](https://primeradiant.com).

## License

MIT License. See the LICENSE file for details.
