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

Not for: plans still being written, a single small change, or work that
needs a human decision between tasks.

## Before the first run

Run `scripts/swarm doctor` from this skill's directory (or `/swarm doctor`).
Every line must say `ok`. The usual gap is `swarm.opencode.url`: superswarm
drives an OpenCode server (`opencode serve`), and its URL goes in
`superagent.json` under `swarm.opencode.url`. Report any `FAIL` line to your
human partner, with its fix from `docs/swarm.md`. Do not work around it.

Ask your human partner whether the project needs `swarm.verify` (the check
run on every task and merged tree, e.g. `npm test`) and `swarm.setup` (run in
each fresh worktree, e.g. `npm ci`) if neither is set and the project has
tests. Per-task checks come from the plan's `**Verify:**` lines.

## Start

```bash
scripts/swarm start docs/superagent/plans/<plan>.md
```

It prints the run id and the branch the result will land on. Commit the plan
first: the run starts from your last commit and does not see uncommitted
changes (it warns if there are any).

## Follow

```bash
scripts/swarm status          # the latest run: each task's state, what is running
scripts/swarm wait --timeout 600
```

Do not poll in a tight loop. Check status when your human partner asks, or
wait with a timeout. The run continues without this session.

## When it stops

A run pauses itself when only escalations are left. `status` names each one
with its reason:

- **Merge conflict:** the plan's file lists were wrong. Tell your human
  partner which tasks collided; fixing the plan is their decision.
- **Still failing after 5 fix rounds**, or **blocked**: show the reason.
  Once the cause is fixed, `scripts/swarm retry <task-id>` runs that task
  again from scratch.
- **Infrastructure** (runner crashed, lease expired three times): usually
  the OpenCode server. Check `scripts/swarm doctor`, then `retry`.

Other commands: `pause`, `resume`, `cancel` (merged work stays on the run
branch), `sync` (copy the run branch into this repository now), and `stop`
(stop the broker; unfinished runs resume when it next starts).

## Finish

When the run is `DONE`, its branch `swarm/<run>` holds every merged task and
the final review's fix. Hand off with `superagent:finishing-a-development-branch`
on that branch. Never edit `.swarm/`: it is the broker's state.
