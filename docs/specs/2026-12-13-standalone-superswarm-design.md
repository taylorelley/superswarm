# Standalone Superswarm: a general swarm engine with superagent as a workflow pack

**Status:** Proposed 2026-12-13. Not yet accepted.

**Supersedes, if accepted:** decisions 1, 2 and 4 in §16 of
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
   lead rulings, the merge queue and stacked PRs. Its agents, prompts and
   skills come from superagent itself, installed from
   `taylorelley/superagent`, not from a copy in this repository.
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
      P2[Pack: superagent<br/>optional]
      H[Hosts: OpenCode plugin, Claude Code plugin]
    end
    SA[(taylorelley/superagent<br/>installed as normal)]
    P2 -- uses agents, skills, plan format --> SA
    E --- B --- N
    E --- A
    P1 --> E
    P2 --> E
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

Engine statuses become generic. Items: `BLOCKED`, `READY`, `ACTIVE`,
`DONE`, `ESCALATED`, `CANCELLED`. Groups: `BLOCKED`, `ACTIVE`, `FINISHING`,
`DONE`, `ESCALATED`, `ABORTED`. The pack's own state (for superagent:
`IMPLEMENTING`, `IN_REVIEW`, `FIXING`, `QUEUED` and so on) lives in a
`phase` column the engine stores but does not read. This removes the `CHECK`
lists that today hard-code superagent's states into the schema.

### 3.2 The pack interface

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
  requires: { superagent: '>=2026.12.1 <2027' },  // checked by doctor and on node join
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

### 4.1 What moves into it

Everything in the "Yes" rows of §1: `transitions.js`, `run-plan.js`,
`plan.js`, `broker/integrator.js`, `gate.js`, `node/workspace.js`,
`node/prompts.js`, and the git parts of `remote/`. These move to
`packs/superagent/` with their tests. Behaviour does not change; the
current `tests/swarm` suite must pass against the pack as the acceptance
check.

### 4.2 How it pulls from superagent

Superswarm does not copy superagent. The pack uses superagent as it is
published:

| Needs | Comes from | How |
|---|---|---|
| Agents: `implementer`, `implementerDeep`, `task-reviewer`, `deepReviewer`, `oracle`, `plan-reviewer` | The superagent plugin, installed on the coordinator and on each worker node in the usual way (`opencode plugin add github:taylorelley/superagent`, or the Claude Code marketplace) | The pack maps its roles to superagent's roster keys. The runner checks the agent exists on that node before taking a job. |
| Skills: brainstorming, writing-plans, finishing-a-development-branch, using-stacked-prs | The same plugin | The human-facing workflow runs in superagent unchanged. Superswarm only takes over at execution. |
| Run plan format (the epic layer) | `writing-plans` in superagent (moved upstream, §6) | The pack's `plan.parse` reads the format superagent writes. |
| Config: model routing per slot | `superagent.json`, read by superagent | Superswarm reads only `superswarm.json`. |

Version compatibility is explicit. The pack declares
`requires.superagent`. `superswarm doctor` checks it on the coordinator, and
each node reports its superagent version when it joins (as `versions_json`
already does for superswarm). A node outside the range gets no superagent
jobs and `doctor` says why.

An alternative is to vendor a pinned copy of superagent under
`~/.superswarm/packs/superagent@<version>`, fetched from a tag. This spec
recommends the peer install instead: there is one copy, users update it as
they update superagent, and worker agents need the plugin loaded in their
host anyway.

### 4.3 How superagent hands work to the swarm

Superagent's `AGENTS.md` already allows a skill to shell out to a tool the
user may have, if it detects the tool at runtime and works fully without it
(as `using-stacked-prs` does with `gh-stack`). The handoff uses that rule:

- superagent's execution step (the `swarm-execution` choice now in
  superswarm) checks for a `superswarm` CLI with the superagent pack;
- if present and the plan is large, has epics, or has remote nodes, it
  offers the swarm and explains the choice in one line;
- otherwise it runs waves (SDD) as today.

So superagent never depends on superswarm, and superswarm depends on
superagent only when the superagent pack is used.

## 5. The `pipeline` pack: workflows without code

