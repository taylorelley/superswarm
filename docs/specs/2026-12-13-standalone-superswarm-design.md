# Standalone Superswarm: a general swarm engine with superagent as a workflow pack

**Status:** Accepted 2026-12-13, with the decisions in §10.

**Supersedes:** decisions 1, 2 and 4 in §16 of
`2026-12-09-superswarm-design.md` (fork shape, Claude Code, naming), and the
proposal in issue #4 ("Merge the swarm backend upstream into superagent as an
optional execution backend").

**Grounding:** checked against `superswarm` at `2026.12.4` and `superagent`
at `2026.12.1`. Superswarm's merge base with superagent `main` is superagent's
current tip (`b9649c4`), so the fork is up to date.

---

## 1. Why change direction

Issue #4 points at a real problem. Superswarm forks superagent and keeps
superagent's internal names (`superagent.json`, the `superagent:` skill
namespace, `.superagent/`, `SUPERAGENT_*`). So the two cannot be installed
side by side, every upstream change has to be merged into the fork, and
Claude Code support exists only in superagent.

Issue #4 fixes this by moving `swarm/` into superagent as
`"execution": "swarm"`. That fixes the fork, but it ties the swarm to one
workflow: software delivery with brainstorm, plan, TDD, review and stacked
PRs. Most of the swarm layer does not need that workflow:

| Part of `swarm/` | Depends on the superagent workflow? |
|---|---|
| Blackboard, migrations, event log (`store.js`, `schema.js`, `records.js`) | Only the table and status names |
| Leases, fencing epochs, heartbeats, deadlines, infra retries (`scheduler.js`, `broker/`) | No |
| Budgets, provider caps, pause, resume, cancel | No |
| Broker process, idle exit, HTTP API, panel snapshot | No |
| Remote nodes: invites, join tokens, pinned TLS, credentials (`remote/`) | No |
| Node daemon, semaphores, runner interface (`node/daemon.js`, `runner-opencode.js`) | No. The runner is already pluggable (`swarm.runner`). |
| Write-glob scheduler locks | No (they are claims on resources) |
| Job kinds `IMPLEMENT`, `FIX`, `REVIEW`, `RE_REVIEW`, `FINAL_*`, `PLAN_EPIC`, `ADJUDICATE` (`transitions.js`) | **Yes** |
| Run plan format: epics, contracts, task plans (`run-plan.js`, `plan.js`) | **Yes** |
| Exchange repo, per-epoch refs, merge queue, contract commits (`broker/integrator.js`, `git.js`, `remote/git-http.js`) | **Yes** (git is the artifact store for code) |
| Scope gate, setup cache, verify commands (`gate.js`, `node/workspace.js`) | **Yes** |
| Worker prompts and report parsing (`node/prompts.js`) | **Yes** |

Code outside `swarm/` that `swarm/` imports: `core/ownership.js` (glob
matching) in four files, and `.opencode/lib/config-schema.js` and
`.opencode/lib/paths.js` in `cli-main.js`. Superswarm's other changes to
the superagent tree are small: config defaults, the `/swarm` command, the
panel's Swarm section, the update target, and the epic layer in
`writing-plans`.

So the swarm is an engine plus one workflow. This spec separates them.

## 2. Proposal

1. **Superswarm becomes a standalone project.** It stops being a fork. It
   drops the inherited superagent tree, uses its own names everywhere, and
   installs side by side with superagent.
2. **The engine knows nothing about a particular workflow.** It runs a
   graph of work items and jobs, with leases, budgets, locks, decisions,
   nodes and an artifact store. A **workflow pack** says which jobs exist,
   what goes into them, what they must return, and what happens next.
3. **The superagent workflow is a pack, optional and fully supported.** It
   contains today's behaviour: epics, contracts, the review and fix loop,
   lead rulings, the merge queue and stacked PRs. **The pack is maintained
   in the superagent repository**, alongside the agents, prompts and skills
   it uses. Superagent is a separate install from `taylorelley/superagent`,
   and superswarm loads the pack from that install, so the superagent
   workflow is always the current one. Superswarm keeps no copy.
4. **Other workflows need no code.** A declarative pack format covers
   fan-out, review, bounded revision and a combining step, with a plain
   file artifact store, so non-coding work (document review, research,
   analysis, translation, test-case drafting) can use the swarm.

