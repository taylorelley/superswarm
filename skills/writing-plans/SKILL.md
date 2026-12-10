---
name: writing-plans
description: Use when you have a spec or requirements for a multi-step task, before touching code
---

# Writing Plans

## Overview

Write comprehensive implementation plans assuming the engineer has zero context for our codebase and questionable taste. Document everything they need to know: which files to touch for each task, code, testing, docs they might need to check, how to test it. Give them the whole plan as bite-sized tasks. DRY. YAGNI. TDD. Frequent commits.

Assume they are a skilled developer, but know almost nothing about our toolset or problem domain. Assume they don't know good test design very well.

**Announce at start:** "I'm using the writing-plans skill to create the implementation plan."

**Context:** If working in an isolated worktree, it should have been created via the `superagent:using-git-worktrees` skill at execution time. A plan whose Task Order & Dependencies table has sequential waves defaults to a stacked PR per layer at finish time (`superagent:using-stacked-prs`), not one PR for the whole plan.

**Save plans to:** `docs/superagent/plans/YYYY-MM-DD-<feature-name>.md`
- (User preferences for plan location override this default)

## Scope Check

If the spec covers multiple independent subsystems, it should have been broken into sub-project specs during brainstorming. If it wasn't, suggest breaking this into separate plans — one per subsystem. Each plan should produce working, testable software on its own.

## File Structure

Before defining tasks, map out which files will be created or modified and what each one is responsible for. This is where decomposition decisions get locked in.

- Design units with clear boundaries and well-defined interfaces. Each file should have one clear responsibility.
- You reason best about code you can hold in context at once, and your edits are more reliable when files are focused. Prefer smaller, focused files over large ones that do too much.
- Files that change together should live together. Split by responsibility, not by technical layer.
- In existing codebases, follow established patterns. If the codebase uses large files, don't unilaterally restructure - but if a file you're modifying has grown unwieldy, including a split in the plan is reasonable.

This structure informs the task decomposition. Each task should produce self-contained changes that make sense independently.

## Task Right-Sizing

A task is the smallest unit that carries its own test cycle and is worth a
fresh reviewer's gate. When drawing task boundaries: fold setup,
configuration, scaffolding, and documentation steps into the task whose
deliverable needs them; split only where a reviewer could meaningfully
reject one task while approving its neighbor. Each task ends with an
independently testable deliverable.

## Bite-Sized Task Granularity

**Each step is one action (2-5 minutes):**
- "Write the failing test" - step
- "Run it to make sure it fails" - step
- "Implement the minimal code to make the test pass" - step
- "Run the tests and make sure they pass" - step
- "Commit" - step

## Plan Document Header

**Every plan MUST start with this header:**

```markdown
# [Feature Name] Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superagent:subagent-driven-development (recommended) or superagent:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** [One sentence describing what this builds]

**Architecture:** [2-3 sentences about approach]

**Tech Stack:** [Key technologies/libraries]

**Spec:** [path to the spec/design doc this plan implements — the plan
argues from the spec, so the spec travels with it; executors read both]

## Global Constraints

[The spec's project-wide requirements — version floors, dependency limits,
naming and copy rules, platform requirements — one line each, with exact
values copied verbatim from the spec. Every task's requirements implicitly
include this section.]

## Task Order & Dependencies

[Table of tasks: agent, dependencies, parallel-vs-serial, shared files]

---
```

## Task Order & Dependencies

Every plan MUST declare how its tasks are executed, before the task list.
Parallelisation comes first: if the spec's tasks touch disjoint files, the
plan says so and schedules them together. A serial edge exists only where a
task's `Files:` or `Interfaces:` block requires an earlier task's output, or
where two tasks modify the same path.

The **one-writer-per-file rule**: two tasks that modify the same file must
never run in parallel — serialise them or merge them. State the shared files
explicitly so the executor can see why a task is serial.

