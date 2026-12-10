# Superswarm

Superswarm runs an approved superagent plan as a **durable swarm run**: a
broker process for the repository leases each task to a worker, which
implements it in its own git worktree with its own OpenCode session. Every
task is reviewed, approved work merges one task at a time onto a run branch,
and the run carries on through OpenCode or broker restarts. The result is a
branch, `swarm/<run>`, in your repository.

Status: **phase 2**. One machine (the built-in local node), OpenCode only. A
flat plan runs as one epic; a **run plan** runs several epics against shared
contracts, each planned by its lead, and finishes as one stacked branch per
epic. Escalations go to the lead before a human, runs have budgets, and the
sidebar panel has a Swarm section. Remote nodes are phase 3 (see the design
spec, `docs/specs/2026-12-09-superswarm-design.md`). Claude Code is not
supported.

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

Either kind of plan works: a flat task plan, or a run plan of epics
(below). In OpenCode, `/swarm start <plan>` and `/swarm` do the same, and the
`swarm-execution` skill teaches the agent the lifecycle. The skill ships the
CLI as `skills/swarm-execution/scripts/swarm`; `npx superswarm` works too
once the package is installed.

| Command | What it does |
|---|---|
| `start <plan.md> [--budget-usd N] [--budget-tokens N]` | Start a run from your last commit. Starts the broker if needed. |
| `status [--json] [--all]` | The latest run (or all): each epic and task's state, running jobs, escalations, spend. |
| `wait [run] [--timeout s]` | Block until the run is done (exit 0), paused, failed or cancelled (exit 1). |
| `pause` / `cancel [run]` | Stop leasing new jobs / abandon the run. Merged work stays on the run branch. |
| `resume [run] [--budget-usd +N] [--budget-tokens +N]` | Start leasing again, first raising the budget. Refused while the run is over budget. On a run that is still running it only raises the budget. |
| `rulings [run] [--json]` | Every decision the leads and the architect made, with what led to it. |
| `stack [run] [--json]` | One branch per integrated epic, for stacked PRs (below). |
| `retry <task-or-epic-id>` | Run an escalated task again from scratch, or an escalated epic from its final review (or from planning, if it never got a task plan). An epic the lead aborted cannot be retried: cancel the run and start a new one. Does not un-pause a run that is over its budget. |
| `sync [run]` | Copy the run branch into your repository now, finished or not. |
| `stop` | Stop the broker. Unfinished runs resume when it next starts. |
| `doctor` | Check what a run needs. |

`run` defaults to the latest run. Value flags take `--flag N` or `--flag=N`; unknown flags are rejected. Plan paths, and `**Plan:**` paths in a run plan, must be inside the repository. The HTTP API answers a bad budget amount with 400. Raising the budget of an uncapped run sets a cap of what it has spent plus N.

## Run plans: epics and contracts

A run plan (`superagent:writing-plans`, "Run Plans") names epics instead of
tasks:

````markdown
## Contracts

### Contract: `src/contracts/invoice.js`

```js
export const INVOICE_FIELDS = ['id', 'amount'];
```

## Epics

### Epic core: Invoice model

**Depends on:** —
**Writes:** `src/core/**`
**Verify:** `npm test -- core`

What the epic delivers.

### Epic api: Invoice API

**Depends on:** core
**Writes:** `src/api/**`
**Plan:** `docs/superagent/plans/invoice-api.md`
````

`**Depends on:**` lists epic slugs separated by commas; `—` or `none` means
none, so `none` cannot be an epic's slug.

When the run starts, the broker commits the contracts on top of your last
commit; that commit is the start of `swarm/<run>`. Then:

1. **Epics start** when every epic they depend on is integrated, forked from
   the run branch as it is then (the epics with no dependencies start at
   once, from the contract commit).
2. **Planning.** An epic with a `**Plan:**` uses it. Otherwise a `PLAN_EPIC`
   job asks the epic's lead for a task plan, checks that it parses and that
   every file stays inside the epic's `Writes` and off the contracts, and has
   `plan-reviewer` review it, for up to `swarm.planRounds` rounds. A plan that
   is still not approved escalates the epic to you. A `**Plan:**` you name is
   checked mechanically at start and is not reviewed by `plan-reviewer`; only
   a lead-written plan is.
3. **Tasks** then run exactly as in a flat plan (below), on the epic's
   branch `swarm-epic/<run>/<slug>`. Every merged tree also passes the
   epic's `**Verify:**`.
4. **Integration.** After its final review the epic merges into
   `swarm/<run>`, which starts the epics waiting for it. The run is done
   when every epic is in.

