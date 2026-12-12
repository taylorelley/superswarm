# Superswarm — Design Spec (revision 1)

**Status:** Accepted 2026-12-09, with the decisions in §16. This revises the concept design
("@taylorelley/superagent-swarm — Architecture & Design Specification",
called **v0** below). Section 1 lists what v0 gets wrong and what replaces
it. Sections 2 to 15 are the revised design. Section 16 records the owner's
decisions on the open questions.

**Grounding:** this revision was checked against `taylorelley/superagent` at
`2026.12.1`: `AGENTS.md`, `docs/superagent.md`, `docs/claude-code.md`,
`docs/specs/2026-08-14-sdd-parallel-waves-design.md`,
`skills/subagent-driven-development/` and `.opencode/plugins/superagent.js`.

---

## 1. Critique of v0

v0 sets the right goal: superagent's waves are capped by one session's
context, one machine and one process lifetime, and v0 wants to lift all
three. The problems are in how it gets there. Each row below is a v0 claim,
what breaks, and what replaces it.

### 1.1 Structural problems (these change the architecture)

| # | v0 says | Problem | Revision |
|---|---|---|---|
| S1 | Tier 2 Squad Leads are LLM sessions, one per Epic, that react to task events, rebase, merge and run integration checks. | OpenCode sessions are request-driven. Nothing wakes a session when a task escalates (superagent's docs say so: "no poller and no wake scheduler"). A long-lived lead session also builds up context, gets compacted, and dies with the process. And most of the lead's listed duties (rebase, ff-merge, delete branch) are mechanical. Giving them to an LLM adds cost and nondeterminism. | **Leads are functions, not daemons.** The deterministic scheduler does all routine work: unblocking, leasing, merging, verifying and cleanup. An LLM is called only at **decision points** (plan an epic, adjudicate an escalation, approve a contract change), as a short job with a condensed packet built from the blackboard. The tiers become **authority scopes**, not processes. See §5. |
| S2 | The verification gate is scope check plus `verify_cmd`. Two failures lead to escalation. | This removes superagent's core value: per-task LLM review, the 5-round fix loop with model escalation, and the final whole-branch review. Tests written by the agent that wrote the code can pass while proving nothing. Superagent's own docs name this failure. | Review stays a pipeline stage. `REVIEW`, `FIX`, `RE_REVIEW` and `FINAL_REVIEW` are job kinds any capable node can claim. Deterministic gates run **before** review, so reviewers never see out-of-scope or failing diffs. See §9. |
| S3 | The plugin boots the broker in-process when OpenCode starts. | The broker dies whenever the TUI or service restarts, and every remote node stalls. OpenCode 2 runs one plugin instance per project location, so two open projects fight over port 7420. A plugin `setup` also should not own a long-running server. Claude Code's hooks module cannot run one at all (it has no `process`). | **The broker is its own process** (`superswarm broker`). The plugin starts it on first use and detaches it, using a pidfile and lock in `.swarm/`. It outlives sessions and exits when idle. Host plugins are thin clients. See §12. |
| S4 | The broker binds `0.0.0.0:7420` and serves `git http-backend` against the host `.git` with `GIT_HTTP_EXPORT_ALL=1`. | Any OpenCode start would expose a push-capable view of your real repository on every interface, behind one bearer token, over plain HTTP. A buggy or stolen node credential can push to `main`. | Bind to **loopback** by default and open a network interface only on `/swarm invite`. All swarm git traffic goes to a separate **exchange repo** (`.swarm/exchange.git`), never to the user's `.git`. Pushes are limited by a pre-receive hook to the one ref the pusher's lease allows. TLS with the certificate fingerprint pinned in the join token. See §8 and §10. |
| S5 | When an Epic is done, the Architect merges `epic/<slug>` into `main`. | Superagent stops before merges and pushes to shared branches. That is one of its four hard stops, and v0 quietly deletes it. | The swarm writes only to `swarm/<run>/…` refs. The final step is superagent's existing `finishing-a-development-branch`. It produces **one stacked PR per epic**, in epic-dependency order, which matches the stacked-PR skill. A human merges. |
| S6 | Epics carry an `interface_contract` JSON blob. Tasks fork from long-lived `epic/*` branches. Downstream epics start when upstream ones merge. | A contract in a DB column binds nothing: code compiles against files, not JSON. Epic-to-epic dependencies appear in the text but not in the schema. Long-lived epic branches drift apart and meet only at the end, which is integration hell. | **Contract-first.** Before any epic forks, the planning step commits the cross-epic contracts (types, interfaces, stubs, contract tests) to the run branch. Contract paths are write-locked against every task. Changing one takes a `CONTRACT_CHANGE` decision (§5). Epic dependencies get their own table. A dependent epic forks from the run branch after its dependencies are integrated. See §8. |
| S7 | `/swarm start <goal>` goes straight to Architect decomposition. | This skips superagent's brainstorm → spec → approval gate, which is the part that keeps a swarm from building the wrong thing 200 times in parallel. | **The swarm is an execution backend for superagent's plan, not a new workflow.** Brainstorming, spec and writing-plans run unchanged, producing a plan with an *epic layer*. The human approves it once. After that, execution goes either to in-session waves (today's SDD) or to the swarm. See §3. |
| S8 | No cost controls. | A swarm with 50 concurrent workers and 5 fix rounds each can spend a month's budget in an afternoon. | Each run has a token and dollar **budget** and per-provider concurrency caps. The broker stops leasing when the budget runs out and sets the run to `PAUSED`. `/swarm pause`, `/swarm resume` and `/swarm cancel` act as a kill switch. See §11. |

### 1.2 Correctness problems (these change mechanisms)

| # | v0 says | Problem | Revision |
|---|---|---|---|
| C1 | Leases last 120 s. The reaper resets expired leases. | LLM tasks take 5 to 45 minutes, and v0 has no lease renewal. Every task would be reaped mid-run. | Short leases (90 s) **renewed by heartbeat**, plus a separate hard wall-clock cap per job kind. |
| C2 | A reaped task goes back to `PENDING`. | The old worker is often still alive, for example during a network partition. It finishes, pushes `task/<slug>` and overwrites the new attempt's branch. | **Fencing.** Each lease carries an incrementing `lease_epoch`. Every write from a node (heartbeat, push, result) includes `(job_id, epoch)`, and the broker rejects stale ones with `409`. Results go to per-epoch refs (`refs/swarm/<run>/j/<job>/<epoch>`), so two attempts never share a ref. |
| C3 | Reaping increments `attempt_count`, and two attempts lead to escalation. | This mixes up "the node died" with "the agent failed". A flaky laptop would escalate good tasks. | Separate counters: `infra_retries` (lease losses, capped at 3) and `fix_round` (agent quality, superagent's 1–5 policy). |
| C4 | The lead rebases `task/*` onto `epic/*`, then fast-forwards. | Rebasing changes the SHAs the reviewer approved, so the review no longer covers what merges. Several tasks finishing at once also race on the epic ref. | A **deterministic merge queue** per epic, serialized. `merge --no-ff` (as superagent does now) into a scratch worktree. Verify the **merged tree**. Then move the epic ref with compare-and-swap (`git update-ref <ref> <new> <old>`). A conflict is a plan defect and escalates. Approved SHAs never change. |
| C5 | Workers report `COMPLETED` after their local verify. | A remote worker's claim is not evidence. Its environment may differ, and it only tested its own branch, not the merge. | The node's verify is fast feedback only. **The authoritative check is the merge queue's**, run on a trusted integration node against the merged tree. |
| C6 | "AST scope checks" | The mechanism described is a path-glob diff. It is not AST-based. `--name-only` also misses renames and deletions, and a moving epic tip makes `epic...HEAD` imprecise. | A path-glob scope guard (language-neutral, and enough). It runs `git diff --name-status -M -z <fork_sha>..<head>` against the job's recorded fork SHA. Both sides of a rename are checked. Contracts, `.swarm/`, CI config and lockfiles are protected unless the task explicitly allows them. Also: no merge commits, no submodule changes, and a size cap on the diff. Drop the word "AST". |
| C7 | Bounty `+= 10` every 30 s to prevent starvation. | This is a market mechanism with no market. One scheduler sees the whole DAG. | Priority = **critical-path length** (estimated work still blocked behind this job), with age as a tiebreaker. Starvation can't happen because every ready job is ordered by the same score. |
| C8 | A 1 s dependency-unblocker loop and a 5 s reaper loop over SQL transactions. | Polling adds latency and races, and v0 doesn't need it. | All state transitions run **in one process**: the broker, which is the single writer. Unblocking happens in the same transaction as completion. The only timer is the lease reaper. Nodes never touch the database. |
| C9 | Two tasks may not touch the same file. This is checked once at plan time. | Plans are wrong sometimes, and with hierarchical planning no single document holds every task. | Write globs become **scheduler locks**. A job can't be leased while its write globs overlap those of a job that is already leased. Plan-time checks still run. The lock is the runtime guarantee, and the job board's ownership warning becomes a hard rule. |
| C10 | Concurrency = `min(4, cores/2)`. | Workers are LLM-bound. API rate limits and cost set the right number, not CPU. CPU matters only for `verify_cmd`. | Two separate semaphores per node: `maxAgentJobs` (set in config, default 4) and `maxVerify` (default `cores/2`). There are also global per-provider caps. |
| C11 | Remote nodes use `--depth=1` fetches into a per-run cache. | Shallow history breaks merge-base work and makes every new run re-download everything. | One **partial clone** (`--filter=blob:none`) cache per repository, kept across runs, fetching only the refs it needs. Worktree per job. |
| C12 | A new worktree runs `verify_cmd`. | A fresh worktree has no `node_modules` or venv, so the first verify fails or spends minutes installing. v0 doesn't mention this, and it affects local workers too. | A per-repo `setup_cmd`, plus a dependency cache keyed by lockfile hash (hardlink or copy). It's needed in phase 1, not phase 4. |
| C13 | The profiler finds local inference servers by open port and routes worker tasks to them. | An open port 8000 says nothing about which model is there, how good it is, or whether it can handle tool calls. Silent auto-routing breaks superagent's rule that a slot is "never silently pointed at some different model". | Discovery runs `GET /v1/models` (and Ollama's `/api/tags`) and **reports** what it finds. `superswarm doctor` *suggests* slot mappings. A model is used only if the node's config maps a slot to it. |
| C14 | Remote nodes use "OpenCode's configured cloud providers". | Those are the *coordinator's* credentials, and nothing explains how they get to a node. They shouldn't. | Each node uses its **own** provider credentials by default. A later, optional phase may let the broker act as an LLM gateway, so nodes need no keys. |

### 1.3 Scope and positioning problems

- **It isn't really a fork.** Superagent is skills-first, has zero
  dependencies, ships as JavaScript with no build step, supports two hosts
  (OpenCode and Claude Code, with a parity rule in `AGENTS.md`), and keeps
  logic host-neutral in `core/`. v0 is OpenCode-only, written in TypeScript
  with a `dist/` build, and ships a separate package and CLI. Written as
  specified, it would be a new product that shares a name. The revision
  keeps the superagent tree and adds the swarm as one more layer
  (`swarm/`). That keeps upstream merges cheap and the skills shared. See
  §12 and §16.
- **The scale claims aren't evidence.** "1,000+ workers" and "SQLite to
  ~500" aim at the wrong bottleneck. The limits, in order, are: (1) how many
  truly independent, disjoint tasks a goal breaks into (Amdahl's law); (2)
  the per-epic merge queue, which serializes merge plus verify; (3) provider
  rate limits and cost; (4) one host serving git packs. The database comes
  far behind all of these. The revision targets **4 to 50 concurrent agents
  done well**, and makes further scaling an evidence-driven phase with
  benchmarks.
- **Threat model.** v0 has none. The revision states one (§10).

---

## 2. Goals and non-goals

**Goals**

1. Run a superagent plan larger than one controller's context. Hierarchical
   decomposition lets no single LLM context hold the whole plan.
2. Durable execution. Killing the broker, the TUI or a node at any moment
   loses at most the jobs that were running, and never merged work. This
   carries superagent's ledger guarantee over to a database.
3. More than one machine: add nodes with one command and remove them with
   no effect beyond re-run jobs.
4. Keep every superagent guarantee: approval gate, one writer per file,
   per-task review, bounded fix loops, recorded rulings, and no pushes to
   shared branches without a human.
5. Zero runtime npm dependencies, with built-in SQLite (`node:sqlite` /
   `bun:sqlite`).

**Non-goals (for now)**

- Hostile node operators, such as public volunteer swarms. Nodes are
  machines the user controls (§10).
- Cross-repository runs.
- Automatic semantic conflict resolution. A conflict is still a plan defect
  and gets a recorded ruling.
- Windows nodes in the first remote phase.
- Postgres, Redis or NATS until a benchmark shows SQLite is the bottleneck.

---

## 3. Position in the superagent workflow

```mermaid
flowchart LR
    A[Brainstorm] -->|approve design| B[Spec]
    B --> C[Plan with epic layer]
    C -->|human approves once| D{Execution backend}
    D -->|small plan| E[In-session waves<br/>SDD, unchanged]
    D -->|large plan / remote nodes| F[Swarm run]
    E --> G[Finish: stacked PRs]
    F --> G
```

- `writing-plans` gains an optional **epic layer**. A plan either stays
  flat, as today, or holds epics. Each epic has a goal, owned paths,
  contract files and epic dependencies. A flat plan is a one-epic swarm
  run, so phase 1 can run existing plans unchanged.
- A new skill, `swarm-execution`, chooses the backend. It picks swarm when
  the plan has more than one epic, when more than N tasks are ready at once,
  or when remote nodes are attached. Otherwise it uses SDD. Either way it
  explains the choice in one line.
- The finish step is unchanged: `finishing-a-development-branch`, which
  delegates to `using-stacked-prs`, one layer per epic.

---

## 4. Topology

```text
 Coordinator host
 ┌───────────────────────────────────────────────────────────────────┐
 │  OpenCode session  (orchestrator = superagent)                    │
 │     │ plugin tools + slash commands + panel (thin client)         │
 │     ▼                                                             │
 │  superswarm broker  (own process, detached, idle-exits)           │
 │   ├─ scheduler (single writer)      ├─ blackboard  .swarm/swarm.db │
 │   ├─ HTTP API + MCP (/api, /mcp)    ├─ exchange repo .swarm/exchange.git
 │   ├─ git smart-HTTP (/git, ref ACL) ├─ merge queue + integration worktrees
 │   └─ local node (built in, file:// transport)                     │
 └───────────────▲───────────────────────────────────────────────────┘
                 │ HTTPS (pinned cert) / WebSocket + git smart-HTTP
   ┌─────────────┴──────────────┐
   │ remote node (superswarm join)│  × N
   │  node daemon → opencode serve (worker mode)                    │
   │  partial-clone cache, worktree per job, dep cache              │
   └────────────────────────────┘
```

Local and remote nodes **run the same code**. They differ only in transport:
a local node reaches the exchange repo over `file://` and the API over
loopback. That removes v0's two workspace paths (A and B), and with them
half of the possible bugs.

---

## 5. Roles: three authority scopes, one deterministic core

| Scope | Can decide | Never sees | Runs as |
|---|---|---|---|
| **Architect** | The epic breakdown, the contents of contract files, contract-change requests, aborting an epic | Raw diffs, stack traces | The human-facing orchestrator during planning. During a run, `ARCHITECT_DECISION` jobs (the roster's `oracle` agent). |
| **Lead** (per epic) | The task plan for its epic; responses to escalation (revise, split, accept with a ruling, request a contract change, abort the epic) | Other epics' internals; full transcripts | `PLAN_EPIC` and `ADJUDICATE` jobs. Phase 2 runs them as the roster's `oracle` agent; a separate `lead` slot comes with per-slot model lists (§11). |
| **Worker** | How to implement one task inside its write globs | Anything outside its brief | `IMPLEMENT` / `FIX` jobs (slots `implementer`, `implementerDeep`) |
| *Reviewers* | Whether a diff meets its brief | Other tasks | `REVIEW`, `RE_REVIEW`, `FINAL_REVIEW` jobs (`reviewer`, `deepReviewer`) |
| **Scheduler** (not an LLM) | Everything mechanical: unblocking, leasing, locks, merging, verifying, cleanup, building status summaries | — | Broker code |

Every LLM job is **stateless with respect to the broker**. Its input packet is
built from the blackboard, and its output is a schema-checked JSON result
plus, for code jobs, a git ref. No session has to stay alive between
decisions. Compaction can't lose anything, because no lead ever held
anything.

**Packets are built deterministically.** For example, an `ADJUDICATE` packet
holds: the task brief, files and check; why it stopped; the latest findings
(review findings or the failing check's output) and the implementer's
report; the fix rounds used and the head commit, if any; the epic's goal and
paths; the contract list; the epic's other tasks with their states; and
earlier rulings on the task. The lead reads code in a worktree at the epic's
tip. Its output is one of these:

```jsonc
{ "decision": "revise_task",  "brief": "...", "ruling": "..." }
{ "decision": "split_task",   "tasks": [ /* plan-format tasks */ ], "ruling": "..." }
{ "decision": "accept",       "ruling": "<what> — <why> — <cost if wrong>" }
{ "decision": "contract_change", "request": "...", "ruling": "..." }
{ "decision": "abort_epic",   "reason": "..." }
```

Every decision is written to the event log as a superagent **ruling**.
The node checks the decision's shape (one retry in the same session), and
the broker checks it again before acting: paths must stay inside the epic
and off the contracts, `accept` needs commits and is refused for a merge
conflict. Anything that fails goes to a human. A task gets at most
`swarm.maxAdjudications` (2) rulings; infrastructure failures and
epic-level failures (final fix, integration, a rejected epic plan) go
straight to a human. `split_task` runs its parts in order, and the original
task's dependents wait for the last part.

### Session affinity for fix rounds

Superagent resumes the same implementer for fix rounds 1 to 3. In the
swarm, a `FIX` job prefers the node holding that implementer's OpenCode
session (a soft affinity, held for 60 s). If that node is gone, a fresh
session gets the brief, the diff so far and the findings. This is the same
as superagent's round-4 hand-off, minus the model upgrade.

---

## 6. Job model

A **task** is a unit of plan work. A **job** is one execution step for a
task, an epic or the run. Tasks move through a state machine, and each
state is advanced by one job.

```text
task:  BLOCKED → READY → IMPLEMENTING ──→ IN_REVIEW ──→ QUEUED ──→ MERGED
                                ▲          │ (findings)    │ (merged tree fails)
                                └─ FIXING ◄┴───────────────┘
       blocked, fix_round > 5 or infra_retries > 3  →  ESCALATED → (ADJUDICATE)

job:   BLOCKED → READY → LEASED → DONE | FAILED | CANCELLED
```

Job kinds: `PLAN_EPIC`, `IMPLEMENT`, `FIX`, `REVIEW`, `RE_REVIEW`, `ADJUDICATE`,
`FINAL_REVIEW`, `ARCHITECT_DECISION`, `INTEGRATE` (deterministic, runs on an
integration node), `VERIFY` (deterministic).

**Leasing** happens in one in-process critical section, wrapped in
`BEGIN IMMEDIATE` for durability:

1. Candidates: `READY` jobs whose `slot` the node can serve (§11), whose
   provider is under its concurrency cap, and whose run is under budget.
2. Drop any write job whose globs overlap those of a task that is not yet
   merged (`IMPLEMENTING`, `IN_REVIEW`, `FIXING`, `QUEUED`), or of a
   running final fix. A task's locks are held from lease until it merges:
   a task forked before its neighbour merged would otherwise conflict in
   the queue.
3. Pick the highest `priority`, which is critical-path length; age breaks
   ties.
4. Set `LEASED`, `lease_epoch += 1`, `lease_expires_at = now + 90 s`, and
   record its write locks.

**Heartbeat** every 30 s renews all of a node's leases in one call. **Reaper**:
a lease past expiry returns its job to `READY` with `infra_retries += 1`.
The old epoch is dead from then on. **Wall-clock caps** per kind (for
example, `IMPLEMENT` 45 min, `REVIEW` 15 min) turn a hung agent into a fix
round, not an infrastructure retry. (A review past its cap has nothing to
fix; it is retried.) The scope guard and checks run inside the write job,
with the agent's session still open, so there is no separate gated state.

**Broker restart:** jobs leased by the built-in local node died with the
broker, so they return to `READY` at once (`infra_retries += 1`). Every
other `LEASED` job gets `lease_expires_at = now + grace (120 s)`. Remote
nodes that reconnect renew their leases, and everything else is reaped
normally. Nothing remote is reaped just because the broker was down.

---

## 7. Blackboard schema

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);  -- schema_version, protocol_version

CREATE TABLE runs (
  id            TEXT PRIMARY KEY,
  plan_path     TEXT NOT NULL,
  spec_path     TEXT,
  base_ref      TEXT NOT NULL,             -- user's branch the run starts from
  base_sha      TEXT NOT NULL,
  run_branch    TEXT NOT NULL,             -- swarm/<run>
  status        TEXT NOT NULL CHECK (status IN
                  ('PLANNING','AWAITING_APPROVAL','EXECUTING','PAUSED',
                   'INTEGRATING','DONE','FAILED','CANCELLED')),
  budget_json   TEXT NOT NULL,             -- { usd, tokens, perProvider: {…} }
  spent_micros  INTEGER NOT NULL DEFAULT 0,
  spent_tokens  INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE epics (
  id             TEXT PRIMARY KEY,
  run_id         TEXT NOT NULL REFERENCES runs(id),
  slug           TEXT NOT NULL,
  title          TEXT NOT NULL,
  branch         TEXT NOT NULL,            -- swarm/<run>/epic/<slug>
  owned_globs    TEXT NOT NULL,            -- JSON array
  verify_cmd     TEXT,                     -- epic integration check
  fork_sha       TEXT,                     -- run-branch SHA it forked from
  status         TEXT NOT NULL CHECK (status IN
                   ('BLOCKED','PLANNING','EXECUTING','FINAL_REVIEW',
                    'INTEGRATED','ESCALATED','ABORTED')),
  UNIQUE (run_id, slug)
);

CREATE TABLE epic_deps (
  epic_id TEXT NOT NULL REFERENCES epics(id),
  depends_on_epic_id TEXT NOT NULL REFERENCES epics(id),
  PRIMARY KEY (epic_id, depends_on_epic_id)
);

CREATE TABLE contracts (                   -- write-protected paths for the whole run
  run_id TEXT NOT NULL REFERENCES runs(id),
  glob   TEXT NOT NULL,
  PRIMARY KEY (run_id, glob)
);

CREATE TABLE tasks (
  id            TEXT PRIMARY KEY,
  epic_id       TEXT NOT NULL REFERENCES epics(id),
  n             INTEGER NOT NULL,          -- plan task number
  title         TEXT NOT NULL,
  brief         TEXT NOT NULL,             -- superagent task-brief output
  write_globs   TEXT NOT NULL,             -- JSON array; doubles as scheduler lock
  read_globs    TEXT NOT NULL,
  verify_cmd    TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN
                  ('BLOCKED','READY','IMPLEMENTING','GATED','IN_REVIEW','FIXING',
                   'QUEUED','MERGED','ESCALATED','CANCELLED')),
  fix_round     INTEGER NOT NULL DEFAULT 0,  -- superagent's 1..5
  fork_sha      TEXT,
  head_sha      TEXT,                        -- approved SHA; never rewritten
  agent_session TEXT,                        -- for fix-round affinity
  agent_node    TEXT REFERENCES nodes(id),
  UNIQUE (epic_id, n)
);

CREATE TABLE task_deps (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  depends_on_task_id TEXT NOT NULL REFERENCES tasks(id),
  PRIMARY KEY (task_id, depends_on_task_id)
);

CREATE TABLE jobs (
  id               TEXT PRIMARY KEY,
  run_id           TEXT NOT NULL REFERENCES runs(id),
  epic_id          TEXT REFERENCES epics(id),
  task_id          TEXT REFERENCES tasks(id),
  kind             TEXT NOT NULL,
  slot             TEXT,                   -- NULL for deterministic kinds
  status           TEXT NOT NULL CHECK (status IN
                     ('BLOCKED','READY','LEASED','DONE','FAILED','CANCELLED')),
  priority         INTEGER NOT NULL DEFAULT 0,
  input_json       TEXT NOT NULL,
  output_json      TEXT,
  lease_node       TEXT REFERENCES nodes(id),
  lease_epoch      INTEGER NOT NULL DEFAULT 0,
  lease_expires_at INTEGER,
  deadline_at      INTEGER,                -- wall-clock cap
  infra_retries    INTEGER NOT NULL DEFAULT 0,
  result_ref       TEXT,                   -- refs/swarm/<run>/j/<job>/<epoch>
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX jobs_ready ON jobs(status, priority DESC, created_at);

CREATE TABLE nodes (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  credential_hash TEXT NOT NULL,           -- per-node secret, hashed; revocable
  is_local       INTEGER NOT NULL DEFAULT 0,
  trusted_integrator INTEGER NOT NULL DEFAULT 0,  -- may run INTEGRATE/VERIFY
  slots_json     TEXT NOT NULL,            -- { implementer: ["vllm/qwen3-coder", …], … }
  max_agent_jobs INTEGER NOT NULL,
  max_verify     INTEGER NOT NULL,
  versions_json  TEXT NOT NULL,            -- { protocol, superswarm, opencode, git, os }
  last_seen_at   INTEGER NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('ONLINE','DRAINING','OFFLINE','REVOKED'))
);

CREATE TABLE usage (                       -- cost accounting, reported per job
  job_id TEXT NOT NULL REFERENCES jobs(id),
  node_id TEXT NOT NULL REFERENCES nodes(id),
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
  cost_micros INTEGER, at INTEGER NOT NULL
);

CREATE TABLE events (                      -- append-only; the ledger
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id     TEXT NOT NULL,
  entity     TEXT NOT NULL,                -- RUN | EPIC | TASK | JOB | NODE
  entity_id  TEXT NOT NULL,
  type       TEXT NOT NULL,                -- LEASED, GATE_FAILED, MERGED, RULING, …
  payload    TEXT,
  at         INTEGER NOT NULL
);
```

Write locks aren't a table. They come from the write globs of `LEASED`
jobs, held in memory and rebuilt from the database at startup. Since the
broker is the only writer, this needs no locking in SQL.

`BlackboardStore` stays an interface, with `node:sqlite` and `bun:sqlite`
adapters. A Postgres adapter is a phase-5 option. Since there is only one
writer, the interface is small: `transaction(fn)` plus typed queries.

---

## 8. Git model

### 8.1 Repositories

- **User repo.** Never written by the swarm, except for the `swarm/<run>`
  branch, which is fetched back at the end or with `/swarm sync`.
- **Exchange repo** `.swarm/exchange.git`. A bare `git clone --local`, made
  at run start, with hardlinked objects so it is cheap. Every swarm ref and
  integration worktree lives here, and it is the only repo served over HTTP.

### 8.2 Refs

| Ref | Written by | Notes |
|---|---|---|
| `swarm/<run>` | scheduler (`INTEGRATE`) | The run branch. Starts at `base_sha` plus the contract commit. |
| `swarm-epic/<run>/<slug>` | scheduler (merge queue) | Forks from `swarm/<run>` once the epic's dependencies are integrated; the ref itself is created at the epic's first merge (for a flat plan, the single epic `main`'s branch exists from the start). Not under `swarm/<run>/`: git can't hold a branch and a branch below it. |
| `swarm-stack/<run>/<NN>-<slug>` | `superswarm stack` | One per integrated epic, at the run-branch commit that merged it, in integration order: the stacked-PR layers. Copied into the user's repository. |
| `refs/swarm/<run>/j/<job>/<epoch>` | a local node holding that lease; for a remote node, the broker when it accepts the result | A job's result. Write-once, one per epoch. |
| `refs/swarm/<run>/in/<job>/<epoch>` | the remote node holding that lease | A remote job's upload: scratch, read only when its result is accepted, then deleted. Refs from refused or failed results, or lost leases, are left as scratch. |

### 8.3 Contract commit

Planning (architect scope, human approved) produces the contract files:
shared types, interfaces, stub implementations that throw, and optionally
contract tests. They're committed to `swarm/<run>` before any epic forks.
Their paths go into `contracts`, and both the plan validator and the scope
guard reject any task whose write globs touch them. A `contract_change`
decision becomes an `ARCHITECT_DECISION` job. If it is approved, the merge
queue commits the new file contents on `swarm/<run>` and, as the same
contents, on every epic still planning or executing (tasks never write
contracts, so this is exact and needs no merge). Every changed tree is
checked before any ref moves; a failing check rejects the change. The run tree is checked with `swarm.verify` and the `Verify` command of every integrated epic. Epics
already in final review meet the change when they integrate; if the merge conflicts only in contract files, the run branch's version wins. The task that
asked starts again on top of it. Contracts change rarely and visibly.

### 8.4 Merge queue (per epic, serialized)

For each task that passed review:

1. Check out the epic tip in an integration worktree. Run
   `git merge --no-ff <head_sha>`. On conflict, escalate as a plan defect.
2. Run the scope guard again (no trust in the node), then the task's
   `verify_cmd` and the epic's `verify_cmd` against the **merged tree**.
3. On success, `git update-ref refs/heads/swarm-epic/<run>/<slug> <merge> <old_tip>`
   (compare-and-swap), then unblock dependents in the same transaction. On
   failure, the task goes back to `FIXING` with the output tail. That counts
   as a fix round, since the task broke something it didn't test.

When every task of an epic is `MERGED`, a `FINAL_REVIEW` (deepReviewer) runs
on `fork_sha..epic tip`, with superagent's single fix dispatch. Then
`INTEGRATE` merges the epic into `swarm/<run>` through a run-level queue,
using the same steps and the run's verify command. Dependent epics fork
next.

The queue can batch later (test N merges together, bisect on failure). That
is a known throughput lever if §1.3's second bottleneck becomes the limit.

### 8.5 Node workspaces

- One cache per (node, repository): `~/.superswarm/cache/<repo-id>.git`,
  partial clone `--filter=blob:none`. Each job runs
  `git fetch origin <sha>` (allowed: `uploadpack.allowAnySHA1InWant` on the
  exchange repo).
- One worktree per task for write jobs, at the same path every round, so a
  resumed OpenCode session finds its directory again; one per job for
  reviews. Each is created detached at the job's start commit and removed
  when the job ends. The agent commits.
  The node pushes `HEAD:refs/swarm/<run>/j/<job>/<epoch>` (a remote node
  pushes to the job's upload ref, `refs/swarm/<run>/in/<job>/<epoch>`).
- `setup_cmd` from the run config runs once per worktree, with a dependency
  cache keyed by lockfile hash. A pool of pre-warmed worktrees is a later
  optimization.

---

## 9. Verification and review pipeline

```text
IMPLEMENT/FIX (node) ──► scope guard (node) ──► task verify_cmd (node) ──► push ref
        ▲                    │ fail                   │ fail (tail 100 lines,
        │                    ▼                        ▼  same session, counts as fix round)
        └──────────────── FIXING ◄────────────────────┘
push ref ──► REVIEW (any node, reviewer slot) ──clean──► merge queue (trusted, §8.4)
                 │ findings                                 │ fail
                 ▼                                          ▼
            FIX round r: r≤3 same session; r=4..5 implementerDeep; r>5 → ESCALATED → ADJUDICATE
```

- **Deterministic first.** Reviewers never spend tokens on a diff that is
  out of scope or fails its own tests.
- The review package is `fork_sha..head_sha`. It's exact, because the job's
  ref holds only that task's commits. This is superagent's existing
  invariant.
- The TDD requirement stays in the implementer prompt. The reviewer checks
  for evidence that the test came first: commit order, and the test failing
  at its first commit. Where cheap, the merge queue can check this
  deterministically by running the new tests against `fork_sha` and
  expecting them to fail.
- Flaky verify: one automatic re-run before a failure counts. Two flakes on
  the same command in one run raise a `RULING` event for the lead (not built
  yet: phase 4).

---

## 10. Security model

**Threat model.** Nodes are machines the user controls. The protections are
against: (1) network attackers between node and broker; (2) a leaked join
token or node credential; (3) LLM agents behaving badly (writing out of
scope, pushing where they shouldn't, running away with cost). Hostile node
operators are out of scope (§2).

| Control | Mechanism |
|---|---|
| Exposure | Loopback by default. `superswarm invite --host <addr>` starts a second, TLS-only listener for nodes on that address (default: the first non-loopback IPv4 address, port 7420) and says so. The admin API stays on loopback. |
| Transport | TLS on the node listener, never plain HTTP. A self-signed cert (made once with `openssl`, naming every invited host) is kept in `.swarm/tls/`. The join token carries its SHA-256 fingerprint, which the node pins for every request and gives git as its only CA. Inviting on a new host makes a new cert, so earlier nodes must join again. |
| Join | Token = base64url(JSON `{ v, id, url, fp, exp }`) + HMAC-SHA256 with `.swarm/secret` (`node:crypto`, no JWT library). Uses are counted by the broker in an `invites` table, not trusted from the token. `superswarm invite --ttl 24h --uses 1`. Not offered through `/swarm`: the token is a credential and the command's output enters the session. |
| Node identity | Joining trades the token for a random per-node credential (`Authorization: Bearer <node>.<secret>`), stored as a SHA-256 hash. `superswarm nodes revoke <name>` clears it and requeues the node's leases. Isolation is per node, not per job: agents running on one node share its credential, so an agent could act on another job that node holds; the merge queue's re-check still applies, and this is within the "machines you control" model. |
| Git writes | `git http-backend` runs against the exchange repo only (`/git/exchange.git`, upload-pack only). A push goes to `/git/push/<job>/<epoch>/exchange.git` (receive-pack only); the broker checks the lease before spawning the backend, which it runs with `REMOTE_USER` and `SWARM_ALLOWED_REF=refs/swarm/<run>/in/<job>/<epoch>`, the job's upload ref. A `pre-receive` hook, set through `core.hooksPath` for these pushes only, rejects every other ref update, including deletes. A remote result must name the job's result ref, and its upload ref must hold the commit it reports; the broker then creates the result ref (create, never move) inside the transaction that checks the lease and records the result. A push still arriving when its lease is lost can change only its upload ref. |
| Git reads | Any authenticated node can fetch. Nodes see the code. That's acceptable under the threat model and documented. A node keeps its credential in its partial-clone cache's config (mode 0600), so git run by an agent in a worktree can fetch missing objects. |
| Protocol | Every node API request carries `x-superswarm-protocol` (git requests do not: they are authenticated by the node credential and confined by the hook). A mismatch gets `426` with the command that runs the broker's version; the node stops. |
| Untrusted results | Node gate results are advisory. The merge queue re-runs scope and verify on a `trusted_integrator` node: the coordinator by default. |
| Agent permissions | Workers run OpenCode in worker mode with superagent's roster permissions: no `subagent`, `edit` limited to the worktree. Containerized jobs are an option for later. |
| Cost | Budgets and caps (§11), plus `/swarm pause` and `/swarm cancel`. |

---

## 11. Model routing, capacity and budget

- **Slots, not tiers.** The swarm reuses superagent's slots (`orchestrator`,
  `oracle`, `implementer`, `implementerDeep`, `reviewer`, `deepReviewer`,
  `docReviewer`) and adds `lead`. The run config maps each slot to an
  **ordered list** of acceptable models:

  ```jsonc
  { "swarm": { "models": {
      "implementer": ["vllm/qwen3-coder-30b", "anthropic/claude-haiku-4-5"],
      "reviewer":    ["anthropic/claude-sonnet-4-5"],
      "lead":        ["anthropic/claude-sonnet-4-5"],
      "deepReviewer":["anthropic/claude-opus-4-5"] } } }
  ```

  A node can serve a slot if it has one of those models (checked with
  `opencode models` at join time and on each heartbeat). A job runs on the
  first model in the list that the leasing node has. The model used is
  recorded on the job, so a review can say what produced the code.
  Phase 2 status: not built. Every job uses its roster agent's model
  (`agents.models`), the lead and architect use `oracle`'s; slot lists come
  with remote nodes (phase 3), where they matter.
- **Capacity:** per node, `maxAgentJobs` and `maxVerify`. Per provider,
  `swarm.providers.<id>.maxConcurrent` across the swarm (phase 4). That
  second cap is the one that keeps you clear of rate-limit storms.
- **Budget:** per run, in USD and tokens (`start --budget-usd/--budget-tokens`,
  default `swarm.budget`). Nodes report usage per job, taken from OpenCode
  session totals. At 80% of budget the run emits a warning event, once. At
  100% it sets `PAUSED` and leases nothing new. Running jobs finish and the
  merge queue keeps going. `resume --budget-usd +N` raises it; a resume that
  leaves the run over budget is refused.

---

## 12. Packaging and host integration

**Repository layout.** This is a fork of superagent with one new top-level
layer, so superagent can be merged in with few conflicts:

```text
superswarm/                  (fork of superagent; upstream remote kept)
├── core/  skills/  .opencode/  claude-code/  …   # superagent, minimally touched
├── skills/swarm-execution/  # new skill: backend choice, run lifecycle
├── swarm/
│   ├── broker/      server.js  scheduler.js  store/{sqlite-node,sqlite-bun}.js
│   │                git-http.js  merge-queue.js  mcp.js  packets.js
│   ├── node/        daemon.js  runner-opencode.js  workspace.js  gate.js  profiler.js
│   ├── protocol.js  # versioned message shapes, shared by broker and node
│   └── cli.js       # superswarm broker | join | status | doctor | invite
└── docs/swarm.md
```

- **Language:** JavaScript with JSDoc types and `// @ts-check`, with no
  build step, like superagent. **Runtime:** the broker and node run on
  Node ≥ 22.13 (`node:sqlite`). Bun (`bun:sqlite`) is deferred until a
  user needs it.
  **Dependencies:** none at runtime.
- **Coordinator interface: OpenCode only (decision 2).** Phase 1 ships the
  `superswarm` CLI, the `swarm-execution` skill (which runs the CLI through
  its `scripts/swarm` wrapper) and a `/swarm …` slash command. The plugin
  registers agents, skills and commands but no tools, so the agent drives
  the swarm through the skill's script; plugin tools can follow if
  OpenCode's tool API suits. Phase 2 adds the panel's Swarm section, `stack`
  and `rulings`. All of these are
  thin calls to the broker's HTTP API. Keeping
  the tool logic in the broker, behind a versioned API, leaves room to add
  an MCP endpoint (`/mcp`) later as a Claude Code coordinator without
  changing the broker.
- **Workers:** a `Runner` interface. v1 is `runner-opencode` (headless
  `opencode serve`, loading this package in **worker mode** so the
  implementer and reviewer prompts and permissions are superagent's own).
  A `claude -p` runner is deferred along with the rest of Claude Code
  support.
- **Version handshake:** nodes send `{protocol, superswarm}`. The broker
  refuses leases to a node on a different protocol major version, and warns
  when the plugin versions differ.
- **Panel:** superagent's sidebar panel gets a `Swarm` section (run status,
  epics with progress, running jobs, rulings, spend against budget), read
  from `.swarm/panel.json`, which the broker rewrites when the latest run
  changes. The TUI polls the file, as it does the board snapshot.

---

## 13. Onboarding

1. **Install:** the same as superagent (`plugins: ["github:taylorelley/superswarm"]`).
   Nothing starts at load.
2. **First swarm run:** `swarm-execution` calls `swarm_start`. The plugin
   starts the broker if it isn't running (loopback, `.swarm/` created and
   git-ignored). The broker registers its built-in local node.
3. **Add a machine:** `superswarm invite [--host H] [--port P]`, in a
   terminal, binds the node listener, creates the TLS cert if needed, and
   prints:
   `npx github:taylorelley/superswarm join https://100.64.0.12:7420 --token …`
4. **Join** runs preflight checks (`git ≥ 2.38`; the OpenCode server at
   `--opencode-url` answers), profiles the machine (CPUs, memory, suggested
   slots), prints what it found and asks for confirmation (`--yes` skips it).
   Then it works in the foreground; `superswarm node` restarts it later.
   The repository's job settings (`verify`, `setup`, …) come from the broker
   at register. `--daemon` (a systemd user unit or launchd agent) is phase 4.
   `superswarm doctor` on a node checks each broker it joined: reachable,
   same certificate, same protocol. Join never installs OpenCode: it says
   what is missing.

---

## 14. Failure modes

| Failure | Behaviour |
|---|---|
| Node dies mid-job | Lease expires and job → `READY`, `infra_retries+1`. More than 3 → `ESCALATED (INFRA)`. |
| Node partitioned, keeps working | Its lease expires and the job runs elsewhere at a new epoch. The old epoch's push and result get `409`; its next heartbeat reports the lease lost and the node aborts the job. |
| Broker killed | On restart, leases get a grace period and nodes renew. Merged work is in the exchange repo and the database. Integration worktrees are rebuilt. |
| Coordinator laptop sleeps | Nodes retry with jittered backoff, and running jobs carry on locally. On wake, grace and renewal apply. |
| Merge conflict in queue | Plan defect → `ADJUDICATE` (revise, split, or a ruling). Never auto-resolved. |
| Merged tree fails verify | Task → `FIXING` with output. Counts as a fix round. |
| Scope violation | The node gate rejects before push. If it is somehow pushed, the queue rejects it. → `FIXING` with the list of offending paths. |
| Contract needs to change | `contract_change` → `ARCHITECT_DECISION` → commit to run branch → merge into running epics. |
| Budget exhausted | Run `PAUSED`. Panel and `/swarm status` say why. `/swarm resume --budget +$20`. |
| Provider rate-limited | Per-provider cap; failed requests back off inside the runner. Repeated 429s lower that provider's cap automatically for the run. |
| Node version mismatch | Protocol mismatch: `426` on every request, so no leases; the node stops and prints the upgrade command, as does `doctor`. |
| Node revoked | `401` on its next request: no fetch, push or lease. Its leases are requeued at once and the node process stops. |

---

## 15. Roadmap (re-sequenced, each phase with exit criteria)

**Phase 0 — Fork.** Import superagent into this repo with history, keep an
`upstream` remote, rename the package and plugin id to `superswarm`, and
keep the superagent test suites green.
*Exit:* both host test suites pass, and the plugin loads as `superswarm`.

**Phase 1 — Durable local substrate (one epic).** Broker process, SQLite
store, scheduler (leases, fencing, locks, critical-path priority),
exchange repo, built-in local node, `runner-opencode`, gates, review jobs,
merge queue, the `superswarm` CLI, the `swarm-execution` skill and
`/swarm`. Plan: `docs/superagent/plans/2026-12-09-swarm-phase-1.md`. A flat superagent plan runs as one
epic.
*Exit:* a 10-task plan runs end-to-end with 4 concurrent workers. `kill -9`
on the broker mid-run, then a restart, redoes no merged task. A deliberate
out-of-scope write is rejected. Two tasks with overlapping write globs never
lease at the same time.

**Phase 2 — Hierarchy.** Epic layer in `writing-plans`, contract commit,
`PLAN_EPIC`, `ADJUDICATE` and `ARCHITECT_DECISION` jobs with schemas, epic
dependencies, run-level integration, stacked-PR finish, budgets, panel.
Plan: `docs/superagent/plans/2026-12-09-swarm-phase-2.md`.
*Exit:* a 3-epic plan with one cross-epic contract finishes as 3 stacked
PRs. A forced escalation produces a recorded ruling. A budget cap pauses the
run.

**Phase 3 — Remote nodes.** TLS, join tokens, node credentials, git
smart-HTTP with the ref ACL, partial-clone workspaces, dependency cache,
`join` / `doctor` / `invite`, protocol versioning.
Plan: `docs/superagent/plans/2026-12-09-swarm-phase-3.md`.
*Exit:* local node plus 2 remote Linux/macOS nodes. Pulling a node's network
mid-job leads to the job being reaped and re-run, and the stale push being
rejected. A revoked node can't fetch.

**Phase 4 — Operations.** `--daemon` units, profiler suggestions,
pre-warmed worktree pool, merge-queue batching, optional LLM gateway.

**Phase 5 — Scale, evidence-driven.** A benchmark harness (synthetic plans,
mock models) that measures queue latency, lease throughput and git serving.

**Later — Claude Code.** An MCP coordinator endpoint on the broker, a
`claude -p` runner, and Claude Code panel rows. Not scheduled (decision 2).
Postgres, Redis or NATS adapters only if that benchmark shows SQLite or a
single broker is the bottleneck.

---

## 16. Decisions (owner, 2026-12-09)

| # | Question | Decision |
|---|---|---|
| 1 | Fork shape | **Keep the full superagent tree** and add `swarm/`. Upstream stays a git remote and is merged in, not rebased (see `AGENTS.md`). |
| 2 | Claude Code | **Not supported for now.** Superswarm is OpenCode-only. The inherited `claude-code/` tree stays and its tests stay green, so upstream merges stay clean, but it isn't advertised and gets no swarm features. The MCP coordinator and `claude -p` runner are deferred (§15, "Later"). |
| 3 | Language and build | JavaScript with JSDoc and `// @ts-check`, no build step. |
| 4 | Name | `superswarm` for the package, OpenCode plugin ids, repository, update target, CLI and panel brand. Internal superagent names (agent, skill namespace, config file, state directories) stay as they are, to keep upstream merges cheap. Superswarm therefore replaces superagent and can't be installed beside it. |
| 5 | Human gates | The human approves the spec and the epic-level plan once. Each epic's task plan written by its lead is reviewed by `plan-reviewer` and approved automatically; a task plan the human names with `**Plan:**` is checked mechanically at start, not reviewed by `plan-reviewer`. |
| 6 | Threat model | Nodes are machines the user controls (§10). |