```mermaid
flowchart TB
    subgraph superswarm["superswarm (standalone)"]
      E[Engine: blackboard, scheduler, leases, budgets,<br/>locks, decisions, events]
      B[Broker process + HTTP API]
      N[Nodes: local and remote, TLS, runners]
      A[Artifact stores: files, git]
      P1[Pack: pipeline<br/>declarative, built in]
      L[Pack loader]
      H[Hosts: OpenCode plugin, Claude Code plugin]
    end
    subgraph SA["taylorelley/superagent (separate install)"]
      P2[Pack: superagent<br/>optional]
      R[Agents, skills, plan format]
    end
    L -- loads --> P2
    P2 --- R
    E --- B --- N
    E --- A
    P1 --> E
    L --> E
    H --> B
```

## 3. The engine

### 3.1 Concepts

| Concept | Today | Engine (general) |
|---|---|---|
| Run | `runs` | Unchanged, plus `workflow` (pack id and version) and `plan_path`. |
| Group | `epics` | A set of items with dependencies on other groups and an optional final stage. Status is engine-level; the pack keeps its own `phase`. |
| Item | `tasks` | A unit of work with a brief, **claims** (see §3.3), dependencies, a round counter and a pack-defined `phase`. |
| Job | `jobs` with a fixed `kind` list | `kind` is a pack-defined string. The engine still owns leases, epochs, deadlines, infra retries, priority and usage. |
| Decision | `ADJUDICATE`, `ARCHITECT_DECISION`, human rulings | A pack names decision points and the allowed outcomes; the engine routes each one to an adjudicator job or to a human and records it as a ruling. |
| Artifact | A git ref per job epoch | A store chosen by the pack: `files` or `git` (§3.4). |
| Gate | Scope check and `verify_cmd` | A list of deterministic checks a pack attaches to a job kind: output schema, scope, command, size cap. |

Item and group states, and job kinds, belong to the pack. Schema 4 (phase
B, as built) drops the `CHECK` lists that hard-coded superagent's states and
kinds; the engine reads only job states (`READY`, `LEASED`, `DONE` and so
on), which stay its own, and run states. The tables keep their names
(`tasks` for items, `epics` for groups) and no separate `phase` column was
needed: the pack's state is the item's `status`. Renaming the tables would
have meant rewriting every query in the pack while it moves between
repositories, for no change in behaviour.

### 3.2 The pack interface

> **Phase A result (2026-12-13).** The interface as built is the hook list
> in `swarm/workflows.js` (`WorkflowPack`), engine API 1. It is coarser
> than the sketch below: the pack's hooks run inside the scheduler's
> transaction with the store (`initRun`, `claimConflict`, `prepareLease`,
> `applyResult`, `onJobFailed`, `cancelRun`, `afterResume`, `describeRun`,
> `retry`), the pack owns its own background worker (`createIntegrator`,
> the merge queue for superagent), and it runs its jobs on the node
> (`runJob`). A pack imports engine code only from `swarm/pack-api.js`.
> Moving today's code behind this interface needed no behaviour change; the
> declarative action set below is the target for phase C, when a second
> pack (`pipeline`) shows which parts are really shared.

A pack is an ES module (JavaScript, JSDoc, `// @ts-check`, no runtime
dependencies, as now). Transitions stay **pure and declarative**: they
return actions, and the broker applies them in one transaction. That keeps
the single-writer rule (design §1.2 C8) and keeps packs testable without a
broker.

```js
// @ts-check
/** @type {import('superswarm/pack').WorkflowPack} */
export default {
  id: 'superagent',
  version: '1.0.0',
  engine: '^1',                  // engine API range this pack was built for
  artifacts: 'git',              // or 'files'

  plan: {
    detect: (text) => boolean,   // is this a plan this pack reads?
    parse: (text) => RunGraph,   // groups, items, deps, claims, contracts
    check: (graph) => Problem[], // plan-time checks, shown before approval
  },

  jobs: {
    IMPLEMENT: {
      role: 'implementer',       // a role the pack maps to an agent (§4.2)
      deadlineMinutes: 45,
      workspace: 'write',        // none | read | write
      prompt: (packet) => string,
      parse: (reply, files) => Result,  // schema-checked; one in-session retry
      gates: ['scope', 'verify'],
    },
    // REVIEW, FIX, RE_REVIEW, FINAL_REVIEW, FINAL_FIX, PLAN_EPIC, ADJUDICATE, ...
  },

  // Pure. Returns actions: createJob, setPhase, completeItem, escalate,
  // enqueueIntegration, recordRuling, requestDecision, finishGroup, failRun.
  onStart: (ctx) => Action[],
  onJobResult: (ctx, job, result) => Action[],
  onDecision: (ctx, decision) => Action[],
  onIntegrated: (ctx, group, result) => Action[],

  integrate: { mode: 'merge-queue' },   // or 'collect' for the files store
  finish: (ctx) => FinishReport,        // e.g. the stacked-PR list
};
```

