---
name: swarm-execution
description: Use when your human partner wants an approved implementation plan run by superswarm — in the background, across parallel workers, surviving restarts — instead of task by task in this session
---

# Swarm Execution

Hand an approved superagent plan to **superswarm**: a broker process for this
repository that runs each task in its own git worktree with its own OpenCode
session, reviews every task, merges approved work one task at a time, and
keeps going if OpenCode or the broker restarts. The result is a branch,
`swarm/<run>`, in this repository. Your checkout is never touched.

**OpenCode only.** Workers are OpenCode sessions. In any other host, tell
your human partner the swarm is not supported there yet and use
`superagent:subagent-driven-development` instead.

## When to use it

- The plan is written (`superagent:writing-plans`) and your human partner
  approved it.
- Your human partner asked for the swarm, or chose it at the plan's
  execution handoff.
- The plan is a **run plan** (it has an `## Epics` section): only the swarm
  can run it.

Not for: plans still being written, a single small change, or work that
needs a human decision between tasks.

**Swarm or subagent-driven development?** For a flat plan, offer the swarm
when it has more than ~8 tasks with several ready at once, or when the work
should go on without this session; otherwise
`superagent:subagent-driven-development` is simpler. Say which you chose
and why in one line.

## Before the first run

Run `scripts/swarm doctor` from this skill's directory (or `/swarm doctor`).
Every line must say `ok`. Superagent plans need superagent installed (a
separate plugin): it brings the agents the workers use and the workflow
pack, and the `workflow` line shows whether superswarm found it. The
`superagent:` skills named here come from it too. The other usual gap is
`opencode.url`: superswarm
drives an OpenCode server (`opencode serve`), and its URL goes in
`superswarm.json` as `opencode.url`. Report any `FAIL` line to your
human partner, with its fix from `docs/swarm.md`. Do not work around it.

Ask your human partner whether the project needs `verify` (the check
run on every task and merged tree, e.g. `npm test`) and `setup` (run in
each fresh worktree, e.g. `npm ci`) if neither is set and the project has
tests. Per-task checks come from the plan's `**Verify:**` lines.

## Start

```bash
scripts/swarm start docs/superagent/plans/<plan>.md [--budget-usd 20] [--budget-tokens 5000000]
```

It prints the run id and the branch the result will land on. Commit the plan
(and any epic task plans it names) first: the run starts from your last
commit and does not see uncommitted changes (it warns if there are any).
Ask your human partner for a budget before a large run; `budget` in
`superswarm.json` is the default.

Plan paths (and `**Plan:**` paths) must be inside the repository. A run plan starts every epic that waits on no other epic. An epic without a
`**Plan:**` is planned by its lead first; each epic forks from the run branch
once the epics it depends on are in.

## Follow

```bash
scripts/swarm status          # the latest run: each task's state, what is running
scripts/swarm wait --timeout 600
```

Do not poll in a tight loop. Check status when your human partner asks, or
wait with a timeout. The run continues without this session.

## Rulings

A task that cannot finish (blocked, still failing after 5 fix rounds, a
merge conflict) goes to its epic's **lead** first, not to your human partner.
The lead revises the brief, splits the task, accepts the work with a
`<what> — <why> — <cost if wrong>` ruling, asks the architect to change a
contract, or aborts the epic. Each decision is recorded:

```bash
scripts/swarm rulings       # every ruling in the latest run
```

Report rulings to your human partner when the run finishes, especially any
`accept`: those are known gaps. A task the lead has ruled on twice
(`maxAdjudications`) waits for a human.

## When it stops

A run pauses itself when only escalations are left, and when it reaches its
budget. `status` names each escalation with its reason:

- **Merge conflict:** the plan's file lists were wrong. Tell your human
  partner which tasks collided; fixing the plan is their decision.
- **Still failing after 5 fix rounds**, or **blocked**: show the reason.
  Once the cause is fixed, `scripts/swarm retry <task-id>` runs that task
  again from scratch.
- **Infrastructure** (runner crashed, lease expired or the job failed repeatedly; the 4th failed attempt
  escalates): usually the OpenCode server. Check `scripts/swarm doctor`, then `retry`.
- **An epic's task plan was not approved**: show the reason. Fixing the run
  plan is your human partner's decision; an escalated epic can be retried
  with `scripts/swarm retry <epic-id>`.
- **The lead aborted an epic**: it cannot be retried (retry is for escalated
  epics). The remedy is `scripts/swarm cancel` and a new run with a better
  plan; show your human partner the reason.
- **Budget:** the reason says what was spent. Only your human partner may
  raise it: `scripts/swarm resume --budget-usd +10`. Raising the budget of an
  uncapped run sets a cap of what it has spent plus N. `retry` does not
  un-pause a run that is over its budget.

Other commands: `pause`, `resume`, `cancel` (merged work stays on the run
branch), `sync` (copy the run branch into this repository now), and `stop`
(stop the broker; unfinished runs resume when it next starts).

## Finish

When the run is `DONE`, its branch `swarm/<run>` holds every merged task and
each final review's fix. For a flat plan, hand off with
`superagent:finishing-a-development-branch` on that branch.

For a run plan, make the stack:

```bash
scripts/swarm stack
```

It creates one branch per epic, `swarm-stack/<run>/NN-<slug>`, in the order
the epics reached the run branch, each holding exactly that epic (the first
also holds the contracts). Each stack branch holds everything below it, so
each stacked PR's diff is one epic. `stack` also works mid-run, on the epics
integrated so far; running it again force-updates `swarm-stack/<run>/*`, so
local edits to those branches are overwritten. Hand off with
`superagent:finishing-a-development-branch`, which uses
`superagent:using-stacked-prs`: one PR per stack branch, each based on the
branch below it, the first on the branch the run started from. Include the
run's rulings in the PR descriptions.

## Remote nodes

Other machines your human partner controls can take jobs as remote nodes
(docs/swarm.md, "Remote nodes"). The join token is a credential: your human
partner makes it with `superswarm invite` in a terminal. Never ask for a
token, and never print or relay one. `scripts/swarm nodes` lists the nodes;
`scripts/swarm nodes revoke <name>` shuts one out, and only on your human
partner's request.

Never edit `.superswarm/`: it is the broker's state.