A built-in pack, `pipeline`, reads a workflow file. Markdown with fields is
proposed, to match the plan files both projects already use; JSON is the
alternative (open question 3).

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

## 6. Upstream changes to superagent

Small, and each stands alone:

1. **Run plans in `writing-plans`.** Move superswarm's epic-layer change to
   `skills/writing-plans/SKILL.md` (79 changed lines) upstream, so both wave
   execution and the swarm read the same plan. A flat plan stays valid.
2. **A documented swarm contract.** Document the roster keys the pack uses
   and the report status lines (`**Status:** DONE` and the rest) as a
   stable interface, and test them, so a superagent change that would break
   the pack fails in superagent's CI.
3. **Runtime detection in the execution step** (§4.3). Offer the swarm when
   `superswarm` is on `PATH`; work fully without it.
4. Optional, later: export the run-plan parser from superagent
   (`superagent/run-plan`), so the pack imports it rather than keeping its
   own copy. Only if superagent wants to own that code.

None of these needs superswarm to be installed.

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
│   ├── pipeline/    declarative pack, parser, examples
│   └── superagent/  today's workflow, as a pack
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
- Schema 4 rebuilds `runs`, `epics`, `tasks` and `jobs` without the status
  and kind `CHECK` lists, adds `runs.workflow` and the `phase` columns, and
  maps each old status to an engine status plus a superagent phase. Existing
  runs get `workflow = superagent@1`.
- Users install superagent from its repository as well, if they had relied
  on the fork's copy. `doctor` says so.
- A run that is executing during the upgrade resumes on the new version;
  the restart guarantee applies as for any broker restart. Recommend
  finishing or pausing runs first anyway.

## 9. Phases, each with an exit check

| Phase | Work | Exit check |
|---|---|---|
| A. Separate in place | Define the pack interface. Move the superagent workflow into `packs/superagent/` behind it. Move the glob helpers into `swarm/`. No renames yet. | `tests/swarm` passes unchanged. `swarm/` imports nothing from `core/` or `.opencode/`. |
| B. Stand alone | Rename to §7. Remove the inherited tree. Add the superagent peer check and node capability routing. Add `superswarm migrate`. Upstream change 1. | Superswarm and superagent install side by side in OpenCode. A superagent run plan runs on the swarm with the same behaviour as today. Migration tested on a phase 3 database. |
| C. General workflows | `files` store and its fenced endpoints. `pipeline` pack and its format. Two worked examples, one non-coding. | A `pipeline` run with remote nodes, a restart mid-run, a review loop that hits its round limit, and a budget stop. |
| D. Claude Code | `claude` runner. Claude Code host plugin with an MCP server to the broker. Upstream changes 2 and 3. | The superagent pack runs with Claude Code as coordinator and as worker, and the `pipeline` example does too. |

Phase A is the low-risk part and can start now. Phases B to D each need
the decisions in §10.

## 10. Open questions

1. **Where the superagent pack lives long term.** Recommended: in
   superswarm, using superagent as a peer (§4.2). Alternative: superagent
   exports it and superswarm loads it. That puts the workflow with its
   owner but makes superagent carry engine-facing code.
2. **Peer install or vendored copy of superagent** (§4.2). Recommended:
   peer install.
3. **Workflow file format for `pipeline`.** Recommended: Markdown with
   fields, as above. Alternative: JSON with a schema.
4. **Issue #4.** Close it in favour of this spec, or rewrite it to cover
   only the upstream changes in §6.
5. **Package and CLI names stay `superswarm`?** Assumed yes.

## 11. Risks

- **The pack interface could leak.** Today's transitions reach into git
  details (fork SHAs, merge results). If the action set in §3.2 cannot
  express them cleanly, phase A shows it before anything is renamed, which
  is why phase A comes first.
- **Version drift with superagent.** A roster or report-format change
  upstream could break the pack. The `requires` range, the node check, and
  upstream change 2 (a tested contract) cover this.
- **Generic means more ways to misuse it.** A `pipeline` run can fan out
  over any input. Budgets and provider caps stay mandatory defaults, and
  the `files` store's size caps apply per job.