The engine supplies `ctx`: read-only views of the run, group, item, prior
rulings, budget and config. It never passes a database handle.

### 3.3 Claims instead of write globs

The scheduler lock becomes a **claim**: a set of resource keys an item
holds while one of its jobs is leased. A `git` pack claims path globs, so
today's glob-overlap rule is unchanged. A `files` pack claims output
names, or nothing when items are independent. Overlap is decided by the
store (`globsOverlap` for `git`, exact match for `files`). The glob helpers
move from superagent's `core/ownership.js` into `swarm/` so the engine has
no superagent import.

### 3.4 Artifact stores

| Store | What a job returns | Integration | Used by |
|---|---|---|---|
| `files` | Files written to a job directory, stored content-addressed under `.superswarm/artifacts/`, plus the JSON result | `collect`: a pack-defined combine job (or none) reads the accepted outputs and writes the group's output | `pipeline` and other non-code packs |
| `git` | Commits on a per-epoch ref in the exchange repo (today's model) | `merge-queue`: serialized `merge --no-ff`, verify the merged tree, compare-and-swap the group ref (today's model) | `superagent` |

Remote nodes already move git data over smart-HTTP with a ref ACL. The
`files` store adds two endpoints with the same lease and epoch fencing:
`GET /api/jobs/:id/inputs/*` and `PUT /api/jobs/:id/outputs/*`, with a size
cap per job. Nodes never read another job's outputs unless the pack lists
them as inputs.

### 3.5 Runners

The runner interface already exists. Planned runners:

| Runner | Status | Notes |
|---|---|---|
| `opencode` | Exists | Drives `opencode serve` over HTTP. Agents come from whichever plugins that server loads. |
| `claude` | New | Runs `claude -p` headless with an agent type and a working directory. Needed for the Claude Code path that issue #4 asks for. |
| module path | Exists | For tests and custom runners. |

A node reports the runners it has and the agents each one offers (from
`/api/agent` on OpenCode; from the installed plugins for Claude Code). The
broker leases a job only to a node that can run the job's agent. The node
record already carries `versions_json` and `slots_json`; this extends them.

### 3.6 What stays exactly as it is

Leases, heartbeats and epochs; infra retries apart from quality rounds;
budgets and the 80% warning; provider caps; the broker's own process,
pidfile, lock and idle exit; loopback by default; invites, join tokens,
pinned TLS and credential revocation; the event log; the restart guarantee
that no merged or accepted work is redone. The remote-node review fixes
from PR #3 carry over unchanged.

## 4. The superagent pack

### 4.1 Where it lives

The pack lives in the superagent repository (proposed path `swarm-pack/`,
exported as `superagent/swarm-pack`) and is released with superagent. It is
plain JavaScript with no dependencies and imports nothing from superswarm:
it only implements the interface in §3.2. Superagent works the same whether
or not superswarm is installed; the pack is dead code until superswarm
loads it.

Phase A built the pack inside superswarm (`packs/superagent/`) so it could
be separated from the engine with the current tests in place. Phase B moved
it to superagent's `swarm-pack/`; superswarm keeps no copy. Superswarm's
`tests/swarm` still tests it, against a superagent checkout in
`.deps/superagent` (`run-tests.sh` links `SUPERAGENT_DIR` there or clones
superagent), and superagent's CI runs that suite against its own checkout.

What goes into the pack: everything in the "Yes" rows of §1 except the git
mechanics. `transitions.js`, `run-plan.js`, `plan.js`, `gate.js` (scope
rules) and `node/prompts.js` move into it. The exchange repo, per-epoch
refs, ref ACL and merge queue are general git machinery, so they stay in
superswarm as the `git` store (§3.4), which any code-producing pack can
use. The pack names `artifacts: 'git'` and `integrate: { mode:
'merge-queue' }` and supplies the verify and setup commands.

