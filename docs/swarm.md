# Superswarm

Superswarm runs an approved superagent plan as a **durable swarm run**: a
broker process for the repository leases each task to a worker, which
implements it in its own git worktree with its own OpenCode session. Every
task is reviewed, approved work merges one task at a time onto a run branch,
and the run carries on through OpenCode or broker restarts. The result is a
branch, `swarm/<run>`, in your repository.

Status: **phase 3**. A flat plan runs as one epic; a **run plan** runs
several epics against shared contracts, each planned by its lead, and
finishes as one stacked branch per epic. Escalations go to the lead before a
human, runs have budgets, and the sidebar panel has a Swarm section. Besides
the built-in local node, **remote nodes** (other machines you control) can
join a broker and take jobs (see [Remote nodes](#remote-nodes)). OpenCode
only; Claude Code is not supported. What comes next is in the design spec,
`docs/specs/2026-12-09-superswarm-design.md`.

## Requirements

- Node 22.13 or later on `PATH` (the broker uses `node:sqlite`).
- git 2.38 or later.
- A running OpenCode server with superagent installed as its plugin (a
  separate install: `opencode plugin add github:taylorelley/superagent`). It
  brings the roster (`implementer`, `task-reviewer`, …) and the workflow pack
  superswarm runs superagent plans with (`swarm-pack/` in superagent).
  Superswarm finds the pack in the installed superagent: see
  [Where the superagent pack comes from](#where-the-superagent-pack-comes-from).
- For `/swarm`, the skill and the sidebar's Swarm section: superswarm
  installed as an OpenCode plugin too
  (`opencode plugin add github:taylorelley/superswarm`). The CLI works
  without it (`npx superswarm`).
- For remote nodes only: `openssl` on the broker's machine (it makes the
  broker's certificate once), and the same requirements on each node.

`superswarm doctor` (or `/swarm doctor` in OpenCode) checks all of these.

## Setup

1. Start an OpenCode server for your projects, for example
   `opencode serve --port 4096`.
2. Tell superswarm where it is, in `superswarm.json` at the top of the
   repository (project) or `~/.config/superswarm/superswarm.json` (user;
   `$SUPERSWARM_CONFIG_DIR` moves it):

   ```json
   {
     "opencode": { "url": "http://127.0.0.1:4096" },
     "verify": "npm test",
     "setup": "npm ci",
     "setupCache": ["node_modules"]
   }
   ```

   Set up before superswarm stood alone? Run `superswarm migrate`: it moves
   `.swarm/` to `.superswarm/` and copies the `swarm` section of
   `superagent.json` to `superswarm.json` (`--user` does the user file too).
   Until then the old section is still read, and `doctor` says so.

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
   `plan-reviewer` review it, for up to `planRounds` rounds. A plan that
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
  `SWARM-DECISION>>>`. A task gets at most `maxAdjudications` rulings;
  infrastructure failures and epic-level failures come straight to you.
- **`ARCHITECT_DECISION`**: a lead's `contract_change` request. On approval
  the merge queue commits the new contract files on the run branch and on
  every epic still planning or executing, checks each tree (the run tree with
  `verify` and the `Verify` of every integrated epic), and only then
  moves the branches; the task that asked starts again on top of the change.
  An epic already in final review meets the change when it integrates; if
  that merge conflicts only in contract files, the run branch's version wins.

Every decision is recorded as a `RULING` event: `superswarm rulings`.

Both roles run as the roster's `oracle` agent, so `agents.models.oracle`
picks their model. A separate `lead` model slot comes with per-slot model
lists (design spec §11).

### Budgets

`superswarm start --budget-usd 20` (or `--budget-tokens`, or
`budget` in `superswarm.json`) caps a run's spend, from the cost and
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
   task's `Files:`, nothing under `.superswarm/`, `.superagent/` or
   `protected` (default `.github/**`), no merge commits, at most
   `maxChangedFiles` files; then the task's `**Verify:**` command and
   `verify`. A failure goes back to the same session up to
   `gateRetries` times.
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

## Remote nodes

Other machines you control can work for a broker: each is a **remote node**
that leases jobs over HTTPS, clones from the broker, and pushes each result
back. The broker's machine keeps the blackboard, the merge queue and your
repository; nothing else needs to be shared.

**On the broker's machine**, in the repository:

```bash
superswarm invite --host 100.64.0.12 --ttl 24h --uses 1
```

The broker starts listening on that address (port 7420 unless `--port`;
`--host` defaults to this machine's first non-loopback IPv4 address) and
prints a one-line command with a **join token**. The token is a credential:
send it to yourself, not to a chat. `/swarm` will not make one, for that
reason. `--uses N` lets N machines join with the same token.

**On the remote machine**, with Node 22.13+, git 2.38+ and an OpenCode
server running (`opencode serve --port 4096`, with superagent as its plugin):

```bash
npx github:taylorelley/superswarm join https://100.64.0.12:7420 --token <token>
```

`join` checks git and OpenCode (it never installs anything), shows what it
found (CPUs, memory, the agent-job slots it will offer) and asks before
joining. Flags: `--name` (default: the hostname), `--max-jobs N`,
`--opencode-url URL` (default: `opencode.url` from this machine's
`superswarm.json`, else `http://127.0.0.1:4096`), `--yes` to skip the
question. It then works in the foreground until Ctrl-C. Later,
`superswarm node` starts it again with the saved credential. Keeping a node
running across reboots (`--daemon`) is not built yet.

**What a node gets.** The repository's swarm settings (`verify`, `setup`,
`setupCache`, `protected`, …) come from the broker; the node's own
`superswarm.json` only supplies its OpenCode server. Jobs run commands on
the node as the user who ran `join`, like the local node does (see
[Headless permissions](#headless-permissions)).

**Managing nodes**, on the broker's machine:

```bash
superswarm nodes              # every node: status, running jobs, version
superswarm nodes revoke <name>
```

Revoking takes effect at the node's next request: it can no longer fetch,
push or lease, its jobs go back to the queue, and the node process stops.

**How it is secured.**

- The broker serves nodes over TLS only, with a self-signed certificate.
  The join token carries the certificate's SHA-256 fingerprint and the node
  pins it: a node refuses a broker that presents any other certificate.
  If you invite on a new address, the broker makes a new certificate and
  nodes that joined before stop with a certificate mismatch. Make a new
  invite and, on each node, run `superswarm join --token <new> --replace`:
  the broker revokes the node's old entry (its jobs go back to the queue)
  and the node forgets the old enrollment. Without `--replace` the join is
  refused because the name is taken; `superswarm nodes revoke <name>` on
  the broker first works too.
- A join token is signed by the broker and expires (`--ttl`); the broker
  counts its uses. Joining trades it for a random per-node credential, which
  the broker stores only as a hash.
- Git runs through `git http-backend` against the broker's exchange repo
  only. Any enrolled node can fetch. A push goes to a URL naming one job and
  lease epoch; the broker refuses it unless that node holds that lease, and
  a hook refuses any ref but that job's upload ref (deletes included). A
  node never writes a job's result ref: the broker creates it when it
  accepts the result, in the same transaction that checks the lease, and
  never moves it. A node cut off long enough to lose its lease finds its
  late push and result refused, and the job has already been run
  elsewhere; a push that was already arriving when the lease was lost can
  change only its own upload ref, which nothing reads. Upload refs are
  deleted when the job's result is accepted; those of a result that was
  refused, or of a job that failed or lost its lease, are left behind as
  scratch.
- Isolation is per node, not per job: agents running on one node share its
  credential, so an agent could act on another job that node holds. The
  merge queue's re-check below still applies, and this is within the
  "machines you control" model.
- What a node reports is not trusted for merging: the merge queue, on the
  broker's machine, re-runs the scope check and the checks before anything
  lands.
- The broker and its nodes check each other's protocol version. A node
  whose protocol version differs from the broker's is refused (HTTP 426),
  and its error (and `superswarm doctor` on the node) prints the command
  that runs a matching version. A node on a different release with the same
  protocol version works as usual.

**Restarts.** The broker keeps its address in `.superswarm/remote.json` and
listens there again when it next starts. Jobs a remote node holds get
`restartGraceMs` (120 s) to report back before they are requeued, so a
broker restart does not throw away their work. A node keeps retrying while
the broker is down; remember the broker exits after `idleExitMinutes`
with no run executing, and `superswarm status` starts it again.

## Where the superagent pack comes from

Superswarm has no workflow of its own. Superagent plans run with the
superagent workflow pack, which ships with superagent (`swarm-pack/`) so it
always matches your superagent. Superswarm uses the first of:

1. `packs.superagent` in `superswarm.json`: a path to a superagent directory
   or to its `swarm-pack/index.js`. When it is set, nothing else is tried.
2. The `SUPERSWARM_SUPERAGENT_PACK` environment variable: the same.
3. `node_modules/superagent` in OpenCode's config directory
   (`$OPENCODE_CONFIG_DIR`, default `~/.config/opencode`), where superagent's
   install guide puts an npm install.
4. `opencode/node_modules/superagent` in your cache directory
   (`$XDG_CACHE_HOME`, default `~/.cache`), OpenCode's plugin cache. If
   `doctor` does not find superagent installed with `opencode plugin add`,
   set `packs.superagent` to where it is.
5. `.deps/superagent` in superswarm's own package (the tests use this).

`superswarm doctor` shows the pack it loaded (`workflow: superagent
<version> from <path>`), or every place it looked. A broker keeps the pack
version it started with; after you update superagent, restart the broker
(`superswarm stop`, then start it again) and each run moves to the new version
once none of its jobs is running. Remote nodes need superagent too, at the
same version: a node with another version gets no jobs.

## Where state lives

| Path | What |
|---|---|
| `.superswarm/swarm.db` | The blackboard (SQLite). Only the broker writes it. |
| `.superswarm/exchange.git` | A bare clone holding every swarm ref. |
| `.superswarm/integration/` | Merge-queue worktrees. |
| `.superswarm/broker.json`, `broker.lock`, `broker.log` | The running broker's port and token (mode 0600), its pid, its log. |
| `.superswarm/panel.json` | A summary of the latest run, for the sidebar panel's Swarm section. |
| `.superswarm/secret`, `.superswarm/tls/` | The key join tokens are signed with, and the broker's certificate and key (mode 0600). |
| `.superswarm/remote.json`, `.superswarm/hooks/` | Where remote nodes connect; the hook that limits their pushes. |
| `~/.superswarm/` (`home`, `$SUPERSWARM_HOME`) | The node's partial-clone cache, job worktrees and setup cache. On a remote node, also `enrollments/`: its credential and the broker's pinned certificate (mode 0600). |

`.superswarm/` ignores itself. Delete it to forget every run (stop the
broker first).

## Settings

All top level in `superswarm.json` (comments and trailing commas allowed;
`superswarm.jsonc` works too). The project file wins over the user file.

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Offer `/swarm` and the skill. `SUPERSWARM_DISABLE=1` turns it off. |
| `workflow` | `"superagent"` | The workflow pack runs use. |
| `packs` | `{}` | Where a pack's module is, by id: a module file or a superagent directory, e.g. `{ "superagent": "../superagent" }`. Overrides the search in [Where the superagent pack comes from](#where-the-superagent-pack-comes-from). |
| `agentPrefix` | `""` | Prefix your host puts on agent names (superagent's `agents.prefix`). |
| `verify` | `null` | Check run on every task and merged tree. |
| `setup` | `null` | Run in each fresh worktree before checks, e.g. `npm ci`. |
| `setupCache` | `[]` | Directories `setup` produces, reused across worktrees, keyed by `setupKeyFiles`. |
| `protected` | `[".github/**"]` | Paths no task may change. |
| `maxChangedFiles` | `100` | Scope limit per task. |
| `maxAgentJobs` | `4` | Concurrent agent jobs on this machine. |
| `maxVerify` | half the cores | Concurrent check commands. |
| `gateRetries` | `2` | In-session retries after a failed gate. |
| `deadlines` | from the pack; superagent's: `IMPLEMENT`/`FIX` 45, reviews 15, final review 30, `FINAL_FIX` 45, `PLAN_EPIC` 30, `ADJUDICATE`/`ARCHITECT_DECISION` 20 | Minutes per job. A write job past its deadline ends as a fix round; any other job is retried. |
| `budget` | `{ "usd": null, "tokens": null }` | Default cap per run; `start --budget-usd/--budget-tokens` overrides. |
| `adjudicate` | `true` | Superagent pack: send escalated tasks to the lead before a human. |
| `maxAdjudications` | `2` | Superagent pack: lead rulings per task before it waits for a human. |
| `planRounds` | `3` | Superagent pack: plan-reviewer rounds for a lead's epic plan. |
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
  `.superswarm/broker.log`. A stale broker after a crash is detected and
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
- **`join` says the broker presented another certificate**: the broker made
  a new one (it was invited on a new address), or something is intercepting
  the connection. Ask for a new invite; do not work around it.
- **A remote node cannot reach the broker**: check the address and port
  from another machine, and that no proxy sits in between (set `NO_PROXY`
  to the broker's address if `HTTPS_PROXY` is set on the node).
- **A remote node says it must be upgraded**: run the command it prints on
  the node; the broker and node must speak the same protocol.

## Verified against

Not yet checked against a real OpenCode server (phase 1 Task 18 and phase 2
Task 13 hold the manual checks), nor with remote nodes on real separate
machines (phase 3 Task 13). The runner follows
OpenCode's published OpenAPI document (`https://opencode.ai/docs/openapi.json`,
read on 2026-12-09), and its tests run against a fake server built from
that document.