No task may change a contract: the gates and the merge queue treat contract
paths as protected. Only the architect can (below).

### The lead and the architect

They are judgment jobs, not long-running sessions. Each one gets a packet
built from the blackboard, runs as a read-only agent session in a worktree,
and ends its reply with a block superswarm parses and checks twice (on the
node and in the broker):

- **`PLAN_EPIC`** (the lead): a task plan between `<<<SWARM-PLAN` and
  `SWARM-PLAN>>>`.
- **`ADJUDICATE`** (the lead): when a task escalates (blocked, still failing
  after 5 fix rounds, a merge conflict), before you hear of it. The lead
  answers `revise_task`, `split_task`, `accept` (with a
  `<what> — <why> — <cost if wrong>` ruling), `contract_change` or
  `abort_epic`, as JSON between `<<<SWARM-DECISION` and
  `SWARM-DECISION>>>`. A task gets at most `swarm.maxAdjudications` rulings;
  infrastructure failures and epic-level failures come straight to you.
- **`ARCHITECT_DECISION`**: a lead's `contract_change` request. On approval
  the merge queue commits the new contract files on the run branch and on
  every epic still planning or executing, checks each tree (the run tree with
  `swarm.verify` and the `Verify` of every integrated epic), and only then
  moves the branches; the task that asked starts again on top of the change.
  An epic already in final review meets the change when it integrates; if
  that merge conflicts only in contract files, the run branch's version wins.

Every decision is recorded as a `RULING` event: `superswarm rulings`.

Both roles run as the roster's `oracle` agent, so `agents.models.oracle`
picks their model. A separate `lead` model slot comes with per-slot model
lists (design spec §11).

### Budgets

`superswarm start --budget-usd 20` (or `--budget-tokens`, or
`swarm.budget` in `superagent.json`) caps a run's spend, from the cost and
tokens OpenCode reports per session. At 80% the run records a
`BUDGET_WARNING`; at 100% it pauses: nothing new is leased, running jobs
finish, and the merge queue keeps going. `superswarm resume --budget-usd +10`
raises the cap and continues.

### Stacked PRs

When a run plan is done, `superswarm stack` creates one branch per epic in
your repository, `swarm-stack/<run>/01-<slug>`, `02-…`, in the order the
epics reached the run branch. Each points at the run-branch commit that
merged its epic, so each branch's diff from the one below is exactly one
epic (the first also holds the contracts), and the top one is `swarm/<run>`.
Each branch holds everything below it. `stack` also works mid-run, on the
epics integrated so far; running it again force-updates `swarm-stack/<run>/*`,
so local edits to those branches are overwritten.
Open one PR per branch against the branch below it, the first against the
branch the run started from; `superagent:using-stacked-prs` does this.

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
| `.swarm/panel.json` | A summary of the latest run, for the sidebar panel's Swarm section. |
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
| `deadlines` | `IMPLEMENT`/`FIX` 45, reviews 15, final review 30, `FINAL_FIX` 45, `PLAN_EPIC` 30, `ADJUDICATE`/`ARCHITECT_DECISION` 20 | Minutes per job. A write job past its deadline ends as a fix round; any other job is retried. |
| `budget` | `{ "usd": null, "tokens": null }` | Default cap per run; `start --budget-usd/--budget-tokens` overrides. |
| `adjudicate` | `true` | Send escalated tasks to the lead before a human. |
| `maxAdjudications` | `2` | Lead rulings per task before it waits for a human. |
| `planRounds` | `3` | Plan-reviewer rounds for a lead's epic plan. |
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
  job repeatedly (the 4th failed attempt escalates), usually because the OpenCode server is down or the URL is
  wrong. Run `doctor`, then `retry`.
- **A task stays `IMPLEMENTING` after a crash**: the broker requeues jobs the
  last broker left running as soon as it starts. `superswarm status` starts
  it.
- **The run is `PAUSED` with `budget: spent …`**: raise it with
  `superswarm resume --budget-usd +N`.
- **An epic is `ESCALATED` with `its task plan was not approved`**: the
  lead's plans kept failing review. Read the findings in `status`, improve
  the epic's goal in the run plan or give it a `**Plan:**`, and start a new
  run, or `retry` the epic to let the lead try again.
- **A task says `(the lead is ruling)`**: an `ADJUDICATE` job is queued or
  running; it is not waiting for you yet.

## Verified against

Not yet checked against a real OpenCode server (phase 1 Task 18 and phase 2
Task 13 hold the manual checks). The runner follows
OpenCode's published OpenAPI document (`https://opencode.ai/docs/openapi.json`,
read on 2026-12-09), and its tests run against a fake server built from
that document.