### 4.2 Always current: how superswarm loads it

Superagent is installed separately, from its repository, in the usual way
(`opencode plugin add github:taylorelley/superagent`, or `/plugin install
superagent@superagent` in Claude Code). Superagent's own update checker
keeps it current. Superswarm never installs, pins or vendors it.

At broker start, and again at the start of each run, the pack loader finds
the installed superagent and imports its pack:

1. `packs.superagent` in `superswarm.json`, if set: a path to the pack
   module or to a superagent directory (development checkouts). When it is
   set, nothing else is tried.
2. `SUPERSWARM_SUPERAGENT_PACK`, the same kind of path (the tests use it).
3. Superagent installed with npm under OpenCode's config directory
   (`$OPENCODE_CONFIG_DIR` or `~/.config/opencode`, `node_modules/superagent`),
   the fallback superagent's install guide gives.
4. OpenCode's plugin cache (`$XDG_CACHE_HOME` or `~/.cache`,
   `opencode/node_modules/superagent`). This path is from OpenCode's
   behaviour as observed, not from its documentation: confirm it against a
   real `opencode plugin add` install.
5. A superagent checkout in superswarm's own `.deps/superagent/`.

Claude Code's plugin locations are left to phase D, when superswarm runs
there. `superswarm doctor` reports the pack it loaded and from where, or
every place it looked.

A run records the pack version it started with (`runs.workflow`, for
example `superagent@2026.12.5`).

**Compatibility without pinning.** Instead of a version range on
superagent, the pack declares the engine API it implements (`engine: '^1'`).
The loader refuses a pack whose engine major does not match, with a message
saying which side to update. Superswarm keeps the engine API stable within
a major version, and superagent's CI runs the pack against the published
engine interface (§6, change 2), so a normal superagent update cannot
silently break a run.

**Updates during a run.** A broker runs the one pack version it loaded.
Each run records the version it runs under (`runs.workflow_version`). When
a broker starts with a newer version, each unfinished run moves to it at a
safe point (no job of that run leased) and the change is in the event log
(`WORKFLOW_UPDATED`); until then its leased jobs finish as before. A node
that reports a different version of the pack gets no jobs (the broker logs
why when it connects); a node that reports none, a superswarm from before
packs, is trusted as before. A pack that cannot read a run's state should
refuse in `initRun`/`applyResult` rather than guess; nothing yet checks
that automatically.

**Nodes.** Worker nodes need superagent installed too, because the workers
are superagent's agents, and they run the pack's job code. Phase A showed
that this cannot move to the broker: a job is a multi-turn conversation in
one agent session on the node's worktree (gate failures go back to the same
session, the lead and plan reviewer go several rounds, a bad decision gets
one retry in the same session). So each node loads the pack from its own
superagent install, as the broker does. Each node reports its pack version
and the agents it offers when it joins. The broker leases a superagent job
only to a node with the same pack version as the run and the job's agent;
a node on another version gets a `doctor` warning and no jobs from that
run, until it updates superagent.

| Needs | Comes from |
|---|---|
| The pack: plan reader, job kinds, prompts, transitions, scope rules | superagent, `superagent/swarm-pack` |
| Agents: `implementer`, `implementerDeep`, `task-reviewer`, `deepReviewer`, `oracle`, `plan-reviewer` | superagent's roster, on each node's host |
| Skills: brainstorming, writing-plans, finishing-a-development-branch, using-stacked-prs | superagent; the human-facing workflow runs there unchanged |
| Run plan format (the epic layer) | superagent's `writing-plans` |
| Model routing per slot | `superagent.json`, read by superagent |
| Exchange repo, merge queue, leases, budgets, nodes | superswarm |

### 4.3 How superagent hands work to the swarm

Superagent's `AGENTS.md` already allows a skill to shell out to a tool the
user may have, if it detects the tool at runtime and works fully without it
(as `using-stacked-prs` does with `gh-stack`). The handoff uses that rule:

- superagent's execution step (the `swarm-execution` choice now in
  superswarm) checks for a `superswarm` CLI;
- if present and the plan is large, has epics, or has remote nodes, it
  offers the swarm and explains the choice in one line;
- otherwise it runs waves (SDD) as today.

So superagent never depends on superswarm, and superswarm depends on
superagent only when a superagent run is started.

