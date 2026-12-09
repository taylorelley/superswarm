# Superswarm

Superswarm runs an approved superagent plan as a **durable swarm run**: a
broker process for the repository leases each task to a worker, which
implements it in its own git worktree with its own OpenCode session. Every
task is reviewed, approved work merges one task at a time onto a run branch,
and the run carries on through OpenCode or broker restarts. The result is a
branch, `swarm/<run>`, in your repository.

Status: **phase 1**. One machine (the built-in local node), OpenCode only, a
plan runs as one epic. Remote nodes, epics, budgets and a panel section are
later phases (see the design spec, `docs/specs/2026-12-09-superswarm-design.md`).
Claude Code is not supported.

## Requirements

- Node 22.13 or later on `PATH` (the broker uses `node:sqlite`).
- git 2.38 or later.
- A running OpenCode server with superswarm installed as its plugin, so the
  superagent roster (`implementer`, `task-reviewer`, …) exists there.

`superswarm doctor` (or `/swarm doctor` in OpenCode) checks all of these.

## Setup

1. Start an OpenCode server for your projects, for example
   `opencode serve --port 4096`.
2. Tell superswarm where it is, in `.opencode/superagent.json` (project) or
   `~/.config/opencode/superagent.json` (user):

   ```json
   {
     "swarm": {
       "opencode": { "url": "http://127.0.0.1:4096" },
       "verify": "npm test",
       "setup": "npm ci",
       "setupCache": ["node_modules"]
     }
   }
   ```

   If the server needs auth, add it as headers:
   `"opencode": { "url": "…", "headers": { "authorization": "Basic …" } }`.
3. Run `superswarm doctor`.

## Running a plan

Write and approve a plan with `superagent:writing-plans`, commit it, then:

```bash
superswarm start docs/superagent/plans/<plan>.md
superswarm status
superswarm wait --timeout 3600
```

In OpenCode, `/swarm start <plan>` and `/swarm` do the same, and the
`swarm-execution` skill teaches the agent the lifecycle. The skill ships the
CLI as `skills/swarm-execution/scripts/swarm`; `npx superswarm` works too
once the package is installed.

| Command | What it does |
|---|---|
| `start <plan.md>` | Start a run from your last commit. Starts the broker if needed. |
| `status [--json] [--all]` | The latest run (or all): each task's state, running jobs, escalations. |
| `wait [run] [--timeout s]` | Block until the run is done (exit 0), paused, failed or cancelled (exit 1). |
| `pause` / `resume` / `cancel [run]` | Stop leasing new jobs / start again / abandon the run. Merged work stays on the run branch. |
| `retry <task-or-epic-id>` | Run an escalated task again from scratch, or an escalated epic from its final review. |
| `sync [run]` | Copy the run branch into your repository now, finished or not. |
| `stop` | Stop the broker. Unfinished runs resume when it next starts. |
| `doctor` | Check what a run needs. |

`run` defaults to the latest run.

## What happens in a run

For every task, in dependency order and critical path first:

1. **Implement.** A worker gets the task's brief, a worktree at the task's
   fork point (the epic tip when it was leased), and the task's write globs
   (its `Files:` list). The agent commits; nothing else touches the tree.
2. **Gate.** Deterministic checks on the agent's commits: no file outside the
   task's `Files:`, nothing under `.swarm/`, `.superagent/` or
   `swarm.protected` (default `.github/**`), no merge commits, at most
   `swarm.maxChangedFiles` files; then the task's `**Verify:**` command and
   `swarm.verify`. A failure goes back to the same session up to
   `swarm.gateRetries` times.
3. **Review.** A `task-reviewer` reads the commits and ends with
   `SWARM-VERDICT: approve` or `changes`.
4. **Fix rounds,** superagent's policy: rounds 1–3 resume the implementer's
   session, rounds 4–5 go to a fresh `implementer-deep`, then the task
   escalates. Re-reviews go to `re-reviewer`.
5. **Merge.** Approved tasks merge one at a time onto the epic branch with
   `--no-ff`; the merged tree is checked again before the branch moves.
   A conflict escalates the task: the plan's file lists were wrong.

Two tasks whose write globs overlap are never in flight together: the
second waits until the first has merged.

When every task has merged, a `code-reviewer` reviews the whole branch; one
final fix round follows if it asks for changes. Then the epic merges into
`swarm/<run>`, which is fetched into your repository. Your checkout and
branches are never touched.

A run pauses itself when only escalations are left; `status` names each one
and the `retry` command for it.

## Where state lives

| Path | What |
|---|---|
| `.swarm/swarm.db` | The blackboard (SQLite). Only the broker writes it. |
| `.swarm/exchange.git` | A bare clone holding every swarm ref. |
| `.swarm/integration/` | Merge-queue worktrees. |
| `.swarm/broker.json`, `broker.lock`, `broker.log` | The running broker's port and token (mode 0600), its pid, its log. |
| `~/.superswarm/` (`swarm.home`, `$SUPERSWARM_HOME`) | The node's partial-clone cache, job worktrees and setup cache. |

`.swarm/` ignores itself. Delete it to forget every run (stop the broker
first).

## Settings

All under `swarm` in `superagent.json`:

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Offer `/swarm` and the skill (off under the `solo` preset). |
| `verify` | `null` | Check run on every task and merged tree. |
| `setup` | `null` | Run in each fresh worktree before checks, e.g. `npm ci`. |
| `setupCache` | `[]` | Directories `setup` produces, reused across worktrees, keyed by `setupKeyFiles`. |
| `protected` | `[".github/**"]` | Paths no task may change. |
| `maxChangedFiles` | `100` | Scope limit per task. |
| `maxAgentJobs` | `4` | Concurrent agent jobs on this machine. |
| `maxVerify` | half the cores | Concurrent check commands. |
| `gateRetries` | `2` | In-session retries after a failed gate. |
| `deadlines` | `IMPLEMENT`/`FIX` 45, reviews 15, final review 30 | Minutes per job. A write job past its deadline ends as a fix round; a review is retried. |
| `leaseMs`, `heartbeatMs`, `restartGraceMs` | 90 s, 30 s, 120 s | Lease timing. |
| `idleExitMinutes` | `15` | The broker exits after this long with no run executing. |
| `opencode.url`, `opencode.headers` | `null`, `{}` | The OpenCode server workers run on. |
| `home` | `null` | Node cache directory. |

## Headless permissions

Worker sessions run with no one to answer a prompt, so the runner creates
them with an allow-all permission rule on top of the agent's own rules. The
worktree is disposable and the gates decide what survives, but an agent can
still run any command your user account can. Run the OpenCode server as a
user you are comfortable giving that to.

## Troubleshooting

- **`the superswarm broker did not start`**: the message quotes
  `.swarm/broker.log`. A stale broker after a crash is detected and
  replaced automatically.
- **Tasks escalate with `infrastructure: …`**: the worker could not run the
  job three times, usually because the OpenCode server is down or the URL is
  wrong. Run `doctor`, then `retry`.
- **A task stays `IMPLEMENTING` after a crash**: the broker requeues jobs the
  last broker left running as soon as it starts. `superswarm status` starts
  it.

## Verified against

Not yet checked against a real OpenCode server. The runner follows
OpenCode's published OpenAPI document (`https://opencode.ai/docs/openapi.json`,
read on 2026-12-09), and its tests run against a fake server built from
that document.