Every task names the roster agent that implements it. Model selection is agent
selection: pick the specialist whose model the work deserves (an `implementer`
for a scoped task, `implementer-deep` for a re-attempt, a reviewer for review
work — a plan schedules implementation, review is the executor's job).

```markdown
## Task Order & Dependencies

| Task | Agent | Depends on | Parallel with | Shared-file note |
|---|---|---|---|---|
| 1 — Widget | implementer | — | — | — |
| 2 — Gadget | implementer | 1 | — | `src/gadget.js` also touched by 1 |
```

The table goes in the plan after the header, before the first task. If every
task is serial, say why (shared files or sequential dependencies); do not leave
the table out.

Wave computation for the executor: wave 1 is the tasks with no dependencies;
wave k+1 is the tasks whose every dependency is in waves 1..k. Tasks in the
same wave must have disjoint `Files:` blocks — the executor verifies this
before dispatch and treats an overlap as a plan defect.

## Task Structure

````markdown
### Task N: [Component Name]

**Files:**
- Create: `exact/path/to/file.py`
- Modify: `exact/path/to/existing.py:123-145`
- Test: `tests/exact/path/to/test.py`

**Interfaces:**
- Consumes: [what this task uses from earlier tasks — exact signatures]
- Produces: [what later tasks rely on — exact function names, parameter
  and return types. A task's implementer sees only their own task; this
  block is how they learn the names and types neighboring tasks use.]

**Verify:** `pytest tests/path/test.py -q`

- [ ] **Step 1: Write the failing test**

```python
def test_specific_behavior():
    result = function(input)
    assert result == expected
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pytest tests/path/test.py::test_name -v`
Expected: FAIL with "function not defined"

- [ ] **Step 3: Write minimal implementation**

```python
def function(input):
    return expected
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pytest tests/path/test.py::test_name -v`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add tests/path/test.py src/path/file.py
git commit -m "feat: add specific feature"
```
````

## No Placeholders

Every step must contain the actual content an engineer needs. These are **plan failures** — never write them:
- "TBD", "TODO", "implement later", "fill in details"
- "Add appropriate error handling" / "add validation" / "handle edge cases"
- "Write tests for the above" (without actual test code)
- "Similar to Task N" (repeat the code — the engineer may be reading tasks out of order)
- Steps that describe what to do without showing how (code blocks required for code steps)
- References to types, functions, or methods not defined in any task

## Self-Review

After writing the complete plan, look at the spec with fresh eyes and check the plan against it. This is a checklist you run yourself — not a subagent dispatch.

**1. Spec coverage:** Skim each section/requirement in the spec. Can you point to a task that implements it? List any gaps.

**2. Placeholder scan:** Search your plan for red flags — any of the patterns from the "No Placeholders" section above. Fix them.

**3. Type consistency:** Do the types, method signatures, and property names you used in later tasks match what you defined in earlier tasks? A function called `clearLayers()` in Task 3 but `clearFullLayers()` in Task 7 is a bug.

If you find issues, fix them inline. No need to re-review — just fix and move on. If you find a spec requirement with no task, add the task.

The `**Verify:**` line is optional: one command that must pass once the
task is done. A swarm run (`superagent:swarm-execution`) runs it on the
task's commits and again on the merged tree; other executors may ignore it.
Give it when the task has a fast, specific check.

## Run Plans: the Epic Layer (swarm only)

When the work spans several independent areas (roughly: more than ~15 tasks,
or parts that different people would own), write a **run plan** instead of
one long task plan. A run plan names **epics**, not tasks; superswarm runs
each epic on its own branch, plans it (or uses the task plan you name),
reviews it as a whole, and finishes the run as one stacked PR per epic.
Only `superagent:swarm-execution` reads run plans; every other executor
needs a flat plan.

````markdown
# [Feature] Run Plan

**Goal:** [one sentence]

## Contracts

### Contract: `src/contracts/invoice.js`

```js
// The shared types and signatures every epic builds against.
export const INVOICE_FIELDS = ['id', 'amount', 'due'];
```

## Epics

### Epic core: Invoice model

**Depends on:** —
**Writes:** `src/core/**`, `tests/core/**`
**Verify:** `npm test -- core`

What this epic delivers, in a paragraph: the lead plans its tasks from this.

### Epic api: Invoice API

**Depends on:** core
**Writes:** `src/api/**`, `tests/api/**`
**Plan:** `docs/superagent/plans/2026-12-09-invoice-api.md`

Expose the model over HTTP.
````

Rules (superswarm rejects a run plan that breaks them):

- **Slugs** are lowercase letters, digits and dashes. `Depends on` lists slugs
  or `—`. No cycles.
- **Writes** are the only paths the epic's tasks may change. Two epics that
  can run at the same time (neither depends on the other) must not share
  paths.
- **Contracts** are whole files, given in full in the code block under their
  heading. They are committed before any epic starts and no task may change
  them; only the run's architect can, when a lead asks. No epic's `Writes`
  may cover a contract.
- **Plan** is optional: a flat task plan for that epic, in this skill's
  format, whose `Files:` stay inside the epic's `Writes`, and which must be
  inside the repository. It is checked mechanically when the run starts, not
  reviewed by `plan-reviewer`. Without it the epic's lead writes one when the
  epic starts, and only that lead-written plan is reviewed by `plan-reviewer`.
- **Verify** is optional: a check every tree merged into the epic must pass.

Your human partner approves the run plan once. Epic task plans the leads write are reviewed
by `plan-reviewer`, not by your human partner.

## Execution Handoff

After saving the plan, offer execution choice:

**"Plan complete and saved to `docs/superagent/plans/<filename>.md`. Execution options:**

**1. Subagent-Driven (recommended)** - I dispatch a fresh subagent per task, review between tasks, fast iteration

**2. Inline Execution** - Execute tasks in this session using executing-plans, batch execution with checkpoints

**3. Swarm (OpenCode)** - superswarm runs the plan in the background on parallel workers, reviews and merges each task, and survives restarts; the result is a `swarm/<run>` branch (a run plan is swarm-only and finishes as one stacked PR per epic)

**Which approach?"**

**If Subagent-Driven chosen:**
- **REQUIRED SUB-SKILL:** Use superagent:subagent-driven-development
- Fresh subagent per task + two-stage review

**If Inline Execution chosen:**
- **REQUIRED SUB-SKILL:** Use superagent:executing-plans
- Batch execution with checkpoints for review

**If Swarm chosen:**
- **REQUIRED SUB-SKILL:** Use superagent:swarm-execution
- Offer it only in OpenCode