## 5. The `pipeline` pack: workflows without code

A built-in pack, `pipeline`, reads a workflow file written in Markdown with
fields, to match the plan files both projects already use (decision 3).

```markdown
# Workflow: Policy gap review

**Store:** files
**Budget:** $40

## Stage draft
**Role:** analyst
**Each:** item
**Prompt:** Review {{item.input}} against checklist.md. List each gap with the clause it fails.
**Returns:** gaps.json (schema: schemas/gaps.json)

## Stage review
**Role:** reviewer
**Each:** item
**Prompt:** Check the gaps in {{draft.gaps.json}} against {{item.input}}. Approve, or list what is wrong.
**Rounds:** 3 (back to draft with findings)

## Stage combine
**Role:** writer
**Once:** after all items
**Prompt:** Combine every approved gaps.json into one report, grouped by clause.
**Returns:** report.md

## Items
- `inputs/policies/*.md`
```

The `pipeline` pack turns this into a run graph: one item per input, one
job per stage, the review and revise loop bounded by **Rounds**, a combine
job when every item is done, and an escalation to a human when rounds run
out. Roles map to agents in `superswarm.json`, so the same file runs on
OpenCode or Claude Code nodes.

Packs needing logic a file cannot express (for example, an adjudicator that
splits items) are written in JavaScript against §3.2.

## 6. Changes to superagent

Each stands alone, and none needs superswarm to be installed:

1. **Run plans in `writing-plans`.** Move superswarm's epic-layer change to
   `skills/writing-plans/SKILL.md` (79 changed lines) upstream, so both wave
   execution and the swarm read the same plan. A flat plan stays valid.
2. **The swarm pack** (§4.1) at `swarm-pack/`, exported as
   `superagent/swarm-pack`, with its tests. Superswarm publishes the engine
   interface as a small, dependency-free typings and conformance module
   that superagent's CI fetches from a superswarm release tag and runs the
   pack against, so a superagent change that breaks the pack fails there.
3. **Runtime detection in the execution step** (§4.3). Offer the swarm when
   `superswarm` is on `PATH`; work fully without it.
4. **A stable roster and report contract.** Document the roster keys and
   report status lines (`**Status:** DONE` and the rest) the pack relies on.

## 7. Naming and layout

| Today (fork) | Standalone |
|---|---|
| `superagent.json` `swarm` section | `superswarm.json` (project and global, same lookup rules) |
| `.swarm/` | `.superswarm/` |
| `SUPERAGENT_*` | `SUPERSWARM_*` |
| `superagent:` skill namespace, `superagent` agent | `superswarm:` namespace; no agent of its own. The coordinator is whatever agent the user is talking to. |
| `.opencode/plugins/superagent.js` and the inherited tree | `hosts/opencode/` (plugin, `/swarm` command, panel) and `hosts/claude-code/` (plugin, `/swarm` command, MCP server to the broker) |

```text
superswarm/
├── swarm/           engine: store, schema, scheduler, broker, node, remote, runners
├── stores/          files.js  git.js (exchange repo, ref ACL, merge queue)
├── packs/
│   ├── loader.js    finds and checks packs, including superagent's
│   └── pipeline/    declarative pack, parser, examples
├── hosts/
│   ├── opencode/
│   └── claude-code/
├── skills/          superswarm:running-a-swarm, superswarm:writing-workflows
├── docs/
└── tests/
```

The inherited `core/`, superagent's skills, `.opencode/prompts/` and the
roster leave this repository. `AGENTS.md` drops the upstream-sync rules.

## 8. Migration for current superswarm users

- `superswarm migrate` moves `.swarm/` to `.superswarm/`, copies the `swarm`
  section of `superagent.json` into `superswarm.json` (and leaves
  `superagent.json` otherwise untouched), and runs schema version 4.
- Schema 4 rebuilds `epics`, `tasks` and `jobs` without their status and
  kind `CHECK` lists (keeping every row and reference) and adds
  `runs.workflow` and `runs.workflow_version`. Existing runs get
  `workflow = 'superagent'` and move to the loaded pack version at their
  next safe point.
- Users install superagent separately from its repository, since the fork's
  copy is gone. `doctor` says so, with the install command for their host.
- A run that is executing during the upgrade resumes on the new version;
  the restart guarantee applies as for any broker restart. Recommend
  finishing or pausing runs first anyway.

## 9. Phases, each with an exit check

| Phase | Work | Exit check |
|---|---|---|
| A. Separate in place (**done 2026-12-13**) | Define the pack interface. Move the superagent workflow into `packs/superagent/` behind it, with the git mechanics left in the engine as the `git` store. Move the glob helpers into `swarm/`. No renames yet. | `tests/swarm` passes with only import paths changed and the pack passed to `createScheduler`. `swarm/` imports nothing from `core/` or `packs/superagent/`, and from `.opencode/` only the config loader that phase B replaces (`tests/swarm/boundary.test.mjs`). |
| B. Stand alone (**built 2026-12-13; live check pending**) | Move the pack to superagent (changes 1, 2 and 4 in §6). Point the pack loader at the installed superagent, and add the engine conformance module. Give the pack's imports of `swarm/pack-api.js` a home that works from another package (passed in at load, or a published module). Rename the engine's `tasks`/`epics` tables to items and groups and drop their status `CHECK` lists (schema 4). Record the pack version per run and route jobs by node pack version. Rename to §7. Remove the inherited tree. Add node agent routing. Add `superswarm migrate`. | Superswarm and superagent install side by side in OpenCode. A superagent run plan runs on the swarm, loading the pack from the installed superagent, with the same behaviour as today. Updating superagent mid-run switches at a safe point. Migration tested on a phase 3 database. |
| C. General workflows | `files` store and its fenced endpoints. `pipeline` pack and its format. Two worked examples, one non-coding. | A `pipeline` run with remote nodes, a restart mid-run, a review loop that hits its round limit, and a budget stop. |
| D. Claude Code | `claude` runner. Claude Code host plugin with an MCP server to the broker. Change 3 in §6. | The superagent pack runs with Claude Code as coordinator and as worker, and the `pipeline` example does too. |

Phase A is the low-risk part and comes first.

**Phase B as built.** The pack is in superagent (`swarm-pack/`) and
superswarm finds it in the installed superagent (§4.2). Packs read the
engine API from `globalThis` at load. Schema 4 drops the status lists and
records the pack and its version per run; a run adopts a new version at a
safe point, and a node on another version gets no jobs. `superswarm.json`,
`.superswarm/` and `superswarm migrate` are in. The inherited superagent
tree is gone: superswarm's OpenCode plugin is `plugin/` (the
`swarm-execution` skill, `/swarm`, its own sidebar panel). Not yet done:
the table renames (`tasks`/`epics` keep their names, §3.1), node agent
routing (nodes report pack versions, not agents), and the exit check
against a real OpenCode with both plugins installed, which also confirms
the plugin cache path in §4.2.

## 10. Decisions (owner, 2026-12-13)

| # | Question | Decision |
|---|---|---|
| 1 | Where the superagent pack lives | **In the superagent repository**, pulled from there so it is always current (§4.1, §4.2). Superswarm keeps no copy after phase B. |
| 2 | How superswarm gets superagent | **Separate install** from `taylorelley/superagent`, updated by superagent's own update checker. No pinning or vendoring. |
| 3 | `pipeline` workflow format | **Markdown** with fields (§5). |
| 4 | Issue #4 | **Closed** in favour of this spec. |
| 5 | Package and CLI names | `superswarm` (assumed; unchanged). |

## 11. Risks

- **The pack interface could leak.** Today's transitions reach into git
  details (fork SHAs, merge results). If the action set in §3.2 cannot
  express them cleanly, phase A shows it before anything is renamed, which
  is why phase A comes first.
- **Version drift with superagent.** Superagent is always current, so a
  change there reaches users without a superswarm release. The pack lives
  with the code it depends on, superagent's CI runs it against the engine
  conformance module, the loader checks the engine major, and a run switches
  pack versions only at a safe point.
- **Engine API changes.** A breaking engine change now needs a coordinated
  superagent release. Keep the action set in §3.2 small and additive, and
  bump the engine major only with a matching superagent pack ready.
- **Install locations.** The loader depends on where each host installs
  plugins, which superswarm does not control. `packs.superagent` (or
  `SUPERSWARM_SUPERAGENT_PACK`) is the fallback, and `doctor` reports where
  it looked.
- **Generic means more ways to misuse it.** A `pipeline` run can fan out
  over any input. Budgets and provider caps stay mandatory defaults, and
  the `files` store's size caps apply per job.
