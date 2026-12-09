# Swarm Phase 2 — Epics, Lead and Architect, Budgets — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superagent:subagent-driven-development (recommended) or superagent:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run a whole goal, not just one plan, as a swarm run. A **run
plan** splits the goal into epics with interface contracts, dependencies
and write scopes. Each epic gets its own task plan, written by a lead,
checked by plan-reviewer and approved without a human. Escalated tasks go
to the lead for a recorded ruling before they reach a human. A contract
change needs the architect's approval. A run can carry a spend cap, and its
result can be published as one stacked branch per epic. The OpenCode
sidebar shows the run.

**Architecture:** Phase 2 builds on the phase 1 broker without changing its
shape. Schema v2 adds epic, ruling and budget columns, and a v1 database is
migrated in place. `swarm/run-plan.js` parses run plans; a flat superagent
plan still runs as one epic, `main`. The scheduler and the state machine
(`swarm/scheduler.js`, `swarm/transitions.js`, `swarm/records.js`) gain the
epic lifecycle: epics start once the epics they depend on are integrated,
and fork from the run branch at that point. Three new judgment jobs run on
the node like any other job: `PLAN_EPIC` (the lead writes the epic's task
plan and plan-reviewer reviews it), `ADJUDICATE` (the lead rules on an
escalated task) and `ARCHITECT_DECISION` (the architect approves or rejects
a contract change). Decisions are fenced JSON blocks, validated by
`swarm/decisions.js`. The integrator applies approved contract changes to
the run branch and every live epic in one compare-and-swap step. The broker
writes `.swarm/panel.json`, which the TUI sidebar reads.

**Tech Stack:** as phase 1. JavaScript ES modules with JSDoc and
`// @ts-check`, no build step, Node ≥ 22.13 built-ins only (`node:sqlite`,
`node:test`), git ≥ 2.38, the OpenCode 2 HTTP API.

**Spec:** `docs/specs/2026-12-09-superswarm-design.md` (accepted; decisions in §16; phase 2 in §15)

## Global Constraints

- Everything in phase 1's Global Constraints still holds: Node ≥ 22.13, zero runtime dependencies, `// @ts-check` ES modules with JSDoc, Prettier and ESLint clean, `node:test` suites, `core/` host-neutral, internal superagent names unchanged, the swarm never writes the user's repository except `swarm/<run>` (and, in this phase, `swarm-stack/<run>/*`), and it never pushes.
- **One run, one database.** Schema changes are migrations: a phase 1 `.swarm/swarm.db` must open, migrate to version 2 in place and keep its rows. A database newer than the code is refused.
- **A flat plan behaves exactly as in phase 1.** It becomes a single epic `main` that may write `**`, with adjudication still available. Every phase 1 test stays green unchanged.
- Run plan format (written by `superagent:writing-plans`, documented in Task 11):
  - A plan is a run plan when it has a `## Epics` heading outside code fences.
  - `## Contracts` holds `### Contract: \`path\`` headings, each followed by exactly one fenced block: the file's whole content.
  - Each epic is `### Epic <slug>: <title>` with `**Depends on:**` (slugs, or —), `**Writes:**` (backticked globs, required), optional `**Verify:**`, optional `**Plan:**` (a path to a flat task plan, which skips the lead's planning) and the goal as paragraphs.
  - Slugs match `^[a-z0-9][a-z0-9-]{0,39}$` and are unique. Dependencies are known and acyclic. A contract path is relative, plain, and inside no epic's write globs. Two epics that can run at the same time (neither depends on the other, directly or not) never have overlapping write globs.
- Ref names: epic branch `refs/heads/swarm-epic/<run>/<slug>` (unchanged), created only when the first task merges into it. Stacked branches `refs/heads/swarm-stack/<run>/<NN>-<slug>` in the user's repository, created only by `superswarm stack`.
- Judgment agents: `PLAN_EPIC`, `ADJUDICATE` and `ARCHITECT_DECISION` run as the `oracle` agent; the review half of `PLAN_EPIC` runs as `plan-reviewer`. There is no separate lead model in this phase (Task 12 records this in spec §11).
- Rulings: every lead or architect decision records a `RULING` event with a three-part ruling (what was decided — why — what it changes). A ruling that would write outside the epic or change a contract without the architect goes to a human, never forward.
- Budget: `runs.budget_json` holds `{ usd, tokens }` (either may be null). The run pauses at 100% and warns once at 80%. Raising it is a human action (`superswarm resume --budget-usd +N`).
- Phase 2 scope: still one machine, the built-in local node, loopback HTTP, OpenCode only. No remote nodes (phase 3), no flaky-test quarantine (moved to phase 4).

## Task Order & Dependencies

| Task | Agent | Depends on | Parallel with | Shared-file note |
|---|---|---|---|---|
| 1 — Config defaults | implementer | — | 2, 3, 4, 5 | `core/config.js` |
| 2 — Schema v2 and migrations | implementer | — | 1, 3, 4, 5 | — |
| 3 — Run plan parser | implementer | — | 1, 2, 4, 5 | — |
| 4 — Decision blocks | implementer | — | 1, 2, 3, 5 | — |
| 5 — Exchange: lazy refs, plumbing commits, stack | implementer | — | 1, 2, 3, 4 | — |
| 6 — Epic lifecycle, rulings and budgets in the scheduler | implementer | 1, 2, 3, 4, 5 | 9 | `swarm/records.js`, `swarm/transitions.js`, `swarm/scheduler.js` |
| 7 — Integrator: contracts, lazy epic refs, epic verify | implementer | 6 | 8, 9 | — |
| 8 — Node: judgment jobs and prompts | implementer | 3, 4, 6 | 7, 9 | `swarm/node/jobs.js` (7 doesn't touch it) |
| 9 — Sidebar panel | implementer | 1 | 6, 7, 8 | `core/panel.js`, `.opencode/tui/superagent-tui.js` |
| 10 — Broker, HTTP, CLI and end-to-end tests | implementer | 7, 8, 9 | — | `tests/swarm/helpers/*` |
| 11 — Skills | implementer | 10 | 12 | `skills/writing-plans/SKILL.md`, `skills/swarm-execution/SKILL.md` |
| 12 — Docs and spec corrections | implementer | 10 | 11 | `docs/swarm.md`, the spec |
| 13 — Verification against a real OpenCode | implementer | 11, 12 | — | `docs/swarm.md` §Verified |

Waves: **W1** 1, 2, 3, 4, 5 · **W2** 6, 9 · **W3** 7, 8 · **W4** 10 · **W5** 11, 12 · **W6** 13.

Task 13 needs a machine with OpenCode 2 and a working model provider. If
none is available, stop at Task 13 and report it; don't fake it.

**Modified files.** Most tasks change phase 1 files. Small changes are
given as numbered `Replace: … with: …` pairs: each `Replace` text occurs
exactly once in the file at that point, and the pairs apply in order.
Files that change throughout are given whole (`Replace the whole of …`).

---

### Task 1: Config defaults

**Files:**
- Modify: `core/config.js`
- Test: `tests/swarm/config.test.mjs`

**Interfaces:**
- Consumes: phase 1's `DEFAULTS.swarm` and `validate`.
- Produces: new `swarm` settings, read by Tasks 6, 8 and 10:
  - `swarm.budget: { usd: number|null, tokens: number|null }`, default `{ usd: null, tokens: null }` (no cap). A non-object falls back to the default.
  - `swarm.adjudicate: boolean` (true): send an escalated task to the lead before a human.
  - `swarm.maxAdjudications: number` (2): lead rulings per task before it waits for a human.
  - `swarm.planRounds: number` (3): lead and plan-reviewer rounds when planning an epic.
  - `swarm.deadlines.PLAN_EPIC` (30), `.ADJUDICATE` (20), `.ARCHITECT_DECISION` (20), in minutes.

- [ ] **Step 1: Write the failing test**

Edit `tests/swarm/config.test.mjs`:

1. Replace:

   ```js
     assert.equal(s.swarm.runner, 'opencode');
     assert.deepEqual(s.swarm.opencode, { url: null, headers: {} });
   });
   ```

   with:

   ```js
     assert.equal(s.swarm.runner, 'opencode');
     assert.deepEqual(s.swarm.opencode, { url: null, headers: {} });
   });

   test('phase 2 swarm defaults: budget, adjudication, planning rounds, judgment deadlines', () => {
     const s = resolveSettings({});
     assert.deepEqual(s.swarm.budget, { usd: null, tokens: null });
     assert.equal(s.swarm.adjudicate, true);
     assert.equal(s.swarm.maxAdjudications, 2);
     assert.equal(s.swarm.planRounds, 3);
     assert.equal(s.swarm.deadlines.PLAN_EPIC, 30);
     assert.equal(s.swarm.deadlines.ADJUDICATE, 20);
     assert.equal(s.swarm.deadlines.ARCHITECT_DECISION, 20);
     const partial = resolveSettings({ projectFile: { swarm: { budget: { usd: 5 } } } });
     assert.deepEqual(partial.swarm.budget, { usd: 5, tokens: null });
     const broken = resolveSettings({ projectFile: { swarm: { budget: 'lots' } } });
     assert.deepEqual(broken.swarm.budget, { usd: null, tokens: null });
   });
   ```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/config.test.mjs`
Expected: FAIL. The new test finds `s.swarm.budget` undefined.

- [ ] **Step 3: Implement**

Edit `core/config.js`:

1. Replace:

   ```js
         RE_REVIEW: 15,
         FINAL_REVIEW: 30,
       },
       /** `opencode`, or a path to a module exporting `createRunner(settings)` (used by tests). */
       runner: 'opencode',
   ```

   with:

   ```js
         RE_REVIEW: 15,
         FINAL_REVIEW: 30,
         PLAN_EPIC: 30,
         ADJUDICATE: 20,
         ARCHITECT_DECISION: 20,
       },
       /** Default spend cap per run; `superswarm start --budget-usd/--budget-tokens` overrides. null: no cap. */
       budget: { usd: null, tokens: null },
       /** Send a task's escalation to the lead (ADJUDICATE) before a human. */
       adjudicate: true,
       /** Lead rulings per task before it waits for a human. */
       maxAdjudications: 2,
       /** Lead/plan-reviewer rounds when planning an epic, before the epic waits for a human. */
       planRounds: 3,
       /** `opencode`, or a path to a module exporting `createRunner(settings)` (used by tests). */
       runner: 'opencode',
   ```

2. Replace:

   ```js
     if (!isObject(config.swarm.deadlines)) config.swarm.deadlines = { ...DEFAULTS.swarm.deadlines };
     if (!isObject(config.swarm.opencode)) config.swarm.opencode = { ...DEFAULTS.swarm.opencode };
     if (
       typeof config.updateCheck.intervalHours !== 'number' ||
   ```

   with:

   ```js
     if (!isObject(config.swarm.deadlines)) config.swarm.deadlines = { ...DEFAULTS.swarm.deadlines };
     if (!isObject(config.swarm.opencode)) config.swarm.opencode = { ...DEFAULTS.swarm.opencode };
     if (!isObject(config.swarm.budget)) config.swarm.budget = { ...DEFAULTS.swarm.budget };
     if (
       typeof config.updateCheck.intervalHours !== 'number' ||
   ```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/config.test.mjs && bash tests/opencode/run-tests.sh`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add core/config.js tests/swarm/config.test.mjs
git commit -m "feat(swarm): add phase 2 config defaults"
```

---

### Task 2: Schema v2 and migrations

**Files:**
- Modify: `swarm/schema.js`
- Modify: `swarm/store.js`
- Test: `tests/swarm/store.test.mjs`

**Interfaces:**
- Consumes: phase 1's `SCHEMA_SQL` (unchanged: it stays version 1) and `openStore`.
- Produces:
  - `SCHEMA_VERSION` = 2 and `MIGRATIONS: Record<number, string[]>` from `swarm/schema.js`. Version 2 adds `epics.goal`, `write_globs` (JSON, default `'[]'`), `verify_cmd`, `plan_path`, `plan_text`, `priority`, `run_sha`, `integrated_at`; `tasks.adjudications`; `runs.base_ref`, `pending_contract`, `budget_warned`, `options_json` (default `'{}'`).
  - `openStore` runs each missing migration in its own `BEGIN IMMEDIATE` transaction and records the version. A file with no version row is version 1. A newer file is refused, as before.

- [ ] **Step 1: Write the failing test**

Edit `tests/swarm/store.test.mjs`:

1. Replace:

   ```js
   import path from 'node:path';
   import { openStore } from '../../swarm/store.js';
   import { SCHEMA_VERSION } from '../../swarm/schema.js';
   import { newId } from '../../swarm/ids.js';
   ```

   with:

   ```js
   import path from 'node:path';
   import { openStore } from '../../swarm/store.js';
   import { DatabaseSync } from 'node:sqlite';
   import { SCHEMA_SQL, SCHEMA_VERSION } from '../../swarm/schema.js';
   import { newId } from '../../swarm/ids.js';
   ```

2. Replace:

   ```js
   });

   test('newId has a prefix and 12 hex characters', () => {
     assert.match(newId('job'), /^job_[0-9a-f]{12}$/);
   ```

   with:

   ```js
   });

   test('a version 1 database is migrated in place and keeps its rows', () => {
     const file = tmpFile();
     const v1 = new DatabaseSync(file);
     v1.exec(SCHEMA_SQL);
     v1.exec("INSERT INTO meta (key, value) VALUES ('schema_version', '1')");
     v1.exec(
       `INSERT INTO runs (id, plan_path, base_sha, run_branch, status, created_at, updated_at)
        VALUES ('r1', 'p.md', 'abc', 'swarm/r1', 'DONE', 1, 1)`,
     );
     v1.close();
     const store = openStore(file);
     assert.equal(store.get("SELECT value FROM meta WHERE key = 'schema_version'").value, '2');
     const run = store.get("SELECT * FROM runs WHERE id = 'r1'");
     assert.equal(run.status, 'DONE');
     assert.equal(run.budget_warned, 0);
     assert.equal(run.base_ref, null);
     const epicColumns = store.all('PRAGMA table_info(epics)').map((c) => c.name);
     for (const c of ['goal', 'write_globs', 'plan_text', 'run_sha', 'integrated_at']) {
       assert.ok(epicColumns.includes(c), `missing epics.${c}`);
     }
     store.close();
     const again = openStore(file);
     assert.equal(again.get("SELECT value FROM meta WHERE key = 'schema_version'").value, '2');
     again.close();
   });

   test('newId has a prefix and 12 hex characters', () => {
     assert.match(newId('job'), /^job_[0-9a-f]{12}$/);
   ```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/store.test.mjs`
Expected: FAIL. The schema version is still 1 and the migrated columns don't exist.

- [ ] **Step 3: Implement**

Edit `swarm/schema.js`:

1. Replace:

   ```js
    * `.swarm/swarm.db`, written only by the broker process. Status lists
    * include the states later phases use (epic planning, approval), so adding
    * those phases needs no table rebuild.
    */

   export const SCHEMA_VERSION = 1;

   export const SCHEMA_SQL = `
   ```

   with:

   ```js
    * `.swarm/swarm.db`, written only by the broker process. Status lists
    * include the states later phases use (epic planning, approval), so adding
    * those phases needs no table rebuild. `SCHEMA_SQL` is version 1; each
    * later version is a list of `ALTER TABLE` statements in `MIGRATIONS`.
    */

   export const SCHEMA_VERSION = 2;

   export const SCHEMA_SQL = `
   ```

2. Replace:

   ```js
   `;
   ```

   with:

   ```js
   `;

   /** Statements that take the schema from version `n - 1` to `n`. */
   export const MIGRATIONS = /** @type {Record<number, string[]>} */ ({
     2: [
       // Epics as the run plan declares them, and where integration put them.
       'ALTER TABLE epics ADD COLUMN goal TEXT',
       "ALTER TABLE epics ADD COLUMN write_globs TEXT NOT NULL DEFAULT '[]'",
       'ALTER TABLE epics ADD COLUMN verify_cmd TEXT',
       'ALTER TABLE epics ADD COLUMN plan_path TEXT',
       'ALTER TABLE epics ADD COLUMN plan_text TEXT',
       'ALTER TABLE epics ADD COLUMN priority INTEGER NOT NULL DEFAULT 0',
       'ALTER TABLE epics ADD COLUMN run_sha TEXT',
       'ALTER TABLE epics ADD COLUMN integrated_at INTEGER',
       // Lead rulings a task has had.
       'ALTER TABLE tasks ADD COLUMN adjudications INTEGER NOT NULL DEFAULT 0',
       // The branch the run started from, an approved contract change waiting for
       // the merge queue, whether the 80% budget warning went out, and the run's
       // policy as it was when it started.
       'ALTER TABLE runs ADD COLUMN base_ref TEXT',
       'ALTER TABLE runs ADD COLUMN pending_contract TEXT',
       'ALTER TABLE runs ADD COLUMN budget_warned INTEGER NOT NULL DEFAULT 0',
       // Per-run policy fixed at start: { adjudicate, maxAdjudications }.
       "ALTER TABLE runs ADD COLUMN options_json TEXT NOT NULL DEFAULT '{}'",
     ],
   });
   ```

Edit `swarm/store.js`:

1. Replace:

   ```js
    */
   import { DatabaseSync } from 'node:sqlite';
   import { SCHEMA_SQL, SCHEMA_VERSION } from './schema.js';

   /**
   ```

   with:

   ```js
    */
   import { DatabaseSync } from 'node:sqlite';
   import { SCHEMA_SQL, SCHEMA_VERSION, MIGRATIONS } from './schema.js';

   /**
   ```

2. Replace:

   ```js
   };

   /** @param {DatabaseSync} db */
   const migrate = (db) => {
     db.exec(SCHEMA_SQL);
   ```

   with:

   ```js
   };

   /**
    * Create the version 1 tables, then run every migration the file has not
    * had yet, each in its own transaction.
    * @param {DatabaseSync} db
    */
   const migrate = (db) => {
     db.exec(SCHEMA_SQL);
   ```

3. Replace:

   ```js
       db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()
     );
     if (!row) {
       db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(
         String(SCHEMA_VERSION),
       );
       return;
     }
     if (Number(row.value) > SCHEMA_VERSION) {
       throw new Error(
         `.swarm/swarm.db uses schema ${row.value}, newer than this superswarm ` +
           `(${SCHEMA_VERSION}); upgrade superswarm`,
       );
     }
   };
   ```

   with:

   ```js
       db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()
     );
     const current = row ? Number(row.value) : 1;
     if (current > SCHEMA_VERSION) {
       throw new Error(
         `.swarm/swarm.db uses schema ${current}, newer than this superswarm ` +
           `(${SCHEMA_VERSION}); upgrade superswarm`,
       );
     }
     for (let version = current + 1; version <= SCHEMA_VERSION; version += 1) {
       db.exec('BEGIN IMMEDIATE');
       try {
         for (const statement of MIGRATIONS[version] ?? []) db.exec(statement);
         db.prepare(
           "INSERT INTO meta (key, value) VALUES ('schema_version', ?) " +
             'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
         ).run(String(version));
         db.exec('COMMIT');
       } catch (error) {
         db.exec('ROLLBACK');
         throw error;
       }
     }
   };
   ```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bash tests/swarm/run-tests.sh`
Expected: PASS. Every phase 1 test still passes on the new schema.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/schema.js swarm/store.js tests/swarm/store.test.mjs
git commit -m "feat(swarm): schema v2 with in-place migrations"
```

---

### Task 3: Run plan parser

**Files:**
- Create: `swarm/run-plan.js`
- Modify: `swarm/plan.js` (a shared fence tracker)
- Test: `tests/swarm/run-plan.test.mjs`
- Test: `tests/swarm/plan.test.mjs`

**Interfaces:**
- Consumes: `criticalPathLengths` from `swarm/plan.js`; `globsOverlap`, `globMatches` from `core/ownership.js`.
- Produces:
  - From `swarm/plan.js`: `createFenceTracker()` → `{ inFence, step(line) }`. Fences follow CommonMark: three or more backticks or tildes, up to three spaces in, closed only by the same character at least as long with nothing after it. `parsePlan` uses it, so a four-backtick example that holds three-backtick blocks stays one block. Phase 1's parser flipped on every fence line, and misread such a plan, this one included.
  - From `swarm/run-plan.js`:
    - `SLUG` (the slug pattern) and `RunPlanError`.
    - `isRunPlan(text): boolean`: true when a `## Epics` heading appears outside code fences of any length.
    - `parseRunPlan(text): RunPlan`, where `RunPlan = { title, contracts: { path, content }[], epics: Epic[] }` and `Epic = { slug, title, dependsOn: string[], writeGlobs: string[], verify: string|null, planPath: string|null, goal: string }`. Throws `RunPlanError` listing every problem (the Global Constraints' rules).
    - `epicChainLengths(epics): Map<slug, number>`: 1 plus the longest chain of epics waiting on this one. Used to weight task priority.
    - `checkEpicPlan(plan, { writeGlobs, contracts }): string[]`: problems with a lead's task plan. Every task's `**Files:**` must sit inside the epic's write globs and off the contracts.
    - `flatRunPlan(plan)`: a flat plan as a one-epic run plan (slug `main`, writes `**`).

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/run-plan.test.mjs`:

`````js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRunPlan,
  isRunPlan,
  checkEpicPlan,
  flatRunPlan,
  epicChainLengths,
  RunPlanError,
} from '../../swarm/run-plan.js';
import { parsePlan } from '../../swarm/plan.js';

const RUN_PLAN = `# Billing Run Plan

**Goal:** invoices end to end.

## Contracts

### Contract: \`src/contracts/invoice.js\`

\`\`\`js
export const FIELDS = ['id', 'amount'];
\`\`\`

## Epics

### Epic core: Invoice model

**Depends on:** —
**Writes:** \`src/core/**\`, \`tests/core/**\`
**Verify:** \`npm test -- core\`

Build the invoice model on the contract.

\`\`\`js
// an example that is not a contract
\`\`\`

### Epic api: Invoice API

**Depends on:** core
**Writes:** \`src/api/**\`
**Plan:** \`docs/plans/api.md\`

Expose the model.

### Epic cli: Invoice CLI

**Depends on:** —
**Writes:** \`src/cli/**\`

## Notes

Not part of any epic.
`;

test('a run plan is recognised by its Epics section, outside code fences', () => {
  assert.equal(isRunPlan(RUN_PLAN), true);
  assert.equal(isRunPlan('# Plan\n\n### Task 1: x\n'), false);
  assert.equal(isRunPlan('# Plan\n\n```md\n## Epics\n```\n'), false);
});

test('parseRunPlan reads contracts and epics', () => {
  const plan = parseRunPlan(RUN_PLAN);
  assert.equal(plan.title, 'Billing Run Plan');
  assert.deepEqual(plan.contracts, [
    { path: 'src/contracts/invoice.js', content: "export const FIELDS = ['id', 'amount'];\n" },
  ]);
  assert.deepEqual(
    plan.epics.map((e) => [e.slug, e.title, e.deps, e.writeGlobs, e.verify, e.planPath]),
    [
      ['core', 'Invoice model', [], ['src/core/**', 'tests/core/**'], 'npm test -- core', null],
      ['api', 'Invoice API', ['core'], ['src/api/**'], null, 'docs/plans/api.md'],
      ['cli', 'Invoice CLI', [], ['src/cli/**'], null, null],
    ],
  );
  assert.match(plan.epics[0].goal, /^Build the invoice model on the contract\./);
  assert.match(plan.epics[0].goal, /an example that is not a contract/);
  assert.ok(!plan.epics[2].goal.includes('Not part of any epic'));
});

const bad = (text, pattern) =>
  assert.throws(
    () => parseRunPlan(text),
    (e) => e instanceof RunPlanError && pattern.test(e.message),
  );
const epic = (slug, deps, writes) =>
  `### Epic ${slug}: ${slug}\n\n**Depends on:** ${deps}\n**Writes:** ${writes}\n\nGoal.\n`;

test('parseRunPlan rejects broken run plans', () => {
  bad('# P\n\n## Epics\n\nnothing\n', /no "### Epic" headings/);
  bad(`# P\n\n## Epics\n\n${epic('Bad_Slug', '—', '`a/**`')}`, /lowercase/);
  bad(`# P\n\n## Epics\n\n${epic('a', '—', '`a/**`')}${epic('a', '—', '`b/**`')}`, /appears twice/);
  bad(`# P\n\n## Epics\n\n${epic('a', '—', '')}`, /no \*\*Writes:\*\*/);
  bad(`# P\n\n## Epics\n\n${epic('a', 'zz', '`a/**`')}`, /unknown epic zz/);
  bad(`# P\n\n## Epics\n\n${epic('a', 'b', '`a/**`')}${epic('b', 'a', '`b/**`')}`, /cycle/);
  bad(
    `# P\n\n## Epics\n\n${epic('a', '—', '`src/**`')}${epic('b', '—', '`src/b/**`')}`,
    /can run at the same time/,
  );
  bad(
    `# P\n\n## Contracts\n\n### Contract: \`src/c.js\`\n\n\`\`\`js\nx\n\`\`\`\n\n## Epics\n\n${epic('a', '—', '`src/**`')}`,
    /may write contract src\/c\.js/,
  );
  bad(
    `# P\n\n## Contracts\n\n### Contract: \`src/*.js\`\n\n\`\`\`js\nx\n\`\`\`\n\n## Epics\n\n${epic('a', '—', '`a/**`')}`,
    /plain relative file path/,
  );
  bad(
    `# P\n\n## Contracts\n\n### Contract: \`src/c.js\`\n\nno block\n\n## Epics\n\n${epic('a', '—', '`a/**`')}`,
    /no code block/,
  );
});

test('epics that depend on each other may share paths', () => {
  const plan = parseRunPlan(
    `# P\n\n## Epics\n\n${epic('a', '—', '`src/**`')}${epic('b', 'a', '`src/b/**`')}`,
  );
  assert.deepEqual(
    plan.epics.map((e) => e.slug),
    ['a', 'b'],
  );
});

test('epicChainLengths weights epics by how much waits on them', () => {
  const lengths = epicChainLengths(parseRunPlan(RUN_PLAN).epics);
  assert.deepEqual(
    [...lengths],
    [
      ['core', 2],
      ['api', 1],
      ['cli', 1],
    ],
  );
});

test('checkEpicPlan keeps tasks inside the epic and off the contracts', () => {
  const plan = parsePlan(
    '# E\n\n### Task 1: a\n\n- Create: `src/core/a.js`\n\n### Task 2: b\n\n- Modify: `src/api/x.js`\n- Modify: `src/contracts/invoice.js`\n',
  );
  assert.deepEqual(
    checkEpicPlan(plan, { writeGlobs: ['src/core/**'], contracts: ['src/contracts/invoice.js'] }),
    [
      "Task 2 names src/api/x.js, outside this epic's paths (src/core/**)",
      'Task 2 names contract src/contracts/invoice.js; contracts are read-only for tasks',
    ],
  );
});

test('a flat plan becomes one epic that may write anything', () => {
  const run = flatRunPlan({ title: 'Flat', tasks: [] });
  assert.deepEqual(run.contracts, []);
  assert.equal(run.epics.length, 1);
  assert.equal(run.epics[0].slug, 'main');
  assert.deepEqual(run.epics[0].writeGlobs, ['**']);
});

test('nested fences: an example run plan inside a longer fence is not a run plan', () => {
  const example = ['````markdown', '## Epics', '```js', 'x();', '```', '## Epics', '````'].join(
    '\n',
  );
  assert.equal(isRunPlan(`# Plan\n${example}\n`), false);
  assert.equal(isRunPlan(`# Plan\n${example}\n## Epics\n`), true);
  const plan = parseRunPlan(
    [
      '# R',
      '## Contracts',
      '### Contract: `docs/api.md`',
      '````markdown',
      'Call it like this:',
      '```js',
      'api();',
      '```',
      '````',
      '## Epics',
      '### Epic one: One',
      '**Depends on:** —',
      '**Writes:** `src/**`',
      'Do it.',
    ].join('\n'),
  );
  assert.equal(plan.contracts[0].content, 'Call it like this:\n```js\napi();\n```\n');
});
`````

Edit `tests/swarm/plan.test.mjs`:

1. Replace:

   ```js
     assert.equal(lengths.get(4), 1);
   });
   ```

   with:

   `````js
     assert.equal(lengths.get(4), 1);
   });

   test('a longer fence holds shorter ones, so headings inside it are not tasks', () => {
     const text = [
       '# P',
       '### Task 1: Real',
       '**Files:**',
       '- Create: `a.js`',
       '````markdown',
       '### Task 2: Inside the example',
       '```js',
       'x();',
       '```',
       '**Files:**',
       '- Create: `b.js`',
       '````',
       '~~~',
       '### Task 3: Inside tildes',
       '~~~',
     ].join('\n');
     const plan = parsePlan(text);
     assert.deepEqual(
       plan.tasks.map((t) => t.n),
       [1],
     );
     assert.deepEqual(plan.tasks[0].writeGlobs, ['a.js']);
   });
   `````

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test tests/swarm/run-plan.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `swarm/run-plan.js`.

Run: `node --test tests/swarm/plan.test.mjs`
Expected: FAIL. The new nested-fence test finds tasks 1 and 2 (the old parser closes the four-backtick block at the first three-backtick line).

- [ ] **Step 3: Implement**

Edit `swarm/plan.js`:

1. Replace:

   ````js
   export class PlanError extends Error {}

   const FENCE = /^```/;
   const TASK_HEADING = /^#+[ \t]+Task[ \t]+(\d+)\b[ \t]*[:.\-—]?[ \t]*(.*)$/;
   const ANY_HEADING = /^#+\s/;
   ````

   with:

   ```js
   export class PlanError extends Error {}

   const TASK_HEADING = /^#+[ \t]+Task[ \t]+(\d+)\b[ \t]*[:.\-—]?[ \t]*(.*)$/;
   const ANY_HEADING = /^#+\s/;
   ```

2. Replace:

   ```js
   const FILE_LINE = /^\s*[-*]\s*(?:Create|Modify|Test|Delete):\s*`([^`]+)`/;
   const VERIFY_LINE = /^\*\*Verify:\*\*\s*`([^`]+)`/;

   /**
   ```

   with:

   ```js
   const FILE_LINE = /^\s*[-*]\s*(?:Create|Modify|Test|Delete):\s*`([^`]+)`/;
   const VERIFY_LINE = /^\*\*Verify:\*\*\s*`([^`]+)`/;

   /**
    * Track code fences the way CommonMark does: a fence opens with three or
    * more backticks or tildes (up to three spaces in), and closes only on the
    * same character, at least as long, with nothing after it. So a four-backtick
    * block that shows a plan with its own three-backtick blocks stays one block.
    * @returns {{ readonly inFence: boolean, step(line: string): boolean }}
    *   `step` feeds a line and returns true when it opens or closes a fence.
    */
   export const createFenceTracker = () => {
     /** @type {string | null} */
     let open = null;
     return {
       get inFence() {
         return open !== null;
       },
       step(line) {
         const m = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
         if (!m) return false;
         if (open === null) {
           if (m[1][0] === '`' && m[2].includes('`')) return false;
           open = m[1];
           return true;
         }
         if (m[1][0] === open[0] && m[1].length >= open.length && !m[2].trim()) {
           open = null;
           return true;
         }
         return false;
       },
     };
   };

   /**
   ```

3. Replace:

   ```js
     /** @type {Map<number, number[]>} */
     const deps = new Map();
     let inFence = false;
     let inDeps = false;
     /** @type {(typeof sections)[number] | null} */
   ```

   with:

   ```js
     /** @type {Map<number, number[]>} */
     const deps = new Map();
     const fence = createFenceTracker();
     let inDeps = false;
     /** @type {(typeof sections)[number] | null} */
   ```

4. Replace:

   ```js

     for (const line of lines) {
       if (FENCE.test(line)) {
         inFence = !inFence;
         current?.lines.push(line);
         continue;
       }
       if (!inFence) {
         const heading = line.match(TASK_HEADING);
         if (heading) {
   ```

   with:

   ```js

     for (const line of lines) {
       if (fence.step(line)) {
         current?.lines.push(line);
         continue;
       }
       if (!fence.inFence) {
         const heading = line.match(TASK_HEADING);
         if (heading) {
   ```

Create `swarm/run-plan.js`:

```js
// @ts-check
/**
 * Read a run plan: the epic layer above superagent's task plans. A run
 * plan names its epics (each with the paths it may write and the epics it
 * waits for) and the contracts every epic builds against. The human
 * approves it once; each epic's task plan is either named here (`**Plan:**`)
 * or written by the lead in a PLAN_EPIC job. Pure: text in, data out.
 */
import { globMatches, globsOverlap } from '../core/ownership.js';
import { criticalPathLengths, createFenceTracker } from './plan.js';

/**
 * @typedef {{ path: string, content: string }} Contract
 * @typedef {{ slug: string, title: string, goal: string, deps: string[], writeGlobs: string[], verify: string | null, planPath: string | null }} EpicSpec
 * @typedef {{ title: string, contracts: Contract[], epics: EpicSpec[] }} RunPlan
 */

export class RunPlanError extends Error {}

const H2 = /^##\s+(.*)$/;
const CONTRACT_HEADING = /^###\s+Contract:\s*`([^`]+)`\s*$/;
const EPIC_HEADING = /^###\s+Epic\s+([^\s:]+)\s*:\s*(.*)$/;
const FIELD = /^\*\*(Depends on|Writes|Verify|Plan):\*\*\s*(.*)$/;
export const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** True when the plan has an `## Epics` section outside code fences. */
export const isRunPlan = (/** @type {string} */ text) => {
  const fence = createFenceTracker();
  for (const line of text.split('\n')) {
    if (!fence.step(line) && !fence.inFence && /^##\s+Epics\s*$/.test(line)) return true;
  }
  return false;
};

/** @param {string} text */
const backticked = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());

/**
 * @param {string} text
 * @returns {RunPlan}
 */
export const parseRunPlan = (text) => {
  const lines = text.split('\n');
  const titleLine = lines.find((line) => /^#\s+/.test(line));
  const title = titleLine ? titleLine.replace(/^#\s+/, '').trim() : 'Untitled run plan';

  /** @type {{ path: string, content: string[] | null, inBlock: boolean }[]} */
  const contracts = [];
  /** @type {(EpicSpec & { body: string[] })[]} */
  const epics = [];
  /** @type {'none' | 'contracts' | 'epics'} */
  let section = 'none';
  const fence = createFenceTracker();
  /** @type {(typeof contracts)[number] | null} */
  let contract = null;
  /** @type {(typeof epics)[number] | null} */
  let epic = null;

  for (const line of lines) {
    const wasInFence = fence.inFence;
    if (fence.step(line)) {
      if (contract && contract.content === null && !wasInFence) {
        contract.content = [];
        contract.inBlock = true;
      } else if (contract?.inBlock && wasInFence) {
        contract.inBlock = false;
        contract = null;
      } else {
        epic?.body.push(line);
      }
      continue;
    }
    if (fence.inFence) {
      if (contract?.inBlock) contract.content?.push(line);
      else epic?.body.push(line);
      continue;
    }
    const h2 = line.match(H2);
    if (h2) {
      const name = h2[1].trim();
      section = name === 'Contracts' ? 'contracts' : name === 'Epics' ? 'epics' : 'none';
      contract = null;
      epic = null;
      continue;
    }
    if (section === 'contracts') {
      const c = line.match(CONTRACT_HEADING);
      if (c) {
        contract = { path: c[1].trim(), content: null, inBlock: false };
        contracts.push(contract);
      }
      continue;
    }
    if (section === 'epics') {
      const e = line.match(EPIC_HEADING);
      if (e) {
        epic = {
          slug: e[1],
          title: e[2].trim(),
          goal: '',
          deps: [],
          writeGlobs: [],
          verify: null,
          planPath: null,
          body: [],
        };
        epics.push(epic);
        continue;
      }
      if (!epic) continue;
      const field = line.match(FIELD);
      if (field) {
        const [, name, value] = field;
        if (name === 'Depends on') {
          epic.deps = value
            .split(/[,\s]+/)
            .map((s) => s.replace(/`/g, '').trim())
            .filter((s) => s && !/^[—–-]+$/.test(s) && s.toLowerCase() !== 'none');
        } else if (name === 'Writes') epic.writeGlobs = backticked(value);
        else if (name === 'Verify') epic.verify = backticked(value)[0] ?? null;
        else if (name === 'Plan') epic.planPath = backticked(value)[0] ?? null;
        continue;
      }
      epic.body.push(line);
    }
  }

  /** @type {RunPlan} */
  const plan = {
    title,
    contracts: contracts.map((c) => {
      if (c.content === null) {
        throw new RunPlanError(`contract ${c.path} has no code block with its content`);
      }
      return { path: c.path, content: `${c.content.join('\n')}\n` };
    }),
    epics: epics.map(({ body, ...e }) => ({ ...e, goal: body.join('\n').trim() })),
  };
  validateRunPlan(plan);
  return plan;
};

/** @param {RunPlan} plan */
const validateRunPlan = (plan) => {
  if (!plan.epics.length) throw new RunPlanError('the ## Epics section has no "### Epic" headings');
  const contractPaths = new Set();
  for (const c of plan.contracts) {
    if (/[*?[\]{}]/.test(c.path) || c.path.startsWith('/') || c.path.split('/').includes('..')) {
      throw new RunPlanError(`contract path ${c.path} must be a plain relative file path`);
    }
    if (contractPaths.has(c.path)) throw new RunPlanError(`contract ${c.path} appears twice`);
    contractPaths.add(c.path);
  }
  const slugs = new Set();
  for (const e of plan.epics) {
    if (!SLUG.test(e.slug)) {
      throw new RunPlanError(
        `epic slug "${e.slug}" must be lowercase letters, digits and dashes (at most 40)`,
      );
    }
    if (slugs.has(e.slug)) throw new RunPlanError(`epic ${e.slug} appears twice`);
    slugs.add(e.slug);
    if (!e.writeGlobs.length) {
      throw new RunPlanError(`epic ${e.slug} has no **Writes:** paths`);
    }
    for (const c of plan.contracts) {
      if (e.writeGlobs.some((g) => globMatches(g, c.path))) {
        throw new RunPlanError(
          `epic ${e.slug} may write contract ${c.path}; contracts change only by an architect decision`,
        );
      }
    }
  }
  for (const e of plan.epics) {
    for (const d of e.deps) {
      if (d === e.slug) throw new RunPlanError(`epic ${e.slug} depends on itself`);
      if (!slugs.has(d)) throw new RunPlanError(`epic ${e.slug} depends on unknown epic ${d}`);
    }
  }
  assertAcyclic(plan.epics);
  const reach = reachability(plan.epics);
  for (const a of plan.epics) {
    for (const b of plan.epics) {
      if (a.slug >= b.slug) continue;
      if (reach(a.slug, b.slug) || reach(b.slug, a.slug)) continue;
      const clash = a.writeGlobs.find((g) => b.writeGlobs.some((h) => globsOverlap(g, h)));
      if (clash) {
        throw new RunPlanError(
          `epics ${a.slug} and ${b.slug} can run at the same time but both may write ${clash}; ` +
            'make one depend on the other or split the paths',
        );
      }
    }
  }
};

/** @param {EpicSpec[]} epics */
const epicNumbers = (epics) => new Map(epics.map((e, i) => [e.slug, i + 1]));

/** @param {EpicSpec[]} epics */
const assertAcyclic = (epics) => {
  const bySlug = new Map(epics.map((e) => [e.slug, e]));
  const state = new Map();
  const visit = (/** @type {string} */ slug, /** @type {string[]} */ trail) => {
    if (state.get(slug) === 'done') return;
    if (state.get(slug) === 'active') {
      throw new RunPlanError(`epic dependency cycle: ${[...trail, slug].join(' → ')}`);
    }
    state.set(slug, 'active');
    for (const d of bySlug.get(slug)?.deps ?? []) visit(d, [...trail, slug]);
    state.set(slug, 'done');
  };
  for (const e of epics) visit(e.slug, []);
};

/** Whether `from` (transitively) depends on `to`. @param {EpicSpec[]} epics */
const reachability = (epics) => {
  const bySlug = new Map(epics.map((e) => [e.slug, e]));
  return (/** @type {string} */ from, /** @type {string} */ to) => {
    const seen = new Set();
    const stack = [...(bySlug.get(from)?.deps ?? [])];
    while (stack.length) {
      const s = /** @type {string} */ (stack.pop());
      if (s === to) return true;
      if (seen.has(s)) continue;
      seen.add(s);
      stack.push(...(bySlug.get(s)?.deps ?? []));
    }
    return false;
  };
};

/**
 * Longest chain of epics from each epic to the end of the run, itself
 * included: the scheduler weights an epic's tasks by it.
 * @param {Pick<EpicSpec, 'slug' | 'deps'>[]} epics
 * @returns {Map<string, number>}
 */
export const epicChainLengths = (epics) => {
  const order = epicNumbers(/** @type {EpicSpec[]} */ (epics));
  const lengths = criticalPathLengths(
    epics.map((e) => ({
      n: /** @type {number} */ (order.get(e.slug)),
      deps: e.deps.map((d) => /** @type {number} */ (order.get(d))),
    })),
  );
  return new Map(epics.map((e) => [e.slug, lengths.get(order.get(e.slug) ?? 0) ?? 1]));
};

/**
 * What is wrong with an epic's task plan, as lines for the lead to fix.
 * Every file a task names must fall inside the epic's write paths, and no
 * task may name a contract.
 * @param {import('./plan.js').Plan} plan
 * @param {{ writeGlobs: string[], contracts: string[] }} epic
 * @returns {string[]}
 */
export const checkEpicPlan = (plan, { writeGlobs, contracts }) => {
  /** @type {string[]} */
  const problems = [];
  for (const t of plan.tasks) {
    for (const file of t.writeGlobs) {
      if (contracts.some((c) => globMatches(file, c) || globMatches(c, file))) {
        problems.push(`Task ${t.n} names contract ${file}; contracts are read-only for tasks`);
      } else if (!writeGlobs.some((g) => globMatches(g, file))) {
        problems.push(
          `Task ${t.n} names ${file}, outside this epic's paths (${writeGlobs.join(', ')})`,
        );
      }
    }
  }
  return problems;
};

/**
 * A flat superagent plan as a run plan of one epic, `main`, that may write
 * anything: phase 1's shape.
 * @param {import('./plan.js').Plan} plan
 * @returns {RunPlan}
 */
export const flatRunPlan = (plan) => ({
  title: plan.title,
  contracts: [],
  epics: [
    {
      slug: 'main',
      title: plan.title,
      goal: '',
      deps: [],
      writeGlobs: ['**'],
      verify: null,
      planPath: null,
    },
  ],
});
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/run-plan.test.mjs tests/swarm/plan.test.mjs`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/plan.js swarm/run-plan.js tests/swarm/plan.test.mjs tests/swarm/run-plan.test.mjs
git commit -m "feat(swarm): parse run plans; fences nest as in CommonMark"
```

---

### Task 4: Decision blocks

**Files:**
- Create: `swarm/decisions.js`
- Test: `tests/swarm/decisions.test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces (from `swarm/decisions.js`):
  - `extractBlock(text, name): string|null`: the last complete `<<<NAME … NAME>>>` block.
  - `LEAD_DECISIONS` (`revise_task`, `split_task`, `accept`, `contract_change`, `abort_epic`), `ARCHITECT_DECISIONS` (`approve`, `reject`), `MAX_SPLIT` (8).
  - `isThreePartRuling(ruling): boolean`: "what — why — what changes", em or plain dashes.
  - `leadDecisionProblems(d)`, `architectDecisionProblems(d)`: `string[]` of shape problems. Required fields: `revise_task` brief and ruling (files and verify optional); `split_task` 2–8 tasks with title and brief; `accept` ruling; `contract_change` request and ruling; `abort_epic` reason; `approve` files `{ path, content }[]` and ruling; `reject` ruling.
  - `parseDecision(text, 'lead'|'architect')` → `{ decision }` or `{ problems }`. The block is `<<<SWARM-DECISION {json} SWARM-DECISION>>>`.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/decisions.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractBlock,
  parseDecision,
  leadDecisionProblems,
  architectDecisionProblems,
  isThreePartRuling,
} from '../../swarm/decisions.js';

const reply = (json) =>
  `I looked at it.\n\n<<<SWARM-DECISION\n${JSON.stringify(json)}\nSWARM-DECISION>>>\n`;

test('extractBlock returns the last complete block', () => {
  const text = '<<<X\nfirst\nX>>>\nprose\n<<<X\nsecond\nline\nX>>>\n<<<X\nunclosed';
  assert.equal(extractBlock(text, 'X'), 'second\nline');
  assert.equal(extractBlock('nothing', 'X'), null);
});

test('a valid lead decision parses', () => {
  const r = parseDecision(
    reply({ decision: 'revise_task', brief: 'Do it this way.', ruling: 'narrower scope' }),
    'lead',
  );
  assert.deepEqual(r, {
    ok: true,
    decision: { decision: 'revise_task', brief: 'Do it this way.', ruling: 'narrower scope' },
  });
});

test('parseDecision explains what is wrong', () => {
  assert.deepEqual(parseDecision('no block', 'lead'), {
    ok: false,
    problems: ['no <<<SWARM-DECISION … SWARM-DECISION>>> block'],
  });
  const notJson = parseDecision('<<<SWARM-DECISION\n{nope\nSWARM-DECISION>>>', 'lead');
  assert.equal(notJson.ok, false);
  assert.match(notJson.problems[0], /not JSON/);
  assert.deepEqual(parseDecision(reply({ decision: 'shrug' }), 'lead').problems, [
    '"decision" must be one of revise_task, split_task, accept, contract_change, abort_epic',
  ]);
});

test('each lead decision has its required fields', () => {
  assert.deepEqual(leadDecisionProblems({ decision: 'revise_task', ruling: 'r' }), [
    '"brief" is required: the full new task brief',
  ]);
  assert.deepEqual(
    leadDecisionProblems({ decision: 'revise_task', ruling: 'r', brief: 'b', files: ['../x'] }),
    ['"files" must be a non-empty list of relative paths'],
  );
  assert.deepEqual(leadDecisionProblems({ decision: 'split_task', ruling: 'r', tasks: [{}] }), [
    '"tasks" must list 2 to 8 tasks',
  ]);
  assert.deepEqual(
    leadDecisionProblems({
      decision: 'split_task',
      ruling: 'r',
      tasks: [
        { title: 'a', brief: 'b', files: ['src/a.js'] },
        { title: 'c', brief: 'd' },
      ],
    }),
    ['tasks[1].files must be a non-empty list of relative paths'],
  );
  assert.deepEqual(leadDecisionProblems({ decision: 'accept', ruling: 'fine' }), [
    'an accept "ruling" reads "<what> — <why> — <cost if wrong>"',
  ]);
  assert.deepEqual(
    leadDecisionProblems({
      decision: 'accept',
      ruling: 'Leave the slow path — only admins hit it — a slow admin page',
    }),
    [],
  );
  assert.deepEqual(leadDecisionProblems({ decision: 'contract_change', ruling: 'r' }), [
    '"request" is required: what must change and why',
  ]);
  assert.deepEqual(leadDecisionProblems({ decision: 'abort_epic' }), ['"reason" is required']);
  assert.deepEqual(leadDecisionProblems({ decision: 'abort_epic', reason: 'wrong idea' }), []);
});

test('architect decisions approve with files or reject', () => {
  assert.deepEqual(
    architectDecisionProblems({
      decision: 'approve',
      ruling: 'r',
      files: [{ path: 'src/c.js', content: 'x' }],
    }),
    [],
  );
  assert.deepEqual(architectDecisionProblems({ decision: 'approve', ruling: 'r' }), [
    '"files" must list each changed contract as { "path", "content" }',
  ]);
  assert.deepEqual(architectDecisionProblems({ decision: 'reject' }), ['"ruling" is required']);
  assert.equal(parseDecision(reply({ decision: 'reject', ruling: 'no' }), 'architect').ok, true);
});

test('isThreePartRuling accepts em dashes and plain dashes', () => {
  assert.ok(isThreePartRuling('a — b — c'));
  assert.ok(isThreePartRuling('a - b - c'));
  assert.ok(!isThreePartRuling('a — b'));
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/decisions.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `swarm/decisions.js`.

- [ ] **Step 3: Implement**

Create `swarm/decisions.js`:

```js
// @ts-check
/**
 * What the lead and the architect answer, and how a node reads it. Both
 * reply in prose and end with one block:
 *
 *     <<<SWARM-DECISION
 *     { "decision": "revise_task", ... }
 *     SWARM-DECISION>>>
 *
 * The lead also writes epic task plans between `<<<SWARM-PLAN` and
 * `SWARM-PLAN>>>`. Pure: text in, data out. The broker validates again
 * before acting, so a node on a different version cannot slip a bad
 * decision past it.
 */

/**
 * @typedef {{ title: string, brief: string, files: string[], verify?: string | null }} SplitTask
 * @typedef {{ decision: 'revise_task', brief: string, files?: string[], verify?: string | null, ruling: string }
 *   | { decision: 'split_task', tasks: SplitTask[], ruling: string }
 *   | { decision: 'accept', ruling: string }
 *   | { decision: 'contract_change', request: string, ruling: string }
 *   | { decision: 'abort_epic', reason: string }} LeadDecision
 * @typedef {{ decision: 'approve', files: { path: string, content: string }[], ruling: string }
 *   | { decision: 'reject', ruling: string }} ArchitectDecision
 */

export const LEAD_DECISIONS = [
  'revise_task',
  'split_task',
  'accept',
  'contract_change',
  'abort_epic',
];
export const ARCHITECT_DECISIONS = ['approve', 'reject'];
export const MAX_SPLIT = 8;

/** The text of the last `<<<NAME` … `NAME>>>` block, or null. @param {string} text @param {string} name */
export const extractBlock = (text, name) => {
  const lines = String(text ?? '').split('\n');
  /** @type {string | null} */
  let found = null;
  /** @type {string[] | null} */
  let current = null;
  for (const line of lines) {
    if (current === null && line.trim() === `<<<${name}`) current = [];
    else if (current !== null && line.trim() === `${name}>>>`) {
      found = current.join('\n');
      current = null;
    } else current?.push(line);
  }
  return found;
};

const isText = (/** @type {unknown} */ v) => typeof v === 'string' && v.trim().length > 0;
const isPathList = (/** @type {unknown} */ v) =>
  Array.isArray(v) && v.length > 0 && v.every((p) => isText(p) && !/^\/|(^|\/)\.\.(\/|$)/.test(p));

/** `<what> — <why> — <cost if wrong>`: the spec's shape for accepting a known gap. */
export const isThreePartRuling = (/** @type {unknown} */ ruling) =>
  isText(ruling) &&
  String(ruling)
    .split(/\s+[—–]\s+|\s+-{1,2}\s+/)
    .filter((part) => part.trim()).length >= 3;

/**
 * Check a lead decision's shape. Returns the problems; empty means valid.
 * @param {any} d
 * @returns {string[]}
 */
export const leadDecisionProblems = (d) => {
  if (!d || typeof d !== 'object') return ['the decision is not a JSON object'];
  if (!LEAD_DECISIONS.includes(d.decision)) {
    return [`"decision" must be one of ${LEAD_DECISIONS.join(', ')}`];
  }
  /** @type {string[]} */
  const problems = [];
  if (d.decision !== 'abort_epic' && !isText(d.ruling)) problems.push('"ruling" is required');
  switch (d.decision) {
    case 'revise_task':
      if (!isText(d.brief)) problems.push('"brief" is required: the full new task brief');
      if (d.files !== undefined && !isPathList(d.files))
        problems.push('"files" must be a non-empty list of relative paths');
      break;
    case 'split_task':
      if (!Array.isArray(d.tasks) || d.tasks.length < 2 || d.tasks.length > MAX_SPLIT) {
        problems.push(`"tasks" must list 2 to ${MAX_SPLIT} tasks`);
        break;
      }
      d.tasks.forEach((/** @type {any} */ t, /** @type {number} */ i) => {
        if (!isText(t?.title)) problems.push(`tasks[${i}].title is required`);
        if (!isText(t?.brief)) problems.push(`tasks[${i}].brief is required`);
        if (!isPathList(t?.files))
          problems.push(`tasks[${i}].files must be a non-empty list of relative paths`);
      });
      break;
    case 'accept':
      if (isText(d.ruling) && !isThreePartRuling(d.ruling))
        problems.push('an accept "ruling" reads "<what> — <why> — <cost if wrong>"');
      break;
    case 'contract_change':
      if (!isText(d.request)) problems.push('"request" is required: what must change and why');
      break;
    case 'abort_epic':
      if (!isText(d.reason)) problems.push('"reason" is required');
      break;
  }
  return problems;
};

/** @param {any} d @returns {string[]} */
export const architectDecisionProblems = (d) => {
  if (!d || typeof d !== 'object') return ['the decision is not a JSON object'];
  if (!ARCHITECT_DECISIONS.includes(d.decision)) {
    return [`"decision" must be one of ${ARCHITECT_DECISIONS.join(', ')}`];
  }
  /** @type {string[]} */
  const problems = [];
  if (!isText(d.ruling)) problems.push('"ruling" is required');
  if (d.decision === 'approve') {
    if (!Array.isArray(d.files) || !d.files.length) {
      problems.push('"files" must list each changed contract as { "path", "content" }');
    } else {
      d.files.forEach((/** @type {any} */ f, /** @type {number} */ i) => {
        if (!isPathList([f?.path])) problems.push(`files[${i}].path must be a relative path`);
        if (typeof f?.content !== 'string') problems.push(`files[${i}].content must be a string`);
      });
    }
  }
  return problems;
};

/**
 * Read the decision block out of an agent's reply.
 * @param {string} text
 * @param {'lead' | 'architect'} who
 * @returns {{ ok: true, decision: any } | { ok: false, problems: string[] }}
 */
export const parseDecision = (text, who) => {
  const block = extractBlock(text, 'SWARM-DECISION');
  if (block === null) {
    return { ok: false, problems: ['no <<<SWARM-DECISION … SWARM-DECISION>>> block'] };
  }
  let decision;
  try {
    decision = JSON.parse(block);
  } catch (error) {
    return {
      ok: false,
      problems: [`the block is not JSON: ${/** @type {Error} */ (error).message}`],
    };
  }
  const problems =
    who === 'lead' ? leadDecisionProblems(decision) : architectDecisionProblems(decision);
  return problems.length ? { ok: false, problems } : { ok: true, decision };
};
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test tests/swarm/decisions.test.mjs`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/decisions.js tests/swarm/decisions.test.mjs
git commit -m "feat(swarm): parse and validate lead and architect decisions"
```

---

### Task 5: Exchange: lazy refs, plumbing commits, stack

**Files:**
- Modify: `swarm/exchange.js`
- Test: `tests/swarm/exchange.test.mjs`

**Interfaces:**
- Consumes: `git`, `GitError` from `swarm/git.js`.
- Produces (from `swarm/exchange.js`):
  - `stackBranch(runId, n, slug)` → `swarm-stack/<run>/<NN>-<slug>` (two-digit `NN`).
  - `createRunRefs({ exchange, runId, baseSha, runSha = baseSha, epicSlug = null })`: creates the run branch at `runSha` (the contract commit, when the run plan has contracts), and an epic branch only when `epicSlug` is given. Epic branches are otherwise created by `ensureRef` at their first merge.
  - `ensureRef(exchange, ref, sha)`: creates `ref` at `sha` unless it exists; returns the ref's sha.
  - `commitFiles({ repo, parent, files, message })` → sha: commits `files` (`{ path, content }[]`) on top of `parent` with plumbing (`read-tree`, `hash-object`, `update-index`, `write-tree`, `commit-tree`) in a bare repo, with no checkout and no ref moved. Contract commits and approved contract changes use it.
  - `publishStack({ repoRoot, exchange, runId, layers })`: sets each layer's `branch` to its `sha` in the exchange, then force-fetches `swarm-stack/<run>/*` into the user's repository, so running it again moves them.

- [ ] **Step 1: Write the failing test**

Replace the whole of `tests/swarm/exchange.test.mjs` with:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { git, gitOut, isAncestor, GitError } from '../../swarm/git.js';
import {
  ensureExchange,
  fetchBase,
  createRunRefs,
  casRef,
  syncBack,
  runBranch,
  epicBranch,
  jobRef,
  exchangePath,
  stackBranch,
  commitFiles,
  ensureRef,
  publishStack,
} from '../../swarm/exchange.js';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

test('ref names never nest a branch under another branch', () => {
  assert.equal(runBranch('r1'), 'swarm/r1');
  assert.equal(epicBranch('r1', 'main'), 'swarm-epic/r1/main');
  assert.equal(jobRef('r1', 'job_a', 2), 'refs/swarm/r1/j/job_a/2');
  assert.equal(stackBranch('r1', 2, 'api'), 'swarm-stack/r1/02-api');
});

test('git rejects with GitError unless allowFail is set', async () => {
  const repo = await makeRepo();
  await assert.rejects(git(repo, ['rev-parse', 'no-such-ref']), GitError);
  const r = await git(repo, ['rev-parse', 'no-such-ref'], { allowFail: true });
  assert.notEqual(r.code, 0);
});

test('the exchange repo gets the base, run refs, CAS updates and syncs back', async () => {
  const repo = await makeRepo();
  const head = await gitOut(repo, ['rev-parse', 'HEAD']);
  const swarmDir = path.join(tmpDir('swarm-dir'), '.swarm');
  const exchange = await ensureExchange({ repoRoot: repo, swarmDir });
  assert.equal(exchange, exchangePath(swarmDir));
  assert.equal(await ensureExchange({ repoRoot: repo, swarmDir }), exchange, 'idempotent');

  writeFile(repo, 'later.txt', 'x\n');
  const later = await commitAll(repo, 'later');
  const base = await fetchBase({ exchange, repoRoot: repo, runId: 'r1' });
  assert.equal(base, later);
  assert.ok(await isAncestor(exchange, head, base));

  await createRunRefs({ exchange, runId: 'r1', baseSha: base, epicSlug: 'main' });
  await assert.rejects(createRunRefs({ exchange, runId: 'r1', baseSha: base, epicSlug: 'main' }));
  assert.equal(await gitOut(exchange, ['rev-parse', 'refs/heads/swarm-epic/r1/main']), base);

  assert.equal(await casRef(exchange, 'refs/heads/swarm/r1', head, base), true);
  assert.equal(await casRef(exchange, 'refs/heads/swarm/r1', base, base), false, 'stale old value');

  await syncBack({ repoRoot: repo, exchange, runId: 'r1' });
  assert.equal(await gitOut(repo, ['rev-parse', 'refs/heads/swarm/r1']), head);
});

test('commitFiles commits on a parent in a bare repo without moving refs', async () => {
  const repo = await makeRepo();
  const swarmDir = path.join(tmpDir('swarm-dir'), '.swarm');
  const exchange = await ensureExchange({ repoRoot: repo, swarmDir });
  const base = await fetchBase({ exchange, repoRoot: repo, runId: 'r2' });
  const sha = await commitFiles({
    repo: exchange,
    parent: base,
    files: [
      { path: 'src/contracts/a.js', content: 'export const A = 1;\n' },
      { path: 'README.md', content: 'changed\n' },
    ],
    message: 'superswarm: contracts',
  });
  assert.equal(await gitOut(exchange, ['rev-parse', `${sha}^`]), base);
  assert.equal(
    await gitOut(exchange, ['show', `${sha}:src/contracts/a.js`]),
    'export const A = 1;',
  );
  assert.equal(await gitOut(exchange, ['show', `${sha}:README.md`]), 'changed');
  assert.equal(await gitOut(exchange, ['log', '-1', '--format=%s', sha]), 'superswarm: contracts');

  await createRunRefs({ exchange, runId: 'r2', baseSha: base, runSha: sha });
  assert.equal(await gitOut(exchange, ['rev-parse', 'refs/heads/swarm/r2']), sha);
  const missing = await git(
    exchange,
    ['rev-parse', '-q', '--verify', 'refs/heads/swarm-epic/r2/main'],
    { allowFail: true },
  );
  assert.notEqual(missing.code, 0, 'no epic branch without an epic slug');
  assert.equal(await ensureRef(exchange, 'refs/heads/swarm-epic/r2/a', sha), sha);
  assert.equal(
    await ensureRef(exchange, 'refs/heads/swarm-epic/r2/a', base),
    sha,
    'an existing ref is kept',
  );

  await publishStack({
    repoRoot: repo,
    exchange,
    runId: 'r2',
    layers: [
      { branch: stackBranch('r2', 1, 'a'), sha: base },
      { branch: stackBranch('r2', 2, 'b'), sha },
    ],
  });
  assert.equal(await gitOut(repo, ['rev-parse', 'refs/heads/swarm-stack/r2/01-a']), base);
  assert.equal(await gitOut(repo, ['rev-parse', 'refs/heads/swarm-stack/r2/02-b']), sha);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/exchange.test.mjs`
Expected: FAIL. `stackBranch` and `commitFiles` aren't exported.

- [ ] **Step 3: Implement**

Replace the whole of `swarm/exchange.js` with:

```js
// @ts-check
/**
 * The exchange repo: a bare clone under `.swarm/` that holds every swarm
 * ref. Nodes fetch from and push to it; the user's own repository is only
 * ever written by `syncBack`, and only the `swarm/<run>` branch.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { git, gitOut } from './git.js';

export const runBranch = (/** @type {string} */ runId) => `swarm/${runId}`;
export const epicBranch = (/** @type {string} */ runId, /** @type {string} */ slug) =>
  `swarm-epic/${runId}/${slug}`;
/** A run's stacked-PR layer: one branch per integrated epic, in integration order. */
export const stackBranch = (
  /** @type {string} */ runId,
  /** @type {number} */ index,
  /** @type {string} */ slug,
) => `swarm-stack/${runId}/${String(index).padStart(2, '0')}-${slug}`;
export const jobRef = (
  /** @type {string} */ runId,
  /** @type {string} */ jobId,
  /** @type {number} */ epoch,
) => `refs/swarm/${runId}/j/${jobId}/${epoch}`;

export const exchangePath = (/** @type {string} */ swarmDir) => path.join(swarmDir, 'exchange.git');

/**
 * Create the exchange repo if it does not exist yet.
 * @param {{ repoRoot: string, swarmDir: string }} o
 */
export const ensureExchange = async ({ repoRoot, swarmDir }) => {
  const dir = exchangePath(swarmDir);
  if (!fs.existsSync(path.join(dir, 'HEAD'))) {
    fs.mkdirSync(swarmDir, { recursive: true });
    await git(swarmDir, ['clone', '-q', '--bare', '--local', '--no-tags', repoRoot, dir]);
    for (const [key, value] of [
      ['uploadpack.allowFilter', 'true'],
      ['uploadpack.allowAnySHA1InWant', 'true'],
      ['gc.auto', '0'],
    ]) {
      await git(dir, ['config', key, value]);
    }
  }
  return dir;
};

/**
 * Bring the user's current HEAD into the exchange repo for a new run.
 * @param {{ exchange: string, repoRoot: string, runId: string }} o
 */
export const fetchBase = async ({ exchange, repoRoot, runId }) => {
  const ref = `refs/swarm/${runId}/base`;
  await git(exchange, ['fetch', '-q', '--no-tags', repoRoot, `+HEAD:${ref}`]);
  return gitOut(exchange, ['rev-parse', ref]);
};

/**
 * Create the run branch at `runSha` (the base, or the commit adding the
 * run's contracts) and, for a flat run, its one epic branch. Epic branches
 * of a run plan are created when the merge queue first needs them.
 * @param {{ exchange: string, runId: string, baseSha: string, runSha?: string, epicSlug?: string | null }} o
 */
export const createRunRefs = async ({
  exchange,
  runId,
  baseSha,
  runSha = baseSha,
  epicSlug = null,
}) => {
  await git(exchange, ['update-ref', `refs/heads/${runBranch(runId)}`, runSha, '']);
  if (epicSlug) {
    await git(exchange, ['update-ref', `refs/heads/${epicBranch(runId, epicSlug)}`, runSha, '']);
  }
};

/**
 * Create `ref` at `sha` unless it exists. Returns its current value.
 * @param {string} exchange @param {string} ref @param {string} sha
 */
export const ensureRef = async (exchange, ref, sha) => {
  const current = await git(exchange, ['rev-parse', '-q', '--verify', ref], { allowFail: true });
  if (current.code === 0) return current.stdout.trim();
  await git(exchange, ['update-ref', ref, sha, '']);
  return sha;
};

/**
 * Commit `files` on top of `parent` in a bare repository, without a
 * worktree: a throwaway index, `hash-object`, `write-tree`, `commit-tree`.
 * Returns the new commit; no ref moves.
 * @param {{ repo: string, parent: string, files: { path: string, content: string }[], message: string }} o
 */
export const commitFiles = async ({ repo, parent, files, message }) => {
  const index = path.join(os.tmpdir(), `superswarm-index-${crypto.randomBytes(6).toString('hex')}`);
  const env = { GIT_INDEX_FILE: index };
  try {
    await git(repo, ['read-tree', parent], { env });
    for (const f of files) {
      const blob = (
        await git(repo, ['hash-object', '-w', '--stdin'], { input: f.content })
      ).stdout.trim();
      await git(repo, ['update-index', '--add', '--cacheinfo', `100644,${blob},${f.path}`], {
        env,
      });
    }
    const tree = (await git(repo, ['write-tree'], { env })).stdout.trim();
    return (await git(repo, ['commit-tree', tree, '-p', parent, '-m', message])).stdout.trim();
  } finally {
    fs.rmSync(index, { force: true });
  }
};

/** Move `ref` from `oldSha` to `newSha`; false if it no longer points at `oldSha`. */
export const casRef = async (
  /** @type {string} */ exchange,
  /** @type {string} */ ref,
  /** @type {string} */ newSha,
  /** @type {string} */ oldSha,
) => (await git(exchange, ['update-ref', ref, newSha, oldSha], { allowFail: true })).code === 0;

/**
 * Copy the run branch into the user's repository.
 * @param {{ repoRoot: string, exchange: string, runId: string }} o
 */
export const syncBack = async ({ repoRoot, exchange, runId }) => {
  const branch = runBranch(runId);
  await git(repoRoot, [
    'fetch',
    '-q',
    '--no-tags',
    exchange,
    `+refs/heads/${branch}:refs/heads/${branch}`,
  ]);
};

/**
 * Point each stack branch at its layer's commit in the exchange repo, then
 * copy them into the user's repository.
 * @param {{ repoRoot: string, exchange: string, runId: string, layers: { branch: string, sha: string }[] }} o
 */
export const publishStack = async ({ repoRoot, exchange, runId, layers }) => {
  for (const layer of layers) {
    await git(exchange, ['update-ref', `refs/heads/${layer.branch}`, layer.sha]);
  }
  await git(repoRoot, [
    'fetch',
    '-q',
    '--no-tags',
    exchange,
    `+refs/heads/swarm-stack/${runId}/*:refs/heads/swarm-stack/${runId}/*`,
  ]);
};
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bash tests/swarm/run-tests.sh`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/exchange.js tests/swarm/exchange.test.mjs
git commit -m "feat(swarm): exchange helpers for lazy epic refs, plumbing commits and stacks"
```

---

### Task 6: Epic lifecycle, rulings and budgets in the scheduler

**Files:**
- Modify: `swarm/records.js` (whole file)
- Modify: `swarm/transitions.js` (whole file)
- Modify: `swarm/scheduler.js`
- Test: `tests/swarm/hierarchy.test.mjs`

**Interfaces:**
- Consumes: schema v2 (Task 2); `parseRunPlan`, `checkEpicPlan`, `epicChainLengths`, `flatRunPlan` (Task 3); `parseDecision`, `isThreePartRuling` (Task 4); `runBranch` (Task 5); `parsePlan` from `swarm/plan.js`; `globsOverlap`, `globMatches` from `core/ownership.js`.
- Produces:
  - From `swarm/records.js` (phase 1 exports kept):
    - `AGENT_FOR` adds `PLAN_EPIC`, `ADJUDICATE`, `ARCHITECT_DECISION` → `oracle` and `PLAN_REVIEW` → `plan-reviewer`. `JUDGMENT_PRIORITY` (2000) puts judgment jobs ahead of reviews. `EPIC_WEIGHT` (100).
    - `runContracts(store, runId)` → contract paths; `runOptions(store, runId)` → `{ adjudicate, maxAdjudications }` as fixed when the run started; `implementInput(store, task)` → the write job's input, now with `protectedGlobs` (the contracts) and `epicVerify`.
    - `insertTasks(store, at, { runId, epicId, tasks, basePriority, lengths })`, `releaseReadyTasks(store, at, epicId)` (replaces phase 1's `unblockDependents`), `startEpic(store, at, epicId, forkSha)`, `planEpicJob(store, epic)`, `adjudicationPacket(store, task, reason)`.
    - `escalateTask(store, at, id, reason, { adjudicate = true })`: while the run allows it and the task has had fewer than `maxAdjudications` rulings, it counts one, sets the reason to "… (the lead is ruling)" and queues an `ADJUDICATE` job with the packet. Otherwise it escalates to a human as in phase 1. Infrastructure failures pass `adjudicate: false`.
    - `checkBudget(store, at, runId)`, `budgetUse(run)` → `{ fraction, label }|null`, `formatUsd(usd)` (4 decimals under a cent).
  - From `swarm/transitions.js`: `applyJobResult` now handles `PLAN_EPIC`, `ADJUDICATE` and `ARCHITECT_DECISION` results; `applyIntegrateResult` records `run_sha` and `integrated_at` and starts each epic whose dependencies are now all integrated, forked from the new run tip; `retryEntity` resets a task's rulings and replans an unplanned epic; new `nextContractChange(store)` and `applyContractResult(store, at, runId, result)` for Task 7.
  - From `swarm/scheduler.js`: `createRun({ runId?, planPath, baseSha, runSha?, baseRef?, plan? | runPlan?, epicPlans?, budget?, options? })`. A `plan` (flat) still works exactly as in phase 1. Epics start `BLOCKED`; root epics start at once at `runSha`; an epic with tasks (from `epicPlans` or its `**Plan:**`) goes to `EXECUTING`, one without goes to `PLANNING` with a `PLAN_EPIC` job. `complete` calls `checkBudget`. `resumeRun(runId, { addUsd?, addTokens? })` raises the budget, and throws (status 409) if the run would still be over it. `status()` adds `budget`, per-epic `merged`/`total`, `rulings`, and each task's `epic` slug.

How the decisions act (all in one transaction, each recording a `RULING`
event `{ by, task, epic, decision, ruling, escalation, … }`):

| Decision | Effect |
|---|---|
| `revise_task` | New brief (and files, verify if given) → the task restarts from the epic tip |
| `split_task` | 2–8 new tasks, chained in order; the original is `CANCELLED` and its dependents wait for the last part |
| `accept` | The task's head goes to the merge queue (`QUEUED`); refused without a head or for a merge conflict |
| `contract_change` | An `ARCHITECT_DECISION` job with the request |
| `abort_epic` | The epic is `ABORTED`, its open tasks `CANCELLED`; the run waits for a human |
| architect `approve` | Files must be existing contracts → `runs.pending_contract`, for the merge queue |
| architect `reject` | The task waits for a human |

A decision with paths outside the epic, paths on a contract, or a bad shape
goes to a human. An epic plan is reparsed and checked on the broker too
(`checkEpicPlan`); a failure escalates the epic.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/hierarchy.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../../swarm/store.js';
import { createScheduler } from '../../swarm/scheduler.js';
import {
  applyJobResult,
  applyMergeResult,
  applyIntegrateResult,
  applyContractResult,
  nextContractChange,
  retryEntity,
} from '../../swarm/transitions.js';

const SHA = (c) => c.repeat(40);
const task = (n, writeGlobs, deps = []) => ({
  n,
  title: `T${n}`,
  brief: `### Task ${n}`,
  writeGlobs,
  readGlobs: [],
  verify: null,
  deps,
});
const epic = (slug, deps, writeGlobs, extra = {}) => ({
  slug,
  title: `Epic ${slug}`,
  goal: `Build ${slug}.`,
  deps,
  writeGlobs,
  verify: null,
  planPath: null,
  ...extra,
});

/** A three-epic run: core (planned by the lead), cli (plan given), api (waits for core). */
const setup = ({
  options = { adjudicate: true, maxAdjudications: 2 },
  budget = {},
  epicPlans,
} = {}) => {
  const clock = { t: 1_000 };
  const store = openStore(':memory:');
  const s = createScheduler({
    store,
    now: () => clock.t,
    leaseMs: 90_000,
    deadlinesMin: {},
    applyResult: applyJobResult,
  });
  s.createRun({
    runId: 'r1',
    planPath: 'run.md',
    baseSha: SHA('0'),
    runSha: SHA('c'),
    baseRef: 'main',
    runPlan: {
      title: 'Run',
      contracts: [{ path: 'src/contract.js', content: 'x\n' }],
      epics: [
        epic('core', [], ['src/core/**']),
        epic('api', ['core'], ['src/api/**']),
        epic('cli', [], ['src/cli/**']),
      ],
    },
    epicPlans: epicPlans ?? {
      cli: { title: 'CLI', tasks: [task(1, ['src/cli/a.js']), task(2, ['src/cli/b.js'], [1])] },
    },
    budget,
    options,
  });
  const epicRow = (slug) => store.get('SELECT * FROM epics WHERE slug = ?', slug);
  const taskRow = (slug, n) =>
    store.get(
      'SELECT t.* FROM tasks t JOIN epics e ON e.id = t.epic_id WHERE e.slug = ? AND t.n = ?',
      slug,
      n,
    );
  const pool = [];
  const leaseOne = (kind, pred = () => true) => {
    pool.push(...s.lease('local', 20));
    const i = pool.findIndex((j) => (!kind || j.kind === kind) && pred(j));
    assert.ok(i >= 0, `expected a ${kind ?? 'any'} job; pool: ${pool.map((j) => j.kind)}`);
    return pool.splice(i, 1)[0];
  };
  const finish = (job, result) => s.complete('local', job.id, job.epoch, result);
  const events = (type) =>
    store
      .all('SELECT * FROM events WHERE type = ? ORDER BY seq', type)
      .map((e) => ({ ...e, payload: e.payload && JSON.parse(e.payload) }));
  return { store, s, clock, epicRow, taskRow, leaseOne, finish, events };
};

const CORE_PLAN = `# Core

### Task 1: Model

- Create: \`src/core/model.js\`

### Task 2: Store

- Create: \`src/core/store.js\`

## Task Order & Dependencies

| Task | Agent | Depends on |
|---|---|---|
| 1 | implementer | — |
| 2 | implementer | 1 |
`;

/** Take a task from READY to MERGED with a fake head and merge commit. */
const landTask = (h, slug, n, mergeSha) => {
  const id = h.taskRow(slug, n).id;
  h.finish(
    h.leaseOne(null, (j) => j.taskId === id && ['IMPLEMENT', 'FIX'].includes(j.kind)),
    {
      outcome: 'done',
      headSha: SHA('h'),
      sessionID: `ses_${slug}_${n}`,
      report: 'r',
    },
  );
  h.finish(
    h.leaseOne(null, (j) => j.taskId === id && ['REVIEW', 'RE_REVIEW'].includes(j.kind)),
    {
      outcome: 'approve',
    },
  );
  applyMergeResult(h.store, 2_000, id, { ok: true, mergeSha });
};

const finishEpic = (h, slug, runSha) => {
  const e = h.epicRow(slug);
  h.finish(
    h.leaseOne('FINAL_REVIEW', (j) => j.epicId === e.id),
    { outcome: 'approve' },
  );
  return applyIntegrateResult(h.store, 3_000, e.id, { ok: true, tipSha: e.tip_sha, runSha });
};

test('a run plan starts its root epics and holds the rest', () => {
  const h = setup();
  assert.equal(h.epicRow('core').status, 'PLANNING');
  assert.equal(h.epicRow('cli').status, 'EXECUTING');
  assert.equal(h.epicRow('api').status, 'BLOCKED');
  assert.equal(h.epicRow('core').fork_sha, SHA('c'), 'epics fork from the contract commit');
  assert.deepEqual(
    h.store.all('SELECT glob FROM contracts').map((r) => r.glob),
    ['src/contract.js'],
  );
  assert.equal(h.store.get('SELECT base_ref FROM runs').base_ref, 'main');
  const plan = h.leaseOne('PLAN_EPIC');
  assert.equal(plan.agent, 'oracle');
  assert.equal(plan.input.slug, 'core');
  assert.deepEqual(plan.input.writeGlobs, ['src/core/**']);
  assert.deepEqual(plan.input.contracts, ['src/contract.js']);
  assert.equal(plan.input.startSha, SHA('c'));
  assert.equal(plan.input.reviewAgent, 'plan-reviewer');
  const impl = h.leaseOne('IMPLEMENT');
  assert.equal(impl.input.n, 1);
  assert.deepEqual(impl.input.protectedGlobs, ['src/contract.js']);
  assert.equal(h.taskRow('cli', 2).status, 'BLOCKED');
});

test('an approved epic plan becomes tasks weighted by the epics that wait on it', () => {
  const h = setup();
  h.finish(h.leaseOne('PLAN_EPIC'), { outcome: 'approved', planText: CORE_PLAN, rounds: 2 });
  const core = h.epicRow('core');
  assert.equal(core.status, 'EXECUTING');
  assert.equal(core.plan_text, CORE_PLAN);
  assert.equal(h.taskRow('core', 1).status, 'READY');
  assert.equal(h.taskRow('core', 2).status, 'BLOCKED');
  assert.ok(
    h.taskRow('core', 1).priority > h.taskRow('cli', 1).priority,
    'core has a dependent epic, so its tasks go first',
  );
  assert.equal(h.events('PLANNED')[0].payload.rounds, 2);
});

test('an epic plan that writes outside the epic escalates; retry plans again', () => {
  const h = setup();
  h.finish(h.leaseOne('PLAN_EPIC'), {
    outcome: 'approved',
    planText: '# Core\n\n### Task 1: x\n\n- Create: `src/api/x.js`\n',
  });
  const core = h.epicRow('core');
  assert.equal(core.status, 'ESCALATED');
  assert.match(core.reason, /outside this epic's paths/);
  retryEntity(h.store, 5_000, core.id);
  assert.equal(h.epicRow('core').status, 'PLANNING');
  assert.equal(h.leaseOne('PLAN_EPIC').input.slug, 'core');
});

test('a rejected epic plan waits for a human', () => {
  const h = setup();
  h.finish(h.leaseOne('PLAN_EPIC'), {
    outcome: 'rejected',
    rounds: 3,
    findings: 'Tasks overlap.\nmore',
  });
  assert.equal(h.epicRow('core').status, 'ESCALATED');
  assert.equal(
    h.epicRow('core').reason,
    'its task plan was not approved after 3 round(s): Tasks overlap.',
  );
});

test('integrating an epic starts the epics that waited for it, forked from the run branch', () => {
  const h = setup();
  h.finish(h.leaseOne('PLAN_EPIC'), { outcome: 'approved', planText: CORE_PLAN });
  landTask(h, 'core', 1, SHA('1'));
  landTask(h, 'core', 2, SHA('2'));
  assert.equal(h.epicRow('core').status, 'FINAL_REVIEW');
  assert.deepEqual(finishEpic(h, 'core', SHA('r')), { runDone: false });
  const core = h.epicRow('core');
  assert.equal(core.run_sha, SHA('r'));
  assert.equal(core.integrated_at, 3_000);
  const api = h.epicRow('api');
  assert.equal(api.status, 'PLANNING');
  assert.equal(api.fork_sha, SHA('r'));
  assert.equal(h.leaseOne('PLAN_EPIC').input.startSha, SHA('r'));
});

test('the run is done when every epic is integrated', () => {
  const h = setup({
    epicPlans: {
      core: { title: 'c', tasks: [task(1, ['src/core/a.js'])] },
      api: { title: 'a', tasks: [task(1, ['src/api/a.js'])] },
      cli: { title: 'c', tasks: [task(1, ['src/cli/a.js'])] },
    },
  });
  assert.equal(h.epicRow('api').status, 'BLOCKED');
  assert.equal(h.taskRow('api', 1).status, 'BLOCKED', 'a waiting epic has no jobs');
  landTask(h, 'cli', 1, SHA('3'));
  finishEpic(h, 'cli', SHA('4'));
  landTask(h, 'core', 1, SHA('5'));
  finishEpic(h, 'core', SHA('6'));
  assert.equal(h.epicRow('api').status, 'EXECUTING');
  landTask(h, 'api', 1, SHA('7'));
  assert.deepEqual(finishEpic(h, 'api', SHA('8')), { runDone: true });
  assert.equal(h.store.get('SELECT status FROM runs').status, 'DONE');
});

test('an escalated task goes to the lead, whose revised brief restarts it', () => {
  const h = setup();
  const id = h.taskRow('cli', 1).id;
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: '**Status:** BLOCKED\nno idea' });
  let t = h.taskRow('cli', 1);
  assert.equal(t.status, 'ESCALATED');
  assert.equal(t.adjudications, 1);
  assert.match(t.reason, /the lead is ruling/);
  const adj = h.leaseOne('ADJUDICATE');
  assert.equal(adj.agent, 'oracle');
  assert.equal(adj.taskId, id);
  assert.equal(adj.input.n, 1);
  assert.match(adj.input.reason, /the implementer is blocked/);
  assert.equal(adj.input.epic.slug, 'cli');
  assert.deepEqual(adj.input.contracts, ['src/contract.js']);
  assert.deepEqual(adj.input.siblings, [
    { n: 2, title: 'T2', status: 'BLOCKED', files: ['src/cli/b.js'] },
  ]);
  assert.equal(
    h.store.get('SELECT status FROM runs').status,
    'EXECUTING',
    'not stalled while the lead rules',
  );
  h.finish(adj, {
    outcome: 'decided',
    decision: {
      decision: 'revise_task',
      brief: 'Clearer brief.',
      ruling: 'the brief lacked the format',
    },
  });
  t = h.taskRow('cli', 1);
  assert.equal(t.status, 'READY');
  assert.equal(t.brief, 'Clearer brief.');
  assert.equal(t.adjudications, 1, 'a ruling does not reset the count');
  const [ruling] = h.events('RULING');
  assert.equal(ruling.entity_id, id);
  assert.deepEqual(
    { ...ruling.payload, escalation: undefined },
    {
      by: 'lead',
      task: 1,
      epic: 'cli',
      decision: 'revise_task',
      ruling: 'the brief lacked the format',
      escalation: undefined,
    },
  );
  assert.equal(h.leaseOne('IMPLEMENT').input.brief, 'Clearer brief.');
});

test('after maxAdjudications rulings a task waits for a human and the run pauses', () => {
  const h = setup({ options: { adjudicate: true, maxAdjudications: 1 } });
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck' });
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'revise_task', brief: 'b', ruling: 'r' },
  });
  h.finish(h.leaseOne('PLAN_EPIC'), { outcome: 'rejected', findings: 'x' });
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck again' });
  const t = h.taskRow('cli', 1);
  assert.equal(t.status, 'ESCALATED');
  assert.doesNotMatch(t.reason, /the lead is ruling/);
  const run = h.store.get('SELECT * FROM runs');
  assert.equal(run.status, 'PAUSED');
  assert.match(run.reason, /waiting on a human/);
  retryEntity(h.store, 9_000, t.id);
  assert.equal(h.taskRow('cli', 1).adjudications, 0, 'a human retry gives the lead a fresh count');
});

test('a run without adjudication escalates straight to a human', () => {
  const h = setup({ options: {} });
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck' });
  assert.equal(h.taskRow('cli', 1).adjudications, 0);
  assert.equal(h.store.get("SELECT COUNT(*) AS c FROM jobs WHERE kind = 'ADJUDICATE'").c, 0);
});

test('split_task replaces a task with a chain its dependents wait for', () => {
  const h = setup();
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'too big' });
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: {
      decision: 'split_task',
      ruling: 'two concerns',
      tasks: [
        { title: 'Half A', brief: 'A', files: ['src/cli/a.js'] },
        { title: 'Half B', brief: 'B', files: ['src/cli/a2.js'] },
      ],
    },
  });
  assert.equal(h.taskRow('cli', 1).status, 'CANCELLED');
  assert.match(h.taskRow('cli', 1).reason, /split by the lead into tasks 3–4/);
  assert.equal(h.taskRow('cli', 3).status, 'READY');
  assert.equal(h.taskRow('cli', 4).status, 'BLOCKED');
  const dep = h.store.get(
    'SELECT depends_on_task_id AS d FROM task_deps WHERE task_id = ?',
    h.taskRow('cli', 2).id,
  ).d;
  assert.equal(dep, h.taskRow('cli', 4).id, 'task 2 now waits for the last half');
  landTask(h, 'cli', 3, SHA('a'));
  landTask(h, 'cli', 4, SHA('b'));
  landTask(h, 'cli', 2, SHA('d'));
  assert.equal(h.epicRow('cli').status, 'FINAL_REVIEW', 'a cancelled task does not hold the epic');
});

test('accept queues a task with commits; anything it cannot accept goes to a human', () => {
  const h = setup();
  const t1 = h.taskRow('cli', 1).id;
  h.finish(h.leaseOne('IMPLEMENT'), {
    outcome: 'done',
    headSha: SHA('h'),
    sessionID: 's',
    report: 'r',
  });
  // Five failed reviews exhaust the fix rounds.
  for (let round = 0; round <= 5; round += 1) {
    const review = h.leaseOne(
      null,
      (j) => j.taskId === t1 && ['REVIEW', 'RE_REVIEW'].includes(j.kind),
    );
    h.finish(review, { outcome: 'changes', findings: 'Important: naming' });
    if (round < 5) {
      h.finish(h.leaseOne('FIX'), {
        outcome: 'done',
        headSha: SHA('h'),
        sessionID: 's',
        report: 'r',
      });
    }
  }
  assert.equal(h.taskRow('cli', 1).status, 'ESCALATED');
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: {
      decision: 'accept',
      ruling: 'Keep the names — they match the CLI flags — a rename later',
    },
  });
  assert.equal(h.taskRow('cli', 1).status, 'QUEUED');

  const h2 = setup();
  h2.finish(h2.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck' });
  h2.finish(h2.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'accept', ruling: 'a — b — c' },
  });
  assert.match(h2.taskRow('cli', 1).reason, /no commits to merge/);
});

test('a ruling that writes outside the epic, or is malformed, goes to a human', () => {
  const h = setup();
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck' });
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'revise_task', brief: 'b', files: ['src/contract.js'], ruling: 'r' },
  });
  const t = h.taskRow('cli', 1);
  assert.equal(t.status, 'ESCALATED');
  assert.match(t.reason, /would write src\/contract\.js, outside epic cli/);
  assert.equal(h.events('RULING').length, 0);

  const h2 = setup();
  h2.finish(h2.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck' });
  h2.finish(h2.leaseOne('ADJUDICATE'), { outcome: 'decided', decision: { decision: 'shrug' } });
  assert.match(h2.taskRow('cli', 1).reason, /the lead's ruling was invalid/);
});

test('an adjudication that keeps failing on its node goes to a human, not another adjudication', () => {
  const h = setup();
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck' });
  for (let i = 0; i < 4; i += 1) {
    const job = h.leaseOne('ADJUDICATE');
    h.s.failJob('local', job.id, job.epoch, 'no decision block');
  }
  const t = h.taskRow('cli', 1);
  assert.equal(t.status, 'ESCALATED');
  assert.match(t.reason, /^infrastructure/);
  assert.equal(h.store.get("SELECT COUNT(*) AS c FROM jobs WHERE kind = 'ADJUDICATE'").c, 1);
});

test('a contract change goes to the architect, then the merge queue, then restarts the task', () => {
  const h = setup();
  const t1 = h.taskRow('cli', 1).id;
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'the contract lacks a field' });
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'contract_change', request: 'Add a `due` field.', ruling: 'genuine gap' },
  });
  assert.match(h.taskRow('cli', 1).reason, /waiting for the architect: Add a `due` field\./);
  const arch = h.leaseOne('ARCHITECT_DECISION');
  assert.equal(arch.agent, 'oracle');
  assert.equal(arch.input.request, 'Add a `due` field.');
  assert.deepEqual(arch.input.contracts, ['src/contract.js']);
  h.finish(arch, {
    outcome: 'decided',
    decision: {
      decision: 'approve',
      files: [{ path: 'src/contract.js', content: 'y\n' }],
      ruling: 'additive, safe',
    },
  });
  assert.equal(nextContractChange(h.store).id, 'r1');
  assert.equal(
    h.store.get('SELECT status FROM runs').status,
    'EXECUTING',
    'a pending change is work',
  );
  const cli = h.epicRow('cli');
  applyContractResult(h.store, 4_000, 'r1', {
    ok: true,
    runSha: SHA('n'),
    epicTips: { [cli.id]: SHA('t') },
  });
  assert.equal(nextContractChange(h.store), undefined);
  assert.equal(h.epicRow('cli').tip_sha, SHA('t'));
  assert.equal(h.taskRow('cli', 1).status, 'READY');
  assert.equal(h.leaseOne('IMPLEMENT', (j) => j.taskId === t1).input.forkSha, SHA('t'));
  assert.deepEqual(
    h.events('RULING').map((e) => [e.payload.by, e.payload.decision]),
    [
      ['lead', 'contract_change'],
      ['architect', 'approve'],
    ],
  );
  assert.deepEqual(h.events('CONTRACT_CHANGED')[0].payload.files, ['src/contract.js']);
});

test('a rejected or failed contract change goes to a human', () => {
  const h = setup();
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'x' });
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'contract_change', request: 'r', ruling: 'r' },
  });
  h.finish(h.leaseOne('ARCHITECT_DECISION'), {
    outcome: 'decided',
    decision: { decision: 'reject', ruling: 'work within it' },
  });
  assert.match(
    h.taskRow('cli', 1).reason,
    /the architect rejected the contract change: work within it/,
  );

  const h2 = setup();
  h2.finish(h2.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'x' });
  h2.finish(h2.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'contract_change', request: 'r', ruling: 'r' },
  });
  h2.finish(h2.leaseOne('ARCHITECT_DECISION'), {
    outcome: 'decided',
    decision: { decision: 'approve', files: [{ path: 'src/other.js', content: '' }], ruling: 'r' },
  });
  assert.match(h2.taskRow('cli', 1).reason, /not contracts: src\/other\.js/);

  const h3 = setup();
  h3.finish(h3.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'x' });
  h3.finish(h3.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'contract_change', request: 'r', ruling: 'r' },
  });
  h3.finish(h3.leaseOne('ARCHITECT_DECISION'), {
    outcome: 'decided',
    decision: {
      decision: 'approve',
      files: [{ path: 'src/contract.js', content: 'z' }],
      ruling: 'r',
    },
  });
  applyContractResult(h3.store, 4_000, 'r1', { ok: false, output: 'breaks epic core\nmore' });
  assert.match(h3.taskRow('cli', 1).reason, /could not be applied: breaks epic core$/);
});

test('abort_epic stops the epic and the run waits for a human', () => {
  const h = setup();
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'x' });
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'abort_epic', reason: 'the approach cannot work' },
  });
  const cli = h.epicRow('cli');
  assert.equal(cli.status, 'ABORTED');
  assert.equal(h.taskRow('cli', 1).status, 'CANCELLED');
  assert.equal(h.taskRow('cli', 2).status, 'CANCELLED');
  h.finish(h.leaseOne('PLAN_EPIC'), { outcome: 'rejected', findings: 'x' });
  const run = h.store.get('SELECT * FROM runs');
  assert.equal(run.status, 'PAUSED');
  assert.match(run.reason, /epic cli .*the lead aborted it: the approach cannot work/);
  assert.throws(() => retryEntity(h.store, 1, cli.id), /only an escalated epic/);
});

test('a budget warns at 80%, pauses the run at 100%, and resumes when raised', () => {
  const h = setup({ budget: { usd: 0.05 } });
  const cost = (usd) => ({ costUsd: usd, inputTokens: 1, outputTokens: 1, model: 'm' });
  h.finish(h.leaseOne('PLAN_EPIC'), {
    outcome: 'approved',
    planText: CORE_PLAN,
    usage: cost(0.041),
  });
  assert.equal(h.events('BUDGET_WARNING').length, 1);
  assert.equal(h.store.get('SELECT status FROM runs').status, 'EXECUTING');
  const running = h.leaseOne('IMPLEMENT');
  h.finish(h.leaseOne('IMPLEMENT'), {
    outcome: 'done',
    headSha: SHA('h'),
    sessionID: 's',
    report: 'r',
    usage: cost(0.01),
  });
  let run = h.store.get('SELECT * FROM runs');
  assert.equal(run.status, 'PAUSED');
  assert.match(run.reason, /^budget: spent \$0\.05 of \$0\.05/);
  assert.deepEqual(h.s.lease('local', 10), [], 'nothing new while over budget');
  h.finish(running, { outcome: 'done', headSha: SHA('h'), sessionID: 's2', report: 'r' });
  assert.throws(() => h.s.resumeRun('r1'), /over budget/);
  assert.equal(h.s.resumeRun('r1', { addUsd: 1 }), true);
  run = h.store.get('SELECT * FROM runs');
  assert.equal(run.status, 'EXECUTING');
  assert.deepEqual(JSON.parse(run.budget_json), { usd: 1.05, tokens: null });
  assert.equal(run.budget_warned, 0);
  assert.equal(h.events('BUDGET_WARNING').length, 1);
});

test('a token budget works the same way', () => {
  const h = setup({ budget: { tokens: 100 } });
  h.finish(h.leaseOne('PLAN_EPIC'), {
    outcome: 'approved',
    planText: CORE_PLAN,
    usage: { costUsd: 0, inputTokens: 60, outputTokens: 40, model: 'm' },
  });
  assert.match(h.store.get('SELECT reason FROM runs').reason, /^budget: spent 100 of 100 tokens/);
});

test("status shows epics with progress and the run's rulings", () => {
  const h = setup();
  h.finish(h.leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'x' });
  h.finish(h.leaseOne('ADJUDICATE'), {
    outcome: 'decided',
    decision: { decision: 'revise_task', brief: 'b', ruling: 'clearer' },
  });
  const [run] = h.s.status();
  assert.deepEqual(
    run.epics.map((e) => [e.slug, e.status, e.merged, e.total]),
    [
      ['core', 'PLANNING', 0, 0],
      ['api', 'BLOCKED', 0, 0],
      ['cli', 'EXECUTING', 0, 2],
    ],
  );
  assert.equal(run.rulings.length, 1);
  assert.equal(run.rulings[0].payload.ruling, 'clearer');
  assert.deepEqual(run.budget, { usd: null, tokens: null });
  assert.equal(run.tasks[0].epic, 'cli');
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/hierarchy.test.mjs`
Expected: FAIL. `createRun` rejects a `runPlan`, and the new job kinds have no transitions.

- [ ] **Step 3: Implement**

Replace the whole of `swarm/records.js` with:

```js
// @ts-check
/**
 * Row helpers shared by the scheduler and the transitions. Every function
 * here runs inside a caller's `store.tx` and never opens one itself.
 */
import { newId } from './ids.js';

/** @typedef {import('./store.js').Store} Store */

export const AGENT_FOR = {
  IMPLEMENT: 'implementer',
  FIX: 'implementer',
  FIX_DEEP: 'implementer-deep',
  REVIEW: 'task-reviewer',
  RE_REVIEW: 're-reviewer',
  FINAL_REVIEW: 'code-reviewer',
  FINAL_RE_REVIEW: 're-reviewer',
  FINAL_FIX: 'implementer-deep',
  // The lead and the architect are judgment roles with no edit tool: they
  // answer in a block the node parses. Both use the roster's oracle until a
  // separate lead slot is worth its configuration (see docs/swarm.md).
  PLAN_EPIC: 'oracle',
  PLAN_REVIEW: 'plan-reviewer',
  ADJUDICATE: 'oracle',
  ARCHITECT_DECISION: 'oracle',
};
export const WRITE_KINDS = new Set(['IMPLEMENT', 'FIX', 'FINAL_FIX']);
export const REVIEW_BOOST = 1000;
/** Planning and rulings unblock whole epics, so they go before reviews. */
export const JUDGMENT_PRIORITY = REVIEW_BOOST * 2;
/** Tasks of an epic that more epics wait on lease first. */
export const EPIC_WEIGHT = 100;
/** Task states that hold their write globs locked. */
export const UNMERGED_WORK = ['IMPLEMENTING', 'IN_REVIEW', 'FIXING', 'QUEUED'];

/**
 * @param {Store} store @param {number} at @param {string} runId @param {string} entity
 * @param {string} entityId @param {string} type @param {unknown} [payload]
 */
export const emit = (store, at, runId, entity, entityId, type, payload) =>
  store.run(
    'INSERT INTO events (run_id, entity, entity_id, type, payload, at) VALUES (?, ?, ?, ?, ?, ?)',
    runId,
    entity,
    entityId,
    type,
    payload === undefined ? null : JSON.stringify(payload),
    at,
  );

/**
 * @param {Store} store @param {number} at
 * @param {{ runId: string, epicId?: string | null, taskId?: string | null, kind: string, agent: string, priority?: number, input?: object }} job
 */
export const insertJob = (
  store,
  at,
  { runId, epicId = null, taskId = null, kind, agent, priority = 0, input = {} },
) => {
  const id = newId('job');
  store.run(
    `INSERT INTO jobs (id, run_id, epic_id, task_id, kind, agent, status, priority, input_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'READY', ?, ?, ?, ?)`,
    id,
    runId,
    epicId,
    taskId,
    kind,
    agent,
    priority,
    JSON.stringify(input),
    at,
    at,
  );
  emit(store, at, runId, 'JOB', id, 'CREATED', { kind, taskId });
  return id;
};

/** @param {'tasks' | 'epics' | 'runs'} table */
const updater =
  (table) =>
  (
    /** @type {Store} */ store,
    /** @type {number} */ at,
    /** @type {string} */ id,
    /** @type {Record<string, unknown>} */ fields,
  ) => {
    const keys = Object.keys(fields);
    store.run(
      `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
      ...keys.map((k) => fields[k] ?? null),
      at,
      id,
    );
  };
export const setTask = updater('tasks');
export const setEpic = updater('epics');
export const setRun = updater('runs');

export const getTask = (/** @type {Store} */ store, /** @type {string} */ id) =>
  store.get('SELECT * FROM tasks WHERE id = ?', id);
export const getEpic = (/** @type {Store} */ store, /** @type {string} */ id) =>
  store.get('SELECT * FROM epics WHERE id = ?', id);
export const getRun = (/** @type {Store} */ store, /** @type {string} */ id) =>
  store.get('SELECT * FROM runs WHERE id = ?', id);

/** A job row with its JSON columns parsed. */
export const readJob = (/** @type {any} */ row) =>
  row && {
    ...row,
    input: JSON.parse(row.input_json),
    output: row.output_json ? JSON.parse(row.output_json) : null,
  };

/** The run's contract paths: no task may write them. @param {Store} store @param {string} runId */
export const runContracts = (store, runId) =>
  store.all('SELECT glob FROM contracts WHERE run_id = ? ORDER BY glob', runId).map((r) => r.glob);

/** The run's policy, fixed when it started. @param {Store} store @param {string} runId */
export const runOptions = (store, runId) => ({
  adjudicate: false,
  maxAdjudications: 2,
  ...JSON.parse(getRun(store, runId)?.options_json ?? '{}'),
});

/** The input of a task's IMPLEMENT job: everything a node needs, no DB access. @param {Store} store @param {any} task */
export const implementInput = (store, task) => ({
  n: task.n,
  title: task.title,
  brief: task.brief,
  writeGlobs: JSON.parse(task.write_globs),
  protectedGlobs: runContracts(store, task.run_id),
  verify: task.verify_cmd,
  epicVerify: getEpic(store, task.epic_id)?.verify_cmd ?? null,
});

/**
 * Insert an epic's tasks, all BLOCKED; `releaseReadyTasks` starts them.
 * @param {Store} store @param {number} at
 * @param {{ runId: string, epicId: string, tasks: import('./plan.js').PlanTask[], basePriority: number, lengths: Map<number, number> }} o
 */
export const insertTasks = (store, at, { runId, epicId, tasks, basePriority, lengths }) => {
  /** @type {Map<number, string>} */
  const ids = new Map();
  for (const t of tasks) {
    const id = newId('task');
    ids.set(t.n, id);
    store.run(
      `INSERT INTO tasks (id, run_id, epic_id, n, title, brief, write_globs, read_globs, verify_cmd, priority, status, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BLOCKED', ?)`,
      id,
      runId,
      epicId,
      t.n,
      t.title,
      t.brief,
      JSON.stringify(t.writeGlobs),
      JSON.stringify(t.readGlobs),
      t.verify,
      basePriority + (lengths.get(t.n) ?? 1),
      at,
    );
  }
  for (const t of tasks) {
    for (const d of t.deps)
      store.run('INSERT INTO task_deps VALUES (?, ?)', ids.get(t.n), ids.get(d));
  }
  return ids;
};

/**
 * Make every BLOCKED task of an executing epic whose dependencies have all
 * merged READY, with its IMPLEMENT job.
 * @param {Store} store @param {number} at @param {string} epicId
 */
export const releaseReadyTasks = (store, at, epicId) => {
  if (getEpic(store, epicId)?.status !== 'EXECUTING') return;
  const ready = store.all(
    `SELECT t.* FROM tasks t WHERE t.epic_id = ? AND t.status = 'BLOCKED'
       AND NOT EXISTS (SELECT 1 FROM task_deps d JOIN tasks u ON u.id = d.depends_on_task_id
                       WHERE d.task_id = t.id AND u.status != 'MERGED')
     ORDER BY t.n`,
    epicId,
  );
  for (const task of ready) {
    setTask(store, at, task.id, { status: 'READY' });
    insertJob(store, at, {
      runId: task.run_id,
      epicId,
      taskId: task.id,
      kind: 'IMPLEMENT',
      agent: AGENT_FOR.IMPLEMENT,
      priority: task.priority,
      input: implementInput(store, task),
    });
  }
};

/**
 * Fork an epic from `forkSha` (the run branch once its dependencies are in)
 * and start it: its tasks if it has them, otherwise a PLAN_EPIC job.
 * @param {Store} store @param {number} at @param {string} epicId @param {string} forkSha
 */
export const startEpic = (store, at, epicId, forkSha) => {
  const epic = getEpic(store, epicId);
  const tasks = store.get('SELECT COUNT(*) AS c FROM tasks WHERE epic_id = ?', epicId).c;
  setEpic(store, at, epicId, {
    fork_sha: forkSha,
    tip_sha: forkSha,
    status: tasks ? 'EXECUTING' : 'PLANNING',
  });
  emit(store, at, epic.run_id, 'EPIC', epicId, 'STARTED', { forkSha, planned: tasks > 0 });
  if (tasks) {
    releaseReadyTasks(store, at, epicId);
    return;
  }
  insertJob(store, at, planEpicJob(store, { ...epic, fork_sha: forkSha, tip_sha: forkSha }));
};

/** A PLAN_EPIC job for `epic`. @param {Store} store @param {any} epic */
export const planEpicJob = (store, epic) => {
  const run = getRun(store, epic.run_id);
  return {
    runId: epic.run_id,
    epicId: epic.id,
    kind: 'PLAN_EPIC',
    agent: AGENT_FOR.PLAN_EPIC,
    priority: JUDGMENT_PRIORITY + epic.priority,
    input: {
      slug: epic.slug,
      title: epic.title,
      goal: epic.goal ?? '',
      writeGlobs: JSON.parse(epic.write_globs),
      contracts: runContracts(store, epic.run_id),
      verify: epic.verify_cmd,
      runPlan: run.plan_path,
      startSha: epic.tip_sha,
      reviewAgent: AGENT_FOR.PLAN_REVIEW,
      others: store
        .all(
          'SELECT slug, title, write_globs, status FROM epics WHERE run_id = ? AND id != ?',
          epic.run_id,
          epic.id,
        )
        .map((e) => ({
          slug: e.slug,
          title: e.title,
          writeGlobs: JSON.parse(e.write_globs),
          status: e.status,
        })),
    },
  };
};

/**
 * What the lead reads before ruling on an escalated task.
 * @param {Store} store @param {any} task @param {string} reason
 */
export const adjudicationPacket = (store, task, reason) => {
  const epic = getEpic(store, task.epic_id);
  return {
    taskId: task.id,
    n: task.n,
    title: task.title,
    brief: task.brief,
    writeGlobs: JSON.parse(task.write_globs),
    verify: task.verify_cmd,
    reason,
    fixRound: task.fix_round,
    findings: task.findings,
    report: task.report,
    headSha: task.head_sha,
    adjudications: task.adjudications,
    epic: {
      slug: epic.slug,
      title: epic.title,
      goal: epic.goal ?? '',
      writeGlobs: JSON.parse(epic.write_globs),
    },
    contracts: runContracts(store, task.run_id),
    siblings: store
      .all(
        'SELECT n, title, status, write_globs FROM tasks WHERE epic_id = ? AND id != ? ORDER BY n',
        task.epic_id,
        task.id,
      )
      .map((t) => ({ n: t.n, title: t.title, status: t.status, files: JSON.parse(t.write_globs) })),
    rulings: store
      .all(
        "SELECT payload FROM events WHERE type = 'RULING' AND entity = 'TASK' AND entity_id = ? ORDER BY seq",
        task.id,
      )
      .map((e) => JSON.parse(e.payload)),
    startSha: epic.tip_sha,
  };
};

/**
 * Stop work on a task. Unless `adjudicate` is false (infrastructure
 * failures, a lead's own decision), the run's lead rules on it first, up to
 * the run's `maxAdjudications`; after that a human does.
 * @param {Store} store @param {number} at @param {string} taskId @param {string} reason
 * @param {{ adjudicate?: boolean }} [o]
 */
export const escalateTask = (store, at, taskId, reason, { adjudicate = true } = {}) => {
  const task = getTask(store, taskId);
  setTask(store, at, taskId, { status: 'ESCALATED', reason });
  store.run(
    `UPDATE jobs SET status = 'CANCELLED', updated_at = ?
     WHERE task_id = ? AND status IN ('BLOCKED', 'READY', 'LEASED')`,
    at,
    taskId,
  );
  const options = runOptions(store, task.run_id);
  if (adjudicate && options.adjudicate && task.adjudications < options.maxAdjudications) {
    setTask(store, at, taskId, {
      adjudications: task.adjudications + 1,
      reason: `${reason} (the lead is ruling)`,
    });
    insertJob(store, at, {
      runId: task.run_id,
      epicId: task.epic_id,
      taskId,
      kind: 'ADJUDICATE',
      agent: AGENT_FOR.ADJUDICATE,
      priority: JUDGMENT_PRIORITY,
      input: adjudicationPacket(store, { ...task, reason }, reason),
    });
    emit(store, at, task.run_id, 'TASK', taskId, 'ADJUDICATING', { reason });
    return;
  }
  emit(store, at, task.run_id, 'TASK', taskId, 'ESCALATED', { reason });
  checkRunStall(store, at, task.run_id);
};

/** @param {Store} store @param {number} at @param {string} epicId @param {string} reason */
export const escalateEpic = (store, at, epicId, reason) => {
  const epic = getEpic(store, epicId);
  setEpic(store, at, epicId, { status: 'ESCALATED', reason });
  store.run(
    `UPDATE jobs SET status = 'CANCELLED', updated_at = ?
     WHERE epic_id = ? AND task_id IS NULL AND status IN ('BLOCKED', 'READY', 'LEASED')`,
    at,
    epicId,
  );
  emit(store, at, epic.run_id, 'EPIC', epicId, 'ESCALATED', { reason });
  checkRunStall(store, at, epic.run_id);
};

/**
 * Pause an executing run that has nothing left to do except escalations,
 * naming each one, so `/swarm status` says what a human must decide.
 * @param {Store} store @param {number} at @param {string} runId
 */
export const checkRunStall = (store, at, runId) => {
  const run = getRun(store, runId);
  if (!run || run.status !== 'EXECUTING') return;
  const active = store.get(
    `SELECT (SELECT COUNT(*) FROM jobs WHERE run_id = ? AND status IN ('READY', 'LEASED'))
          + (SELECT COUNT(*) FROM tasks WHERE run_id = ? AND status = 'QUEUED')
          + (SELECT COUNT(*) FROM epics WHERE run_id = ? AND status = 'INTEGRATING')
          + (SELECT COUNT(*) FROM runs WHERE id = ? AND pending_contract IS NOT NULL) AS c`,
    runId,
    runId,
    runId,
    runId,
  ).c;
  if (active > 0) return;
  const stuck = store.all(
    `SELECT 'task ' || n AS what, id, reason FROM tasks WHERE run_id = ? AND status = 'ESCALATED'
     UNION ALL
     SELECT 'epic ' || slug AS what, id, reason FROM epics WHERE run_id = ? AND status IN ('ESCALATED', 'ABORTED')`,
    runId,
    runId,
  );
  if (!stuck.length) return;
  const reason = `waiting on a human: ${stuck.map((s) => `${s.what} (${s.id}): ${s.reason}`).join('; ')}`;
  setRun(store, at, runId, { status: 'PAUSED', reason });
  emit(store, at, runId, 'RUN', runId, 'PAUSED', { reason });
};

/**
 * Warn at 80% of the run's budget and pause it at 100%. Running jobs
 * finish; nothing new is leased until a human raises the budget.
 * @param {Store} store @param {number} at @param {string} runId
 */
export const checkBudget = (store, at, runId) => {
  const run = getRun(store, runId);
  if (!run) return;
  const used = budgetUse(run);
  if (used === null) return;
  if (used.fraction >= 0.8 && !run.budget_warned) {
    setRun(store, at, runId, { budget_warned: 1 });
    emit(store, at, runId, 'RUN', runId, 'BUDGET_WARNING', { spent: used.label });
  }
  if (used.fraction >= 1 && run.status === 'EXECUTING') {
    const reason = `budget: spent ${used.label}; raise it with superswarm resume --budget-usd +N or --budget-tokens +N`;
    setRun(store, at, runId, { status: 'PAUSED', reason });
    emit(store, at, runId, 'RUN', runId, 'BUDGET_EXHAUSTED', { spent: used.label });
    emit(store, at, runId, 'RUN', runId, 'PAUSED', { reason });
  }
};

/** Dollars, with more places for amounts under a cent. @param {number} usd */
export const formatUsd = (usd) => `$${usd > 0 && usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}`;

/**
 * How much of its budget a run has used: the larger of the USD and token
 * fractions, or null when it has no cap.
 * @param {any} run
 * @returns {{ fraction: number, label: string } | null}
 */
export const budgetUse = (run) => {
  const budget = JSON.parse(run.budget_json ?? '{}');
  /** @type {{ fraction: number, label: string }[]} */
  const parts = [];
  if (typeof budget.usd === 'number') {
    parts.push({
      fraction: budget.usd > 0 ? run.spent_micros / (budget.usd * 1e6) : 1,
      label: `${formatUsd(run.spent_micros / 1e6)} of ${formatUsd(budget.usd)}`,
    });
  }
  if (typeof budget.tokens === 'number') {
    parts.push({
      fraction: budget.tokens > 0 ? run.spent_tokens / budget.tokens : 1,
      label: `${run.spent_tokens} of ${budget.tokens} tokens`,
    });
  }
  if (!parts.length) return null;
  return parts.reduce((a, b) => (b.fraction > a.fraction ? b : a));
};
```

Replace the whole of `swarm/transitions.js` with:

```js
// @ts-check
/**
 * The task and epic state machine: what a finished job, a merge or an
 * integration means. Superagent's policy lives here: review after every
 * task, fix rounds 1–3 resume the implementer, 4–5 go to implementer-deep,
 * then the lead rules (ADJUDICATE) and, failing that, a human; one final
 * review with one final fix round per epic. Epics start when the epics
 * they depend on are integrated, and plan themselves (PLAN_EPIC) if the run
 * plan did not name a task plan.
 */
import { globMatches } from '../core/ownership.js';
import { parsePlan, criticalPathLengths } from './plan.js';
import { checkEpicPlan } from './run-plan.js';
import { leadDecisionProblems, architectDecisionProblems } from './decisions.js';
import {
  AGENT_FOR,
  REVIEW_BOOST,
  JUDGMENT_PRIORITY,
  EPIC_WEIGHT,
  emit,
  insertJob,
  setTask,
  setEpic,
  setRun,
  getTask,
  getEpic,
  getRun,
  escalateTask,
  escalateEpic,
  checkRunStall,
  implementInput,
  insertTasks,
  releaseReadyTasks,
  startEpic,
  planEpicJob,
  runContracts,
} from './records.js';

/** @typedef {import('./store.js').Store} Store */

export const MAX_FIX_ROUNDS = 5;
export const RESUME_ROUNDS = 3;

const firstLine = (/** @type {unknown} */ text) =>
  String(text ?? '')
    .trim()
    .split('\n')[0]
    .slice(0, 200);

/** @param {Store} store @param {number} at @param {any} task @param {any} job */
const queueReview = (store, at, task, job) => {
  const kind = task.fix_round > 0 ? 'RE_REVIEW' : 'REVIEW';
  insertJob(store, at, {
    runId: task.run_id,
    epicId: task.epic_id,
    taskId: task.id,
    kind,
    agent: AGENT_FOR[kind],
    priority: task.priority + REVIEW_BOOST,
    input: {
      n: task.n,
      title: task.title,
      brief: task.brief,
      base: task.fork_sha,
      head: task.head_sha,
      report: task.report,
      findings: kind === 'RE_REVIEW' ? task.findings : null,
      fixBase: kind === 'RE_REVIEW' ? job.input.startSha : null,
    },
  });
};

/** @param {Store} store @param {number} at @param {any} task @param {string} findings */
const needsFix = (store, at, task, findings) => {
  const round = task.fix_round + 1;
  if (round > MAX_FIX_ROUNDS) {
    setTask(store, at, task.id, { findings });
    escalateTask(store, at, task.id, `still failing after ${MAX_FIX_ROUNDS} fix rounds`);
    return;
  }
  const resume = round <= RESUME_ROUNDS && Boolean(task.agent_session);
  setTask(store, at, task.id, { status: 'FIXING', fix_round: round, findings });
  insertJob(store, at, {
    runId: task.run_id,
    epicId: task.epic_id,
    taskId: task.id,
    kind: 'FIX',
    agent: round <= RESUME_ROUNDS ? AGENT_FOR.FIX : AGENT_FOR.FIX_DEEP,
    priority: task.priority + REVIEW_BOOST,
    input: {
      ...implementInput(store, task),
      startSha: task.head_sha ?? task.fork_sha,
      forkSha: task.fork_sha,
      round,
      findings,
      resumeSession: resume ? task.agent_session : null,
      preferNode: resume ? task.agent_node : null,
    },
  });
  emit(store, at, task.run_id, 'TASK', task.id, 'FIX_ROUND', { round });
};

/** IMPLEMENT and FIX results. @param {Store} store @param {number} at @param {any} job @param {any} r */
const onWrite = (store, at, job, r) => {
  const task = getTask(store, job.task_id);
  if (!task || ['CANCELLED', 'ESCALATED'].includes(task.status)) return;
  const fields = {
    agent_session: r.sessionID ?? task.agent_session,
    agent_node: job.lease_node ?? task.agent_node,
    report: r.report ?? task.report,
    head_sha: r.headSha ?? task.head_sha,
  };
  const updated = { ...task, ...fields };
  if (r.outcome === 'done') {
    setTask(store, at, task.id, { ...fields, status: 'IN_REVIEW' });
    queueReview(store, at, updated, job);
    return;
  }
  setTask(store, at, task.id, fields);
  if (r.outcome === 'blocked') {
    escalateTask(store, at, task.id, `the implementer is blocked: ${firstLine(r.report)}`);
    return;
  }
  const fallback =
    r.outcome === 'timeout'
      ? 'The job hit its time limit before it finished.'
      : `The job ended with outcome "${r.outcome}".`;
  needsFix(store, at, updated, r.findings || fallback);
};

/** REVIEW and RE_REVIEW results. @param {Store} store @param {number} at @param {any} job @param {any} r */
const onReview = (store, at, job, r) => {
  const task = getTask(store, job.task_id);
  if (!task || task.status !== 'IN_REVIEW') return;
  if (r.outcome === 'approve') {
    setTask(store, at, task.id, { status: 'QUEUED', queued_at: at, findings: null });
    emit(store, at, task.run_id, 'TASK', task.id, 'APPROVED');
    return;
  }
  needsFix(store, at, task, r.findings || 'The reviewer gave no verdict.');
};

/** FINAL_REVIEW results, for both the first review and the re-review. @param {Store} store @param {number} at @param {any} job @param {any} r */
const onFinalReview = (store, at, job, r) => {
  const epic = getEpic(store, job.epic_id);
  if (!epic || !['FINAL_REVIEW', 'FINAL_RE_REVIEW'].includes(epic.status)) return;
  if (epic.status === 'FINAL_RE_REVIEW' || r.outcome === 'approve') {
    if (r.outcome !== 'approve') {
      emit(store, at, epic.run_id, 'EPIC', epic.id, 'RULING', {
        ruling:
          'Residual final-review findings parked after the one final fix round — superagent policy ' +
          '— they need a human look before this branch merges',
        findings: r.findings,
      });
    }
    setEpic(store, at, epic.id, { status: 'INTEGRATING' });
    return;
  }
  const writeGlobs = [
    ...new Set(
      store
        .all("SELECT write_globs FROM tasks WHERE epic_id = ? AND status = 'MERGED'", epic.id)
        .flatMap((t) => JSON.parse(t.write_globs)),
    ),
  ];
  setEpic(store, at, epic.id, { status: 'FINAL_FIX', final_findings: r.findings });
  insertJob(store, at, {
    runId: epic.run_id,
    epicId: epic.id,
    kind: 'FINAL_FIX',
    agent: AGENT_FOR.FINAL_FIX,
    priority: REVIEW_BOOST * 2,
    input: {
      title: epic.title,
      findings: r.findings,
      startSha: epic.tip_sha,
      forkSha: epic.tip_sha,
      writeGlobs,
      protectedGlobs: runContracts(store, epic.run_id),
      verify: epic.verify_cmd ?? null,
    },
  });
};

/** @param {Store} store @param {number} at @param {any} job @param {any} r */
const onFinalFix = (store, at, job, r) => {
  const epic = getEpic(store, job.epic_id);
  if (!epic || epic.status !== 'FINAL_FIX') return;
  if (r.outcome !== 'done' || !r.headSha) {
    escalateEpic(
      store,
      at,
      epic.id,
      `the final fix did not pass (${r.outcome}): ${firstLine(r.findings ?? r.report)}`,
    );
    return;
  }
  setEpic(store, at, epic.id, { status: 'FINAL_RE_REVIEW', final_head: r.headSha });
  insertJob(store, at, {
    runId: epic.run_id,
    epicId: epic.id,
    kind: 'FINAL_REVIEW',
    agent: AGENT_FOR.FINAL_RE_REVIEW,
    priority: REVIEW_BOOST * 2,
    input: {
      title: epic.title,
      base: epic.tip_sha,
      head: r.headSha,
      findings: epic.final_findings,
      report: r.report,
      stage: 're-review',
    },
  });
};

/** PLAN_EPIC: the lead's task plan, already approved by plan-reviewer on the node. @param {Store} store @param {number} at @param {any} job @param {any} r */
const onPlanEpic = (store, at, job, r) => {
  const epic = getEpic(store, job.epic_id);
  if (!epic || epic.status !== 'PLANNING') return;
  if (r.outcome !== 'approved') {
    escalateEpic(
      store,
      at,
      epic.id,
      `its task plan was not approved after ${r.rounds ?? '?'} round(s): ${firstLine(r.findings)}`,
    );
    return;
  }
  let plan;
  try {
    plan = parsePlan(r.planText);
  } catch (error) {
    escalateEpic(
      store,
      at,
      epic.id,
      `the lead's task plan does not parse: ${/** @type {Error} */ (error).message}`,
    );
    return;
  }
  const problems = checkEpicPlan(plan, {
    writeGlobs: JSON.parse(epic.write_globs),
    contracts: runContracts(store, epic.run_id),
  });
  if (problems.length) {
    escalateEpic(store, at, epic.id, `the lead's task plan breaks the run plan: ${problems[0]}`);
    return;
  }
  insertTasks(store, at, {
    runId: epic.run_id,
    epicId: epic.id,
    tasks: plan.tasks,
    basePriority: (epic.priority - 1) * EPIC_WEIGHT,
    lengths: criticalPathLengths(plan.tasks),
  });
  setEpic(store, at, epic.id, { status: 'EXECUTING', plan_text: r.planText });
  emit(store, at, epic.run_id, 'EPIC', epic.id, 'PLANNED', {
    tasks: plan.tasks.length,
    rounds: r.rounds ?? 1,
  });
  releaseReadyTasks(store, at, epic.id);
};

/**
 * Start a task again from the epic's tip with fresh state, optionally with
 * changed fields (a revised brief).
 * @param {Store} store @param {number} at @param {any} task @param {Record<string, unknown>} [fields]
 */
const restartTask = (store, at, task, fields = {}) => {
  store.run(
    `UPDATE jobs SET status = 'CANCELLED', updated_at = ?
     WHERE task_id = ? AND status IN ('BLOCKED', 'READY', 'LEASED')`,
    at,
    task.id,
  );
  const next = {
    ...fields,
    status: 'READY',
    reason: null,
    fix_round: 0,
    fork_sha: null,
    head_sha: null,
    agent_session: null,
    agent_node: null,
    report: null,
    findings: null,
    queued_at: null,
  };
  setTask(store, at, task.id, next);
  insertJob(store, at, {
    runId: task.run_id,
    epicId: task.epic_id,
    taskId: task.id,
    kind: 'IMPLEMENT',
    agent: AGENT_FOR.IMPLEMENT,
    priority: task.priority,
    input: implementInput(store, { ...task, ...next }),
  });
};

/** Replace `task` with `parts`, run in order; its dependents wait for the last part. @param {Store} store @param {number} at @param {any} task @param {import('./decisions.js').SplitTask[]} parts */
const splitTask = (store, at, task, parts) => {
  const maxN = store.get('SELECT MAX(n) AS m FROM tasks WHERE epic_id = ?', task.epic_id).m;
  const ids = insertTasks(store, at, {
    runId: task.run_id,
    epicId: task.epic_id,
    tasks: parts.map((p, i) => ({
      n: maxN + 1 + i,
      title: p.title,
      brief: p.brief,
      writeGlobs: [...new Set(p.files)],
      readGlobs: [],
      verify: p.verify === undefined ? task.verify_cmd : p.verify,
      deps: i ? [maxN + i] : [],
    })),
    basePriority: task.priority - 1,
    lengths: new Map(),
  });
  const last = ids.get(maxN + parts.length);
  store.run(
    'UPDATE task_deps SET depends_on_task_id = ? WHERE depends_on_task_id = ?',
    last,
    task.id,
  );
  setTask(store, at, task.id, {
    status: 'CANCELLED',
    reason: `split by the lead into tasks ${maxN + 1}–${maxN + parts.length}`,
  });
  releaseReadyTasks(store, at, task.epic_id);
};

/** The lead gave up on an epic: stop all of it and wait for a human. @param {Store} store @param {number} at @param {string} epicId @param {string} reason */
const abortEpic = (store, at, epicId, reason) => {
  const epic = getEpic(store, epicId);
  setEpic(store, at, epicId, { status: 'ABORTED', reason });
  store.run(
    `UPDATE jobs SET status = 'CANCELLED', updated_at = ?
     WHERE epic_id = ? AND status IN ('BLOCKED', 'READY', 'LEASED')`,
    at,
    epicId,
  );
  store.run(
    `UPDATE tasks SET status = 'CANCELLED', updated_at = ?
     WHERE epic_id = ? AND status NOT IN ('MERGED', 'CANCELLED')`,
    at,
    epicId,
  );
  emit(store, at, epic.run_id, 'EPIC', epicId, 'ABORTED', { reason });
};

/** ADJUDICATE: the lead's ruling on an escalated task. @param {Store} store @param {number} at @param {any} job @param {any} r */
const onAdjudicate = (store, at, job, r) => {
  const task = getTask(store, job.task_id);
  if (!task || task.status !== 'ESCALATED') return;
  const was = job.input.reason;
  const human = (/** @type {string} */ why) =>
    escalateTask(store, at, task.id, why, { adjudicate: false });
  const d = r.decision;
  const problems = leadDecisionProblems(d);
  if (problems.length) {
    human(`${was}; the lead's ruling was invalid: ${problems[0]}`);
    return;
  }
  const epic = getEpic(store, task.epic_id);
  const epicGlobs = JSON.parse(epic.write_globs);
  const contracts = runContracts(store, task.run_id);
  const outside = (/** @type {string[]} */ files) =>
    files.filter(
      (f) =>
        contracts.some((c) => globMatches(f, c) || globMatches(c, f)) ||
        !epicGlobs.some((/** @type {string} */ g) => globMatches(g, f)),
    );
  const ruling = (/** @type {Record<string, unknown>} */ extra = {}) =>
    emit(store, at, task.run_id, 'TASK', task.id, 'RULING', {
      by: 'lead',
      task: task.n,
      epic: epic.slug,
      decision: d.decision,
      ruling: d.ruling ?? d.reason,
      escalation: was,
      ...extra,
    });

  switch (d.decision) {
    case 'revise_task': {
      const files = d.files ?? JSON.parse(task.write_globs);
      const bad = outside(files);
      if (bad.length) {
        human(
          `${was}; the lead's revised task would write ${bad.join(', ')}, outside epic ${epic.slug}`,
        );
        return;
      }
      ruling();
      restartTask(store, at, task, {
        brief: d.brief,
        write_globs: JSON.stringify([...new Set(files)]),
        verify_cmd: d.verify === undefined ? task.verify_cmd : d.verify,
      });
      return;
    }
    case 'split_task': {
      const bad = d.tasks.flatMap((/** @type {any} */ t) => outside(t.files));
      if (bad.length) {
        human(`${was}; the lead's split would write ${bad.join(', ')}, outside epic ${epic.slug}`);
        return;
      }
      ruling({ into: d.tasks.map((/** @type {any} */ t) => t.title) });
      splitTask(store, at, task, d.tasks);
      return;
    }
    case 'accept': {
      if (!task.head_sha) {
        human(`${was}; the lead accepted the task as it is, but it has no commits to merge`);
        return;
      }
      if (/^merge conflict/.test(was)) {
        human(`${was}; the lead accepted a merge conflict, which needs the plan fixed`);
        return;
      }
      ruling();
      setTask(store, at, task.id, { status: 'QUEUED', queued_at: at, reason: null });
      return;
    }
    case 'contract_change': {
      ruling({ request: d.request });
      setTask(store, at, task.id, {
        reason: `waiting for the architect: ${firstLine(d.request)}`,
      });
      insertJob(store, at, {
        runId: task.run_id,
        epicId: epic.id,
        taskId: task.id,
        kind: 'ARCHITECT_DECISION',
        agent: AGENT_FOR.ARCHITECT_DECISION,
        priority: JUDGMENT_PRIORITY,
        input: {
          request: d.request,
          leadRuling: d.ruling,
          contracts,
          epic: { slug: epic.slug, title: epic.title },
          task: { n: task.n, title: task.title },
          runPlan: getRun(store, task.run_id).plan_path,
          startSha: epic.tip_sha,
        },
      });
      return;
    }
    case 'abort_epic': {
      ruling();
      abortEpic(store, at, epic.id, `the lead aborted it: ${firstLine(d.reason)}`);
      return;
    }
  }
};

/** ARCHITECT_DECISION: approve a contract change (the merge queue applies it) or reject it. @param {Store} store @param {number} at @param {any} job @param {any} r */
const onArchitect = (store, at, job, r) => {
  const task = getTask(store, job.task_id);
  if (!task || task.status !== 'ESCALATED') return;
  const human = (/** @type {string} */ why) =>
    escalateTask(store, at, task.id, why, { adjudicate: false });
  const d = r.decision;
  const problems = architectDecisionProblems(d);
  if (problems.length) {
    human(`the architect's decision was invalid: ${problems[0]}`);
    return;
  }
  const run = getRun(store, task.run_id);
  emit(store, at, task.run_id, 'TASK', task.id, 'RULING', {
    by: 'architect',
    task: task.n,
    decision: d.decision,
    ruling: d.ruling,
    request: job.input.request,
  });
  if (d.decision === 'reject') {
    human(`the architect rejected the contract change: ${firstLine(d.ruling)}`);
    return;
  }
  const contracts = runContracts(store, task.run_id);
  const stray = d.files.filter((/** @type {any} */ f) => !contracts.includes(f.path));
  if (stray.length) {
    human(
      `the architect's change touches files that are not contracts: ${stray.map((/** @type {any} */ f) => f.path).join(', ')}`,
    );
    return;
  }
  if (run.pending_contract) {
    human('another contract change is still being applied; retry this task after it lands');
    return;
  }
  setRun(store, at, run.id, {
    pending_contract: JSON.stringify({
      jobId: job.id,
      taskId: task.id,
      files: d.files,
      ruling: d.ruling,
    }),
  });
  setTask(store, at, task.id, { reason: 'contract change approved; waiting for the merge queue' });
};

const HANDLERS =
  /** @type {Record<string, (store: Store, at: number, job: any, r: any) => void>} */ ({
    IMPLEMENT: onWrite,
    FIX: onWrite,
    REVIEW: onReview,
    RE_REVIEW: onReview,
    FINAL_REVIEW: onFinalReview,
    FINAL_FIX: onFinalFix,
    PLAN_EPIC: onPlanEpic,
    ADJUDICATE: onAdjudicate,
    ARCHITECT_DECISION: onArchitect,
  });

/** Apply a finished job's result. Runs inside the scheduler's transaction. */
export const applyJobResult = (
  /** @type {{ store: Store, at: number, job: any, result: any }} */ { store, at, job, result },
) => {
  const handler = HANDLERS[job.kind];
  if (!handler) throw new Error(`no transition for ${job.kind} jobs`);
  handler(store, at, job, result);
  checkRunStall(store, at, job.run_id);
};

/** @param {Store} store @param {number} at @param {string} epicId */
const maybeFinishEpic = (store, at, epicId) => {
  const epic = getEpic(store, epicId);
  if (epic.status !== 'EXECUTING') return;
  const counts = store.get(
    `SELECT SUM(status = 'MERGED') AS merged, COUNT(*) AS total FROM tasks
     WHERE epic_id = ? AND status != 'CANCELLED'`,
    epicId,
  );
  if (!counts.total || counts.merged !== counts.total) return;
  setEpic(store, at, epicId, { status: 'FINAL_REVIEW' });
  insertJob(store, at, {
    runId: epic.run_id,
    epicId,
    kind: 'FINAL_REVIEW',
    agent: AGENT_FOR.FINAL_REVIEW,
    priority: REVIEW_BOOST * 2,
    input: {
      title: epic.title,
      base: epic.fork_sha,
      head: epic.tip_sha,
      stage: 'review',
      tasks: store
        .all(
          "SELECT n, title FROM tasks WHERE epic_id = ? AND status = 'MERGED' ORDER BY n",
          epicId,
        )
        .map((t) => `${t.n}. ${t.title}`),
    },
  });
};

/** Record what the merge queue did with a task. @param {Store} store @param {number} at @param {string} taskId @param {any} result */
export const applyMergeResult = (store, at, taskId, result) =>
  store.tx(() => {
    const task = getTask(store, taskId);
    if (!task || task.status !== 'QUEUED') return;
    if (result.ok) {
      setTask(store, at, taskId, { status: 'MERGED' });
      setEpic(store, at, task.epic_id, { tip_sha: result.mergeSha });
      emit(store, at, task.run_id, 'TASK', taskId, 'MERGED', { mergeSha: result.mergeSha });
      releaseReadyTasks(store, at, task.epic_id);
      maybeFinishEpic(store, at, task.epic_id);
    } else if (result.conflict) {
      escalateTask(
        store,
        at,
        taskId,
        `merge conflict in ${result.files.join(', ')}: the plan's disjoint-files claim was wrong`,
      );
    } else if (result.verifyFailed) {
      needsFix(store, at, task, `The merged tree failed its check:\n${result.output}`);
    } else {
      escalateTask(store, at, taskId, `integration error: ${firstLine(result.error)}`);
    }
    checkRunStall(store, at, task.run_id);
  });

/** Record an epic's integration into the run branch. @param {Store} store @param {number} at @param {string} epicId @param {any} result */
export const applyIntegrateResult = (store, at, epicId, result) =>
  store.tx(() => {
    const epic = getEpic(store, epicId);
    if (!epic || epic.status !== 'INTEGRATING') return { runDone: false };
    if (!result.ok) {
      escalateEpic(store, at, epicId, `integration failed: ${firstLine(result.output)}`);
      return { runDone: false };
    }
    setEpic(store, at, epicId, {
      status: 'INTEGRATED',
      tip_sha: result.tipSha ?? epic.tip_sha,
      run_sha: result.runSha,
      integrated_at: at,
    });
    emit(store, at, epic.run_id, 'EPIC', epicId, 'INTEGRATED', { runSha: result.runSha });
    for (const { epic_id: id } of store.all(
      'SELECT epic_id FROM epic_deps WHERE depends_on_epic_id = ?',
      epicId,
    )) {
      const waiting = store.get(
        `SELECT COUNT(*) AS c FROM epic_deps d JOIN epics e ON e.id = d.depends_on_epic_id
         WHERE d.epic_id = ? AND e.status != 'INTEGRATED'`,
        id,
      ).c;
      if (!waiting && getEpic(store, id).status === 'BLOCKED')
        startEpic(store, at, id, result.runSha);
    }
    const open = store.get(
      "SELECT COUNT(*) AS c FROM epics WHERE run_id = ? AND status != 'INTEGRATED'",
      epic.run_id,
    ).c;
    if (open > 0) return { runDone: false };
    setRun(store, at, epic.run_id, { status: 'DONE', reason: null });
    emit(store, at, epic.run_id, 'RUN', epic.run_id, 'DONE', { runSha: result.runSha });
    return { runDone: true };
  });

/** @param {Store} store @param {number} at @param {string} runId */
const resumeIfPaused = (store, at, runId) => {
  if (getRun(store, runId)?.status === 'PAUSED') {
    setRun(store, at, runId, { status: 'EXECUTING', reason: null });
    emit(store, at, runId, 'RUN', runId, 'RESUMED');
  }
};

/** Retry an escalated task from scratch, or an escalated epic from its final review. @param {Store} store @param {number} at @param {string} id */
export const retryEntity = (store, at, id) =>
  store.tx(() => {
    const task = getTask(store, id);
    if (task) {
      if (task.status !== 'ESCALATED') {
        throw new Error(`task ${task.n} is ${task.status}; only an escalated task can be retried`);
      }
      restartTask(store, at, task, { adjudications: 0 });
      emit(store, at, task.run_id, 'TASK', id, 'RETRIED');
      resumeIfPaused(store, at, task.run_id);
      return { kind: /** @type {const} */ ('task'), n: task.n };
    }
    const epic = getEpic(store, id);
    if (epic) {
      if (epic.status !== 'ESCALATED') {
        throw new Error(
          `epic ${epic.slug} is ${epic.status}; only an escalated epic can be retried`,
        );
      }
      const planned = store.get('SELECT COUNT(*) AS c FROM tasks WHERE epic_id = ?', id).c > 0;
      if (!planned) {
        setEpic(store, at, id, { status: 'PLANNING', reason: null });
        insertJob(store, at, planEpicJob(store, getEpic(store, id)));
        emit(store, at, epic.run_id, 'EPIC', id, 'RETRIED');
        resumeIfPaused(store, at, epic.run_id);
        return { kind: /** @type {const} */ ('epic') };
      }
      setEpic(store, at, id, {
        status: 'FINAL_REVIEW',
        reason: null,
        final_head: null,
        final_findings: null,
      });
      insertJob(store, at, {
        runId: epic.run_id,
        epicId: id,
        kind: 'FINAL_REVIEW',
        agent: AGENT_FOR.FINAL_REVIEW,
        priority: REVIEW_BOOST * 2,
        input: { title: epic.title, base: epic.fork_sha, head: epic.tip_sha, stage: 'review' },
      });
      emit(store, at, epic.run_id, 'EPIC', id, 'RETRIED');
      resumeIfPaused(store, at, epic.run_id);
      return { kind: /** @type {const} */ ('epic') };
    }
    throw new Error(`no task or epic with id ${id}`);
  });

/** The oldest approved task waiting to merge. @param {Store} store */
export const nextMergeCandidate = (store) =>
  store.get(
    `SELECT t.* FROM tasks t JOIN runs r ON r.id = t.run_id
     WHERE t.status = 'QUEUED' AND r.status IN ('EXECUTING', 'PAUSED')
     ORDER BY t.queued_at, t.id LIMIT 1`,
  );

/** An epic ready to integrate into its run branch. @param {Store} store */
export const nextIntegration = (store) =>
  store.get(
    `SELECT e.* FROM epics e JOIN runs r ON r.id = e.run_id
     WHERE e.status = 'INTEGRATING' AND r.status IN ('EXECUTING', 'PAUSED')
     ORDER BY e.updated_at, e.id LIMIT 1`,
  );

/** A run with an approved contract change for the merge queue to apply. @param {Store} store */
export const nextContractChange = (store) =>
  store.get(
    `SELECT * FROM runs WHERE pending_contract IS NOT NULL AND status IN ('EXECUTING', 'PAUSED')
     ORDER BY updated_at, id LIMIT 1`,
  );

/**
 * Record what the merge queue did with an approved contract change: on
 * success the running epics' new tips, and the task that asked for it
 * starts again on top of the change.
 * @param {Store} store @param {number} at @param {string} runId
 * @param {{ ok: true, runSha: string, epicTips: Record<string, string> } | { ok: false, output: string }} result
 */
export const applyContractResult = (store, at, runId, result) =>
  store.tx(() => {
    const run = getRun(store, runId);
    if (!run?.pending_contract) return;
    const pending = JSON.parse(run.pending_contract);
    setRun(store, at, runId, { pending_contract: null });
    const task = getTask(store, pending.taskId);
    if (result.ok) {
      for (const [epicId, sha] of Object.entries(result.epicTips))
        setEpic(store, at, epicId, { tip_sha: sha });
      emit(store, at, runId, 'RUN', runId, 'CONTRACT_CHANGED', {
        runSha: result.runSha,
        files: pending.files.map((/** @type {any} */ f) => f.path),
        ruling: pending.ruling,
      });
      if (task?.status === 'ESCALATED') restartTask(store, at, task);
    } else {
      emit(store, at, runId, 'RUN', runId, 'CONTRACT_CHANGE_FAILED', { output: result.output });
      if (task?.status === 'ESCALATED') {
        escalateTask(
          store,
          at,
          task.id,
          `the approved contract change could not be applied: ${firstLine(result.output)}`,
          { adjudicate: false },
        );
      }
    }
    checkRunStall(store, at, runId);
  });
```

Edit `swarm/scheduler.js`:

1. Replace:

   ```js
   import { globsOverlap } from '../core/ownership.js';
   import { criticalPathLengths } from './plan.js';
   import { newId } from './ids.js';
   import { runBranch, epicBranch } from './exchange.js';
   import {
     AGENT_FOR,
     WRITE_KINDS,
     UNMERGED_WORK,
     emit,
     insertJob,
     setTask,
     setRun,
   ```

   with:

   ```js
   import { globsOverlap } from '../core/ownership.js';
   import { criticalPathLengths } from './plan.js';
   import { flatRunPlan, epicChainLengths } from './run-plan.js';
   import { newId } from './ids.js';
   import { runBranch, epicBranch } from './exchange.js';
   import {
     WRITE_KINDS,
     UNMERGED_WORK,
     EPIC_WEIGHT,
     emit,
     setTask,
     setRun,
   ```

2. Replace:

   ```js
     escalateEpic,
     checkRunStall,
   } from './records.js';
   ```

   with:

   ```js
     escalateEpic,
     checkRunStall,
     checkBudget,
     budgetUse,
     insertTasks,
     startEpic,
   } from './records.js';
   ```

3. Replace:

   ```js
     applyResult = () => {},
   }) => {
     /** @param {{ runId?: string, planPath: string, plan: import('./plan.js').Plan, baseSha: string }} o */
     const createRun = ({ planPath, plan, baseSha, runId = newRunId(planPath) }) =>
       store.tx(() => {
         const at = now();
         store.run(
           `INSERT INTO runs (id, plan_path, base_sha, run_branch, status, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'EXECUTING', ?, ?)`,
           runId,
           planPath,
           baseSha,
           runBranch(runId),
           at,
           at,
         );
         const epicId = newId('epic');
         store.run(
           `INSERT INTO epics (id, run_id, slug, title, branch, fork_sha, tip_sha, status, updated_at)
            VALUES (?, ?, 'main', ?, ?, ?, ?, 'EXECUTING', ?)`,
           epicId,
           runId,
           plan.title,
           epicBranch(runId, 'main'),
           baseSha,
           baseSha,
           at,
         );
         const lengths = criticalPathLengths(plan.tasks);
         /** @type {Map<number, string>} */
         const ids = new Map();
         for (const t of plan.tasks) {
           const id = newId('task');
           ids.set(t.n, id);
           store.run(
             `INSERT INTO tasks (id, run_id, epic_id, n, title, brief, write_globs, read_globs, verify_cmd, priority, status, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
             id,
             runId,
             epicId,
             t.n,
             t.title,
             t.brief,
             JSON.stringify(t.writeGlobs),
             JSON.stringify(t.readGlobs),
             t.verify,
             lengths.get(t.n) ?? 1,
             t.deps.length ? 'BLOCKED' : 'READY',
             at,
           );
         }
         for (const t of plan.tasks) {
           for (const d of t.deps)
             store.run('INSERT INTO task_deps VALUES (?, ?)', ids.get(t.n), ids.get(d));
         }
         for (const t of plan.tasks.filter((x) => !x.deps.length)) {
           insertJob(store, at, {
             runId,
             epicId,
             taskId: ids.get(t.n),
             kind: 'IMPLEMENT',
             agent: AGENT_FOR.IMPLEMENT,
             priority: lengths.get(t.n) ?? 1,
             input: {
               n: t.n,
               title: t.title,
               brief: t.brief,
               writeGlobs: t.writeGlobs,
               verify: t.verify,
             },
           });
         }
         emit(store, at, runId, 'RUN', runId, 'CREATED', { planPath, tasks: plan.tasks.length });
         return runId;
       });
   ```

   with:

   ```js
     applyResult = () => {},
   }) => {
     /**
      * Create a run. Give `runPlan` (with `epicPlans` for epics whose task plan
      * is already written) for a run of epics, or `plan` for a flat plan, which
      * runs as one epic. `runSha` is the run branch's first commit: `baseSha`,
      * or the commit that adds the contracts.
      * @param {{
      *   runId?: string, planPath: string, baseSha: string, runSha?: string, baseRef?: string | null,
      *   plan?: import('./plan.js').Plan,
      *   runPlan?: import('./run-plan.js').RunPlan,
      *   epicPlans?: Record<string, import('./plan.js').Plan>,
      *   budget?: { usd?: number | null, tokens?: number | null },
      *   options?: { adjudicate?: boolean, maxAdjudications?: number },
      * }} o
      */
     const createRun = ({
       planPath,
       baseSha,
       runSha = baseSha,
       baseRef = null,
       plan,
       runPlan = plan ? flatRunPlan(plan) : undefined,
       epicPlans = plan ? { main: plan } : {},
       budget = {},
       options = {},
       runId = newRunId(planPath),
     }) =>
       store.tx(() => {
         if (!runPlan) throw new Error('createRun needs a plan or a run plan');
         const at = now();
         store.run(
           `INSERT INTO runs (id, plan_path, base_sha, base_ref, run_branch, status, budget_json, options_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 'EXECUTING', ?, ?, ?, ?)`,
           runId,
           planPath,
           baseSha,
           baseRef,
           runBranch(runId),
           JSON.stringify({ usd: budget.usd ?? null, tokens: budget.tokens ?? null }),
           JSON.stringify(options),
           at,
           at,
         );
         for (const c of runPlan.contracts)
           store.run('INSERT INTO contracts (run_id, glob) VALUES (?, ?)', runId, c.path);
         const chain = epicChainLengths(runPlan.epics);
         /** @type {Map<string, string>} */
         const epicIds = new Map();
         let taskCount = 0;
         for (const e of runPlan.epics) {
           const epicId = newId('epic');
           epicIds.set(e.slug, epicId);
           const weight = chain.get(e.slug) ?? 1;
           store.run(
             `INSERT INTO epics (id, run_id, slug, title, branch, fork_sha, tip_sha, status, goal, write_globs,
                verify_cmd, plan_path, priority, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, 'BLOCKED', ?, ?, ?, ?, ?, ?)`,
             epicId,
             runId,
             e.slug,
             e.title,
             epicBranch(runId, e.slug),
             runSha,
             runSha,
             e.goal,
             JSON.stringify(e.writeGlobs),
             e.verify,
             e.planPath,
             weight,
             at,
           );
           const tasks = epicPlans[e.slug]?.tasks;
           if (tasks?.length) {
             insertTasks(store, at, {
               runId,
               epicId,
               tasks,
               basePriority: (weight - 1) * EPIC_WEIGHT,
               lengths: criticalPathLengths(tasks),
             });
             taskCount += tasks.length;
           }
         }
         for (const e of runPlan.epics) {
           for (const d of e.deps)
             store.run('INSERT INTO epic_deps VALUES (?, ?)', epicIds.get(e.slug), epicIds.get(d));
         }
         emit(store, at, runId, 'RUN', runId, 'CREATED', {
           planPath,
           epics: runPlan.epics.length,
           tasks: taskCount,
         });
         for (const e of runPlan.epics.filter((x) => !x.deps.length)) {
           startEpic(store, at, /** @type {string} */ (epicIds.get(e.slug)), runSha);
         }
         return runId;
       });
   ```

4. Replace:

   ```js
         emit(store, at, job.run_id, 'JOB', job.id, 'FAILED', { reason });
         const why = `infrastructure: ${reason} (${retries} attempts)`;
         if (job.task_id) escalateTask(store, at, job.task_id, why);
         else if (job.epic_id) escalateEpic(store, at, job.epic_id, why);
         return;
   ```

   with:

   ```js
         emit(store, at, job.run_id, 'JOB', job.id, 'FAILED', { reason });
         const why = `infrastructure: ${reason} (${retries} attempts)`;
         if (job.task_id) escalateTask(store, at, job.task_id, why, { adjudicate: false });
         else if (job.epic_id) escalateEpic(store, at, job.epic_id, why);
         return;
   ```

5. Replace:

   ```js
         emit(store, at, job.run_id, 'JOB', jobId, 'DONE', { outcome: result.outcome });
         applyResult({ store, at, job: { ...job, status: 'DONE' }, result });
       });
   ```

   with:

   ```js
         emit(store, at, job.run_id, 'JOB', jobId, 'DONE', { outcome: result.outcome });
         applyResult({ store, at, job: { ...job, status: 'DONE' }, result });
         if (usage) checkBudget(store, at, job.run_id);
       });
   ```

6. Replace:

   ```js
       });

     const resumeRun = (/** @type {string} */ runId) =>
       store.tx(() => {
         const at = now();
         if (getRun(store, runId)?.status !== 'PAUSED') return false;
         setRun(store, at, runId, { status: 'EXECUTING', reason: null });
         emit(store, at, runId, 'RUN', runId, 'RESUMED');
   ```

   with:

   ```js
       });

     /**
      * Resume a paused run, first adding `addUsd`/`addTokens` to its budget.
      * Refuses while the run is still over budget.
      * @param {string} runId @param {{ addUsd?: number, addTokens?: number }} [raise]
      */
     const resumeRun = (runId, { addUsd = 0, addTokens = 0 } = {}) =>
       store.tx(() => {
         const at = now();
         const run = getRun(store, runId);
         if (!run) return false;
         if (addUsd || addTokens) {
           const budget = JSON.parse(run.budget_json);
           if (addUsd) budget.usd = (budget.usd ?? run.spent_micros / 1e6) + addUsd;
           if (addTokens) budget.tokens = (budget.tokens ?? run.spent_tokens) + addTokens;
           setRun(store, at, runId, { budget_json: JSON.stringify(budget) });
           emit(store, at, runId, 'RUN', runId, 'BUDGET_RAISED', { budget });
         }
         const used = budgetUse(getRun(store, runId));
         if (used && used.fraction < 0.8) setRun(store, at, runId, { budget_warned: 0 });
         if (run.status !== 'PAUSED') return false;
         if (used && used.fraction >= 1) {
           throw Object.assign(
             new Error(
               `run ${runId} is over budget (${used.label}); resume with --budget-usd +N or --budget-tokens +N`,
             ),
             { status: 409 },
           );
         }
         setRun(store, at, runId, { status: 'EXECUTING', reason: null });
         emit(store, at, runId, 'RUN', runId, 'RESUMED');
   ```

7. Replace:

   ```js
       store
         .all(
           `SELECT id, plan_path, status, reason, run_branch, spent_micros, spent_tokens, created_at, updated_at
            FROM runs ORDER BY created_at DESC LIMIT 10`,
         )
         .map((run) => ({
           ...run,
           tasks: store.all(
             'SELECT id, n, title, status, reason, fix_round FROM tasks WHERE run_id = ? ORDER BY n',
             run.id,
           ),
           epics: store.all('SELECT id, slug, status, reason FROM epics WHERE run_id = ?', run.id),
           leased: store.all(
             `SELECT j.id, j.kind, j.lease_node, j.lease_epoch, j.updated_at, t.n
              FROM jobs j LEFT JOIN tasks t ON t.id = j.task_id
              WHERE j.run_id = ? AND j.status = 'LEASED' ORDER BY j.updated_at`,
             run.id,
   ```

   with:

   ```js
       store
         .all(
           `SELECT id, plan_path, status, reason, run_branch, base_ref, budget_json, spent_micros, spent_tokens,
              created_at, updated_at
            FROM runs ORDER BY created_at DESC LIMIT 10`,
         )
         .map((run) => ({
           ...run,
           budget: JSON.parse(run.budget_json),
           tasks: store.all(
             `SELECT t.id, t.n, t.title, t.status, t.reason, t.fix_round, e.slug AS epic
              FROM tasks t JOIN epics e ON e.id = t.epic_id WHERE t.run_id = ? ORDER BY e.priority DESC, e.slug, t.n`,
             run.id,
           ),
           epics: store.all(
             `SELECT e.id, e.slug, e.title, e.status, e.reason,
                (SELECT COUNT(*) FROM tasks t WHERE t.epic_id = e.id AND t.status = 'MERGED') AS merged,
                (SELECT COUNT(*) FROM tasks t WHERE t.epic_id = e.id AND t.status != 'CANCELLED') AS total
              FROM epics e WHERE e.run_id = ? ORDER BY e.priority DESC, e.slug`,
             run.id,
           ),
           rulings: store
             .all(
               "SELECT entity, entity_id, payload, at FROM events WHERE run_id = ? AND type = 'RULING' ORDER BY seq",
               run.id,
             )
             .map((e) => ({ ...e, payload: JSON.parse(e.payload) })),
           leased: store.all(
             `SELECT j.id, j.kind, j.lease_node, j.lease_epoch, j.updated_at, t.n, e.slug AS epic
              FROM jobs j LEFT JOIN tasks t ON t.id = j.task_id LEFT JOIN epics e ON e.id = j.epic_id
              WHERE j.run_id = ? AND j.status = 'LEASED' ORDER BY j.updated_at`,
             run.id,
   ```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/hierarchy.test.mjs tests/swarm/scheduler.test.mjs tests/swarm/transitions.test.mjs tests/swarm/daemon.test.mjs`
Expected: PASS. The phase 1 scheduler, transition and daemon tests pass unchanged.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/records.js swarm/transitions.js swarm/scheduler.js tests/swarm/hierarchy.test.mjs
git commit -m "feat(swarm): epic lifecycle, lead and architect rulings, run budgets"
```

---

### Task 7: Integrator: contracts, lazy epic refs, epic verify

**Files:**
- Modify: `swarm/broker/integrator.js`
- Test: `tests/swarm/integrator-epics.test.mjs`

**Interfaces:**
- Consumes: `ensureRef`, `commitFiles`, `casRef`, `epicBranch`, `runBranch` (Task 5); `runContracts`, `getEpic` (Task 6); `nextContractChange`, `applyContractResult` (Task 6).
- Produces: `createIntegrator` keeps its phase 1 signature. Changes in what `step()` does:
  - A pending contract change goes first. It commits the approved files on the run tip and on each `PLANNING` or `EXECUTING` epic's tip (epic ref, or the epic's fork when it has no ref yet), runs the checks on every new tree, then moves all the refs by compare-and-swap. Any failing check moves nothing, and `applyContractResult` sends the task to a human.
  - The epic branch is created (`ensureRef`) at the epic's fork when its first task merges.
  - The scope check treats the contracts as out of scope for every task.
  - The checks on a merged tree include the epic's `**Verify:**` command, if it has one.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/integrator-epics.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { git, gitOut, isAncestor } from '../../swarm/git.js';
import { openStore } from '../../swarm/store.js';
import { createScheduler } from '../../swarm/scheduler.js';
import { applyJobResult } from '../../swarm/transitions.js';
import {
  ensureExchange,
  fetchBase,
  createRunRefs,
  commitFiles,
  epicBranch,
  runBranch,
} from '../../swarm/exchange.js';
import { createIntegrator } from '../../swarm/broker/integrator.js';
import { createSemaphore } from '../../swarm/semaphore.js';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

const SETTINGS = {
  verify: null,
  setup: null,
  setupCache: [],
  setupKeyFiles: [],
  protected: [],
  maxChangedFiles: 100,
};
const task = (n, writeGlobs, deps = []) => ({
  n,
  title: `T${n}`,
  brief: `b${n}`,
  writeGlobs,
  readGlobs: [],
  verify: null,
  deps,
});
const epic = (slug, deps, writeGlobs, verify = null) => ({
  slug,
  title: slug,
  goal: '',
  deps,
  writeGlobs,
  verify,
  planPath: null,
});

/** A run of two epics, `core` then `api`, building on one contract file. */
const setup = async (settings = {}, { apiVerify = null, options = {} } = {}) => {
  const repo = await makeRepo();
  const swarmDir = path.join(tmpDir('swarm-epics'), '.swarm');
  const exchange = await ensureExchange({ repoRoot: repo, swarmDir });
  const baseSha = await fetchBase({ exchange, repoRoot: repo, runId: 'r1' });
  const runSha = await commitFiles({
    repo: exchange,
    parent: baseSha,
    files: [{ path: 'contract.txt', content: 'v1\n' }],
    message: 'superswarm: contracts',
  });
  await createRunRefs({ exchange, runId: 'r1', baseSha, runSha });
  const store = openStore(':memory:');
  const scheduler = createScheduler({
    store,
    leaseMs: 90_000,
    deadlinesMin: {},
    applyResult: applyJobResult,
  });
  scheduler.createRun({
    runId: 'r1',
    planPath: 'run.md',
    baseSha,
    runSha,
    runPlan: {
      title: 'Run',
      contracts: [{ path: 'contract.txt', content: 'v1\n' }],
      epics: [epic('core', [], ['core/**']), epic('api', ['core'], ['api/**'], apiVerify)],
    },
    epicPlans: {
      core: { title: 'core', tasks: [task(1, ['core/a.txt'])] },
      api: { title: 'api', tasks: [task(1, ['api/a.txt'])] },
    },
    options,
  });
  const integrator = createIntegrator({
    store,
    exchange,
    swarmDir,
    settings: { ...SETTINGS, ...settings },
    verifySem: createSemaphore(1),
    setupCacheRoot: tmpDir('swarm-setup'),
  });
  const clone = tmpDir('swarm-clone');
  await git(clone, ['clone', '-q', exchange, '.']);
  const commitOn = async (sha, files) => {
    await git(clone, ['fetch', '-q', 'origin', '+refs/*:refs/remotes/all/*']);
    await git(clone, ['checkout', '-q', '--detach', sha]);
    for (const [rel, text] of Object.entries(files)) writeFile(clone, rel, text);
    const head = await commitAll(clone, `edit ${Object.keys(files).join(' ')}`);
    await git(clone, ['push', '-q', 'origin', `HEAD:refs/test/${head}`]);
    return head;
  };
  const leased = [];
  const take = (pred) => {
    leased.push(...scheduler.lease('local', 10));
    const i = leased.findIndex(pred);
    assert.ok(i >= 0, `no such job in ${leased.map((j) => j.kind)}`);
    return leased.splice(i, 1)[0];
  };
  const epicRow = (slug) => store.get('SELECT * FROM epics WHERE slug = ?', slug);
  /** Implement and approve the one task of `slug` with `files`. */
  const approve = async (slug, files) => {
    const e = epicRow(slug);
    const job = take((j) => j.kind === 'IMPLEMENT' && j.epicId === e.id);
    const head = await commitOn(job.input.forkSha, files);
    scheduler.complete('local', job.id, job.epoch, {
      outcome: 'done',
      headSha: head,
      sessionID: 's',
    });
    const review = take((j) => j.kind === 'REVIEW' && j.epicId === e.id);
    scheduler.complete('local', review.id, review.epoch, { outcome: 'approve' });
    return { job, head };
  };
  const finalReview = (slug) => {
    const e = epicRow(slug);
    const job = take((j) => j.kind === 'FINAL_REVIEW' && j.epicId === e.id);
    scheduler.complete('local', job.id, job.epoch, { outcome: 'approve' });
  };
  const ref = (name) => gitOut(exchange, ['rev-parse', `refs/heads/${name}`]);
  return {
    store,
    scheduler,
    exchange,
    integrator,
    approve,
    finalReview,
    epicRow,
    take,
    ref,
    runSha,
    baseSha,
    commitOn,
  };
};

test('epic branches are created when first merged into, and a dependent epic forks from the run branch', async () => {
  const s = await setup();
  const missing = await git(
    s.exchange,
    ['rev-parse', '-q', '--verify', `refs/heads/${epicBranch('r1', 'core')}`],
    {
      allowFail: true,
    },
  );
  assert.notEqual(missing.code, 0, 'no epic branch before its first merge');
  const { job } = await s.approve('core', { 'core/a.txt': 'a\n' });
  assert.equal(job.input.forkSha, s.runSha, 'core forks from the contract commit');
  await s.integrator.kick();
  assert.ok(await isAncestor(s.exchange, s.runSha, await s.ref(epicBranch('r1', 'core'))));
  s.finalReview('core');
  await s.integrator.kick();
  const core = s.epicRow('core');
  assert.equal(core.status, 'INTEGRATED');
  const runTip = await s.ref(runBranch('r1'));
  assert.equal(core.run_sha, runTip);
  const api = s.epicRow('api');
  assert.equal(api.status, 'EXECUTING');
  assert.equal(api.fork_sha, runTip);
  const second = await s.approve('api', { 'api/a.txt': 'b\n' });
  assert.equal(second.job.input.forkSha, runTip);
  await s.integrator.kick();
  s.finalReview('api');
  await s.integrator.kick();
  assert.equal(s.store.get('SELECT status FROM runs').status, 'DONE');
  const final = await s.ref(runBranch('r1'));
  assert.equal(await gitOut(s.exchange, ['show', `${final}:contract.txt`]), 'v1');
  assert.equal(await gitOut(s.exchange, ['show', `${final}:api/a.txt`]), 'b');
  assert.equal(s.epicRow('api').run_sha, final);
});

test('a task that changes a contract fails the merge queue scope check', async () => {
  const s = await setup();
  const e = s.epicRow('core');
  const job = s.take((j) => j.kind === 'IMPLEMENT' && j.epicId === e.id);
  const head = await s.commitOn(job.input.forkSha, { 'core/a.txt': 'a\n' });
  s.scheduler.complete('local', job.id, job.epoch, {
    outcome: 'done',
    headSha: head,
    sessionID: 's',
  });
  const review = s.take((j) => j.kind === 'REVIEW');
  s.scheduler.complete('local', review.id, review.epoch, { outcome: 'approve' });
  // The plan said core/**, but the commit also touched the contract.
  const sneaky = await s.commitOn(head, { 'contract.txt': 'v2\n' });
  s.store.run(
    'UPDATE tasks SET head_sha = ?, write_globs = \'["core/**", "contract.txt"]\'',
    sneaky,
  );
  await s.integrator.kick();
  const t = s.store.get('SELECT * FROM tasks WHERE epic_id = ?', e.id);
  assert.equal(t.status, 'ESCALATED');
  assert.match(t.reason, /scope: .*contract\.txt/);
});

/** Escalate core's task to the architect and approve `content` as the new contract. */
const approveChange = (s, content) => {
  const e = s.epicRow('core');
  const job = s.take((j) => j.kind === 'IMPLEMENT' && j.epicId === e.id);
  s.scheduler.complete('local', job.id, job.epoch, { outcome: 'blocked', report: 'needs v2' });
  const adj = s.take((j) => j.kind === 'ADJUDICATE');
  s.scheduler.complete('local', adj.id, adj.epoch, {
    outcome: 'decided',
    decision: { decision: 'contract_change', request: 'v2 please', ruling: 'gap' },
  });
  const arch = s.take((j) => j.kind === 'ARCHITECT_DECISION');
  s.scheduler.complete('local', arch.id, arch.epoch, {
    outcome: 'decided',
    decision: {
      decision: 'approve',
      files: [{ path: 'contract.txt', content }],
      ruling: 'additive',
    },
  });
  return s.store.get('SELECT * FROM tasks WHERE id = ?', job.taskId);
};

const ADJUDICATE = { options: { adjudicate: true, maxAdjudications: 2 } };

test('an approved contract change lands on the run branch and the running epics', async () => {
  const s = await setup({}, ADJUDICATE);
  const t = approveChange(s, 'v2\n');
  await s.integrator.kick();
  const runTip = await s.ref(runBranch('r1'));
  assert.equal(await gitOut(s.exchange, ['show', `${runTip}:contract.txt`]), 'v2');
  assert.equal(await gitOut(s.exchange, ['rev-parse', `${runTip}^`]), s.runSha);
  const core = s.epicRow('core');
  assert.equal(await s.ref(epicBranch('r1', 'core')), core.tip_sha);
  assert.equal(await gitOut(s.exchange, ['show', `${core.tip_sha}:contract.txt`]), 'v2');
  const restarted = s.store.get('SELECT * FROM tasks WHERE id = ?', t.id);
  assert.equal(restarted.status, 'READY');
  const job = s.take((j) => j.kind === 'IMPLEMENT' && j.taskId === t.id);
  assert.equal(job.input.forkSha, core.tip_sha, 'the task starts again on top of the change');
  assert.equal(s.store.get('SELECT pending_contract FROM runs').pending_contract, null);
});

test('a contract change that breaks an epic check moves nothing', async () => {
  const s = await setup({ verify: 'grep -q v1 contract.txt' }, ADJUDICATE);
  const runTip = await s.ref(runBranch('r1'));
  const t = approveChange(s, 'v2\n');
  await s.integrator.kick();
  assert.equal(await s.ref(runBranch('r1')), runTip);
  const row = s.store.get('SELECT * FROM tasks WHERE id = ?', t.id);
  assert.equal(row.status, 'ESCALATED');
  assert.match(row.reason, /could not be applied: the run branch fails its checks/);
});

test("an epic's verify command checks every tree merged into it", async () => {
  const s = await setup({}, { apiVerify: 'test -f api/missing.txt' });
  await s.approve('core', { 'core/a.txt': 'a\n' });
  await s.integrator.kick();
  s.finalReview('core');
  await s.integrator.kick();
  const { job } = await s.approve('api', { 'api/a.txt': 'b\n' });
  assert.equal(job.input.epicVerify, 'test -f api/missing.txt', 'nodes run it too');
  await s.integrator.kick();
  const t = s.store.get('SELECT * FROM tasks WHERE id = ?', job.taskId);
  assert.equal(t.status, 'FIXING');
  assert.match(t.findings, /test -f api\/missing\.txt/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/integrator-epics.test.mjs`
Expected: FAIL. A dependent epic's first merge finds no epic branch, and a contract change is never applied.

- [ ] **Step 3: Implement**

Edit `swarm/broker/integrator.js`:

1. Replace:

   ```js
    * epic branch with `--no-ff`, verify the merged tree, and move the branch
    * with a compare-and-swap. Then, once an epic passes its final review, the
    * same for the epic into the run branch. Git work happens in worktrees of
    * the exchange repo under `.swarm/integration/`.
    */
   import fs from 'node:fs';
   import path from 'node:path';
   import { git, gitOut, isAncestor } from '../git.js';
   import { casRef } from '../exchange.js';
   import { scopeGuard, runCheckTwice } from '../gate.js';
   import { runSetup } from '../setup.js';
   import { getEpic } from '../records.js';
   import {
     applyMergeResult,
     applyIntegrateResult,
     nextMergeCandidate,
     nextIntegration,
   } from '../transitions.js';

   /**
   ```

   with:

   ```js
    * epic branch with `--no-ff`, verify the merged tree, and move the branch
    * with a compare-and-swap. Then, once an epic passes its final review, the
    * same for the epic into the run branch. An approved contract change goes
    * first of all: committed on the run branch and on every epic still
    * planning or executing, checked, then moved together. Git work happens in
    * worktrees of the exchange repo under `.swarm/integration/`.
    */
   import fs from 'node:fs';
   import path from 'node:path';
   import { git, gitOut, isAncestor } from '../git.js';
   import { casRef, commitFiles, ensureRef } from '../exchange.js';
   import { scopeGuard, runCheckTwice } from '../gate.js';
   import { runSetup } from '../setup.js';
   import { getEpic, runContracts } from '../records.js';
   import {
     applyMergeResult,
     applyIntegrateResult,
     applyContractResult,
     nextMergeCandidate,
     nextIntegration,
     nextContractChange,
   } from '../transitions.js';

   const firstLine = (/** @type {unknown} */ text) =>
     String(text ?? '')
       .trim()
       .split('\n')[0]
       .slice(0, 120);

   /**
   ```

2. Replace:

   ```js
       const epic = getEpic(store, task.epic_id);
       const ref = `refs/heads/${epic.branch}`;
       const tip = await gitOut(exchange, ['rev-parse', ref]);
       if (await isAncestor(exchange, task.head_sha, tip)) {
         // Merged before a crash, but not recorded.
   ```

   with:

   ```js
       const epic = getEpic(store, task.epic_id);
       const ref = `refs/heads/${epic.branch}`;
       const tip = await ensureRef(exchange, ref, epic.tip_sha);
       if (await isAncestor(exchange, task.head_sha, tip)) {
         // Merged before a crash, but not recorded.
   ```

3. Replace:

   ```js
         head: task.head_sha,
         writeGlobs: JSON.parse(task.write_globs),
         protectedGlobs: settings.protected,
         maxChangedFiles: settings.maxChangedFiles,
       });
   ```

   with:

   ```js
         head: task.head_sha,
         writeGlobs: JSON.parse(task.write_globs),
         protectedGlobs: [...settings.protected, ...runContracts(store, task.run_id)],
         maxChangedFiles: settings.maxChangedFiles,
       });
   ```

4. Replace:

   ```js
         return;
       }
       const verdict = await check(dir, [task.verify_cmd, settings.verify]);
       if (!verdict.ok) {
         applyMergeResult(
   ```

   with:

   ```js
         return;
       }
       const verdict = await check(dir, [task.verify_cmd, epic.verify_cmd, settings.verify]);
       if (!verdict.ok) {
         applyMergeResult(
   ```

5. Replace:

   ```js
       const epicRef = `refs/heads/${epic.branch}`;
       const runRef = `refs/heads/${run.run_branch}`;
       let tip = await gitOut(exchange, ['rev-parse', epicRef]);

       if (epic.final_head && epic.final_head !== tip) {
   ```

   with:

   ```js
       const epicRef = `refs/heads/${epic.branch}`;
       const runRef = `refs/heads/${run.run_branch}`;
       let tip = await ensureRef(exchange, epicRef, epic.tip_sha);
       const checks = [settings.verify, epic.verify_cmd];

       if (epic.final_head && epic.final_head !== tip) {
   ```

6. Replace:

   ```js
         }
         const dir = await worktreeAt(epic.id, epic.final_head);
         const verdict = await check(dir, [settings.verify]);
         if (!verdict.ok) {
           applyIntegrateResult(store, now(), epic.id, { ok: false, output: verdict.output });
   ```

   with:

   ```js
         }
         const dir = await worktreeAt(epic.id, epic.final_head);
         const verdict = await check(dir, checks);
         if (!verdict.ok) {
           applyIntegrateResult(store, now(), epic.id, { ok: false, output: verdict.output });
   ```

7. Replace:

   ```js
         // The run branch had nothing else: the merged tree is the epic's verified tree.
         if (runTip !== epic.fork_sha) {
           const verdict = await check(dir, [settings.verify]);
           if (!verdict.ok) {
             applyIntegrateResult(store, now(), epic.id, { ok: false, output: verdict.output });
   ```

   with:

   ```js
         // The run branch had nothing else: the merged tree is the epic's verified tree.
         if (runTip !== epic.fork_sha) {
           const verdict = await check(dir, checks);
           if (!verdict.ok) {
             applyIntegrateResult(store, now(), epic.id, { ok: false, output: verdict.output });
   ```

8. Replace:

   ```js
     };

     /** One unit of work; false when there was none. */
     const step = async () => {
       const task = nextMergeCandidate(store);
       if (task) {
   ```

   with:

   ```js
     };

     /**
      * Commit an approved contract change on the run branch and on each epic
      * still planning or executing (tasks never write contracts, so the same
      * files on top of each tip is exact), check every tree, then move them all.
      * Epics in their final review meet the change when they integrate.
      * @param {any} run
      */
     const applyContract = async (run) => {
       const pending = JSON.parse(run.pending_contract);
       const message = `superswarm: contract change: ${firstLine(pending.ruling)}`;
       const fail = (/** @type {string} */ output) =>
         applyContractResult(store, now(), run.id, { ok: false, output });
       const runRef = `refs/heads/${run.run_branch}`;
       const runTip = await gitOut(exchange, ['rev-parse', runRef]);
       const runSha = await commitFiles({
         repo: exchange,
         parent: runTip,
         files: pending.files,
         message,
       });
       const runCheck = await check(await worktreeAt(`run-${run.id}`, runSha), [settings.verify]);
       if (!runCheck.ok)
         return fail(`the run branch fails its checks with the change:\n${runCheck.output}`);
       const moves = [];
       for (const epic of store.all(
         "SELECT * FROM epics WHERE run_id = ? AND status IN ('PLANNING', 'EXECUTING') ORDER BY slug",
         run.id,
       )) {
         const ref = `refs/heads/${epic.branch}`;
         const tip = await ensureRef(exchange, ref, epic.tip_sha);
         const sha = await commitFiles({ repo: exchange, parent: tip, files: pending.files, message });
         const verdict = await check(await worktreeAt(epic.id, sha), [
           settings.verify,
           epic.verify_cmd,
         ]);
         if (!verdict.ok)
           return fail(`epic ${epic.slug} fails its checks with the change:\n${verdict.output}`);
         moves.push({ epic, ref, tip, sha });
       }
       if (!(await casRef(exchange, runRef, runSha, runTip))) return fail(`${run.run_branch} moved`);
       /** @type {Record<string, string>} */
       const epicTips = {};
       for (const m of moves) {
         if (!(await casRef(exchange, m.ref, m.sha, m.tip))) return fail(`${m.epic.branch} moved`);
         epicTips[m.epic.id] = m.sha;
       }
       applyContractResult(store, now(), run.id, { ok: true, runSha, epicTips });
       log(`applied a contract change to ${run.run_branch} and ${moves.length} epic(s)`);
       await onRunBranch(run.id);
     };

     /** One unit of work; false when there was none. */
     const step = async () => {
       const run = nextContractChange(store);
       if (run) {
         try {
           await applyContract(run);
         } catch (error) {
           log(`contract change for ${run.id} failed: ${/** @type {Error} */ (error).message}`);
           applyContractResult(store, now(), run.id, {
             ok: false,
             output: /** @type {Error} */ (error).message,
           });
         }
         return true;
       }
       const task = nextMergeCandidate(store);
       if (task) {
   ```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/integrator-epics.test.mjs tests/swarm/integrator.test.mjs`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/broker/integrator.js tests/swarm/integrator-epics.test.mjs
git commit -m "feat(swarm): merge queue applies contract changes and checks epics"
```

---

### Task 8: Node: judgment jobs and prompts

**Files:**
- Modify: `swarm/node/prompts.js`
- Modify: `swarm/node/jobs.js` (whole file)
- Test: `tests/swarm/judgment-jobs.test.mjs`

**Interfaces:**
- Consumes: `parsePlan` (`swarm/plan.js`); `checkEpicPlan` (Task 3); `parseDecision`, `extractBlock` (Task 4); the job inputs Task 6 builds (`planEpicJob`, `adjudicationPacket`, the architect request).
- Produces:
  - From `swarm/node/prompts.js`: `planEpicPrompt`, `planProblemsPrompt`, `planRevisePrompt`, `planReviewPrompt`, `adjudicatePrompt`, `architectPrompt`, `decisionRetryPrompt`.
  - From `swarm/node/jobs.js`: `runJob` dispatches the three new kinds. All three run in a detached worktree at the epic's (or run's) tip, so the agent can read code but nothing it writes is kept.
    - `PLAN_EPIC`: the lead writes the epic's task plan as a `<<<SWARM-PLAN … SWARM-PLAN>>>` block. The node checks it with `parsePlan` and `checkEpicPlan` and sends problems back in the same session (up to `gateRetries`). plan-reviewer reviews it in a new session and must end with `SWARM-VERDICT`; findings go back to the lead's session, up to `planRounds` reviews. Result: `{ outcome: 'approved'|'rejected', planText, rounds, findings }`.
    - `ADJUDICATE`: the lead reads the packet (written as markdown) and answers with a `SWARM-DECISION` block. An unreadable decision gets one retry in the same session, then the job fails.
    - `ARCHITECT_DECISION`: the architect sees the request and the current contract files, and answers the same way.
  - The write-job gates now treat `protectedGlobs` (the contracts) as out of scope, and run `epicVerify` after the task's own check.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/judgment-jobs.test.mjs`:

````js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ensureExchange, fetchBase } from '../../swarm/exchange.js';
import { createWorkspace } from '../../swarm/node/workspace.js';
import { createSemaphore } from '../../swarm/semaphore.js';
import { runJob } from '../../swarm/node/jobs.js';
import { createFakeRunner } from './helpers/fake-runner.mjs';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

const SETTINGS = {
  verify: null,
  setup: null,
  setupCache: [],
  setupKeyFiles: [],
  protected: [],
  maxChangedFiles: 100,
  gateRetries: 2,
  planRounds: 2,
};

const setup = async () => {
  const repo = await makeRepo();
  writeFile(repo, 'src/contract.js', 'export const V = 1;\n');
  await commitAll(repo, 'base');
  const swarmDir = path.join(tmpDir('swarm-dir'), '.swarm');
  const exchange = await ensureExchange({ repoRoot: repo, swarmDir });
  const base = await fetchBase({ exchange, repoRoot: repo, runId: 'r1' });
  const workspace = createWorkspace({
    home: tmpDir('swarm-home'),
    originUrl: `file://${exchange}`,
    repoKey: 'k',
  });
  const ctx = (runner, settings = {}) => ({
    runner,
    workspace,
    settings: { ...SETTINGS, ...settings },
    verifySem: createSemaphore(1),
    agentName: (a) => `pre-${a}`,
    setupCacheRoot: tmpDir('swarm-setup'),
  });
  return { base, ctx };
};

const planJob = (base) => ({
  id: 'job_plan',
  epoch: 1,
  kind: 'PLAN_EPIC',
  agent: 'oracle',
  runId: 'r1',
  epicId: 'epic_core',
  taskId: null,
  input: {
    slug: 'core',
    title: 'Core',
    goal: 'Build the core.',
    writeGlobs: ['src/core/**'],
    contracts: ['src/contract.js'],
    verify: null,
    runPlan: 'docs/run.md',
    startSha: base,
    reviewAgent: 'plan-reviewer',
    others: [{ slug: 'api', title: 'API', writeGlobs: ['src/api/**'], status: 'BLOCKED' }],
  },
});

const plan = (file) =>
  `Here it is.\n<<<SWARM-PLAN\n# Core\n\n### Task 1: Model\n\n- Create: \`${file}\`\nSWARM-PLAN>>>\n`;

test('PLAN_EPIC returns the lead plan once plan-reviewer approves it', async () => {
  const { base, ctx } = await setup();
  const runner = createFakeRunner((req) => {
    if (req.agent === 'pre-plan-reviewer') return 'Looks right.\nSWARM-VERDICT: approve';
    const epic = fs.readFileSync(req.prompt.match(/run: (\S+epic\.md)/)[1], 'utf8');
    assert.match(epic, /## Goal\n\nBuild the core\./);
    assert.match(epic, /- api: API \(BLOCKED\) — writes src\/api\/\*\*/);
    return plan('src/core/model.js');
  });
  const r = await runJob(planJob(base), ctx(runner));
  assert.equal(r.outcome, 'approved');
  assert.equal(r.rounds, 1);
  assert.match(r.planText, /^# Core\n\n### Task 1: Model/);
  assert.equal(runner.calls[0].agent, 'pre-oracle');
  assert.match(runner.calls[0].prompt, /src\/contract\.js/);
  assert.equal(runner.calls[1].sessionID, null, 'the reviewer gets its own session');
  assert.match(runner.calls[1].prompt, /plan\.md/);
  assert.equal(r.usage.costUsd, 0.02);
});

test('PLAN_EPIC sends an invalid plan back to the lead, then review findings', async () => {
  const { base, ctx } = await setup();
  let reviews = 0;
  const runner = createFakeRunner((req, n) => {
    if (req.agent === 'pre-plan-reviewer') {
      reviews += 1;
      return reviews === 1 ? 'Task 1 is vague.\nSWARM-VERDICT: changes' : 'SWARM-VERDICT: approve';
    }
    if (n === 0) return plan('src/api/x.js');
    return plan('src/core/model.js');
  });
  const r = await runJob(planJob(base), ctx(runner));
  assert.equal(r.outcome, 'approved');
  assert.equal(r.rounds, 2);
  assert.match(
    runner.calls[1].prompt,
    /could not accept that plan:\n\n- Task 1 names src\/api\/x\.js, outside/,
  );
  assert.equal(runner.calls[1].sessionID, 'ses_fake_1', 'the lead session is resumed');
  assert.match(runner.calls[3].prompt, /The plan reviewer asked for changes:\n\nTask 1 is vague\./);
  assert.equal(runner.calls[3].sessionID, 'ses_fake_1');
});

test('PLAN_EPIC gives up after planRounds reviews or repeated invalid plans', async () => {
  const { base, ctx } = await setup();
  const picky = createFakeRunner((req) =>
    req.agent === 'pre-plan-reviewer' ? 'No.\nSWARM-VERDICT: changes' : plan('src/core/m.js'),
  );
  const r = await runJob(planJob(base), ctx(picky));
  assert.equal(r.outcome, 'rejected');
  assert.equal(r.rounds, 2);
  assert.match(r.findings, /^No\./);

  const broken = createFakeRunner(() => 'no plan here');
  const r2 = await runJob(planJob(base), ctx(broken));
  assert.equal(r2.outcome, 'rejected');
  assert.match(r2.findings, /no <<<SWARM-PLAN … SWARM-PLAN>>> block/);
  assert.equal(broken.calls.length, 3, 'the first answer and two repairs');

  const silent = createFakeRunner((req) =>
    req.agent === 'pre-plan-reviewer' ? 'hmm' : plan('src/core/m.js'),
  );
  await assert.rejects(runJob(planJob(base), ctx(silent)), /without a SWARM-VERDICT/);
});

const adjudicateJob = (base) => ({
  id: 'job_adj',
  epoch: 1,
  kind: 'ADJUDICATE',
  agent: 'oracle',
  runId: 'r1',
  epicId: 'epic_core',
  taskId: 'task_1',
  input: {
    taskId: 'task_1',
    n: 1,
    title: 'Model',
    brief: '### Task 1: Model',
    writeGlobs: ['src/core/model.js'],
    verify: null,
    reason: 'the implementer is blocked: unclear',
    fixRound: 0,
    findings: null,
    report: '**Status:** BLOCKED',
    headSha: null,
    adjudications: 0,
    epic: { slug: 'core', title: 'Core', goal: 'g', writeGlobs: ['src/core/**'] },
    contracts: ['src/contract.js'],
    siblings: [{ n: 2, title: 'Store', status: 'BLOCKED', files: ['src/core/store.js'] }],
    rulings: [],
    startSha: base,
  },
});

const decision = (d) => `Ruling.\n<<<SWARM-DECISION\n${JSON.stringify(d)}\nSWARM-DECISION>>>`;

test('ADJUDICATE reads the packet and returns a valid decision', async () => {
  const { base, ctx } = await setup();
  const runner = createFakeRunner((req) => {
    const packet = JSON.parse(fs.readFileSync(req.prompt.match(/as JSON: (\S+\.json)/)[1], 'utf8'));
    assert.equal(packet.reason, 'the implementer is blocked: unclear');
    const md = fs.readFileSync(req.prompt.match(/packet: (\S+\.md)/)[1], 'utf8');
    assert.match(md, /# Escalation: task 1 of epic core: Model/);
    assert.match(md, /- 2\. Store — BLOCKED — src\/core\/store\.js/);
    return decision({ decision: 'revise_task', brief: 'Clear.', ruling: 'was vague' });
  });
  const r = await runJob(adjudicateJob(base), ctx(runner));
  assert.deepEqual(r.decision, { decision: 'revise_task', brief: 'Clear.', ruling: 'was vague' });
  assert.equal(r.outcome, 'decided');
});

test('ADJUDICATE retries an unreadable decision once, then fails the job', async () => {
  const { base, ctx } = await setup();
  const second = createFakeRunner((req, n) =>
    n === 0 ? 'I think revise.' : decision({ decision: 'abort_epic', reason: 'no' }),
  );
  const r = await runJob(adjudicateJob(base), ctx(second));
  assert.equal(r.decision.decision, 'abort_epic');
  assert.match(second.calls[1].prompt, /could not read your decision:\n\n- no <<<SWARM-DECISION/);
  assert.equal(second.calls[1].sessionID, 'ses_fake_1');

  const never = createFakeRunner(() => decision({ decision: 'accept', ruling: 'fine' }));
  await assert.rejects(
    runJob(adjudicateJob(base), ctx(never)),
    /the lead gave no valid decision: an accept/,
  );
});

test('ARCHITECT_DECISION shows the current contracts and returns the ruling', async () => {
  const { base, ctx } = await setup();
  const runner = createFakeRunner((req) => {
    const request = fs.readFileSync(req.prompt.match(/contracts: (\S+request\.md)/)[1], 'utf8');
    assert.match(request, /## The request\n\nAdd W\./);
    assert.match(request, /### `src\/contract\.js`\n\n```\nexport const V = 1;\n```/);
    return decision({
      decision: 'approve',
      files: [{ path: 'src/contract.js', content: 'export const V = 1;\nexport const W = 2;\n' }],
      ruling: 'additive',
    });
  });
  const r = await runJob(
    {
      id: 'job_arch',
      epoch: 1,
      kind: 'ARCHITECT_DECISION',
      agent: 'oracle',
      runId: 'r1',
      epicId: 'epic_core',
      taskId: 'task_1',
      input: {
        request: 'Add W.',
        leadRuling: 'gap',
        contracts: ['src/contract.js'],
        epic: { slug: 'core', title: 'Core' },
        task: { n: 1, title: 'Model' },
        runPlan: 'docs/run.md',
        startSha: base,
      },
    },
    ctx(runner),
  );
  assert.equal(r.decision.decision, 'approve');
});

test('a write job may not change a contract, whatever its write globs say', async () => {
  const { base, ctx } = await setup();
  const runner = createFakeRunner(async (req) => {
    writeFile(req.directory, 'src/contract.js', 'changed\n');
    await commitAll(req.directory, 'edit');
    const report = req.prompt.match(/full report to (\S+?\.md)/)?.[1];
    if (report) fs.writeFileSync(report, '**Status:** DONE\n');
    return '**Status:** DONE';
  });
  const r = await runJob(
    {
      id: 'job_w',
      epoch: 1,
      kind: 'IMPLEMENT',
      agent: 'implementer',
      runId: 'r1',
      epicId: 'e',
      taskId: 't',
      input: {
        n: 1,
        title: 'x',
        brief: 'b',
        writeGlobs: ['src/**'],
        protectedGlobs: ['src/contract.js'],
        verify: null,
        startSha: base,
        forkSha: base,
      },
    },
    ctx(runner, { gateRetries: 0 }),
  );
  assert.equal(r.outcome, 'gate_failed');
  assert.match(r.findings, /src\/contract\.js/);
});
````

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/judgment-jobs.test.mjs`
Expected: FAIL. `runJob` doesn't know `PLAN_EPIC`.

- [ ] **Step 3: Implement**

Edit `swarm/node/prompts.js`:

1. Replace:

   ```js
       ? /** @type {'approve' | 'changes'} */ (all.at(-1)?.[1].toLowerCase())
       : 'unclear';
   };
   ```

   with:

   ```js
       ? /** @type {'approve' | 'changes'} */ (all.at(-1)?.[1].toLowerCase())
       : 'unclear';
   };

   const JUDGMENT =
     'You run headless inside superswarm and cannot edit files or ask anyone. Read what you ' +
     'need in the worktree (it is checked out for you), think, and answer in the format below.';

   /** @param {{ epicPath: string, slug: string, writeGlobs: string[], contracts: string[] }} o */
   export const planEpicPrompt = ({ epicPath, slug, writeGlobs, contracts }) =>
     [
       `You are the lead for epic ${slug}. Write its implementation plan.`,
       '',
       `The epic, its goal and the rest of the run: ${epicPath}`,
       '',
       'Follow superagent:writing-plans: bite-sized tasks, each with a `**Files:**` list of',
       '`- Create:`/`- Modify:`/`- Test:` lines, a `**Verify:**` command where one fits, and a',
       '`## Task Order & Dependencies` table. Tasks that can run at the same time must not share files.',
       '',
       'Every file a task names must match one of the epic paths:',
       globList(writeGlobs),
       contracts.length
         ? `These contracts are fixed. Build against them; no task may change them:\n${globList(contracts)}`
         : '',
       '',
       JUDGMENT,
       '',
       'Reply with the whole plan between these two lines, and nothing after the closing one:',
       '<<<SWARM-PLAN',
       'SWARM-PLAN>>>',
     ].join('\n');

   /** @param {{ problems: string[] }} o */
   export const planProblemsPrompt = ({ problems }) =>
     [
       'superswarm could not accept that plan:',
       '',
       problems.map((p) => `- ${p}`).join('\n'),
       '',
       'Reply with the corrected whole plan between <<<SWARM-PLAN and SWARM-PLAN>>> lines.',
     ].join('\n');

   /** @param {{ findings: string }} o */
   export const planRevisePrompt = ({ findings }) =>
     [
       'The plan reviewer asked for changes:',
       '',
       findings,
       '',
       'Revise the plan. Reply with the whole plan between <<<SWARM-PLAN and SWARM-PLAN>>> lines.',
     ].join('\n');

   /** @param {{ planPath: string, epicPath: string }} o */
   export const planReviewPrompt = ({ planPath, epicPath }) =>
     [
       `Review the implementation plan at ${planPath} for the epic described in ${epicPath}.`,
       '',
       'Check that it delivers the epic goal, that every task is small and testable, that tasks which',
       'can run in parallel do not share files, and that it builds on the contracts instead of changing them.',
       'The worktree holds the code the plan starts from. Do not change anything.',
       '',
       VERDICT_RULE,
     ].join('\n');

   const DECISION_FORMAT = [
     'End your reply with exactly one decision block, JSON between these two lines:',
     '<<<SWARM-DECISION',
     'SWARM-DECISION>>>',
   ].join('\n');

   /** @param {{ packetPath: string, jsonPath: string }} o */
   export const adjudicatePrompt = ({ packetPath, jsonPath }) =>
     [
       'You are the lead. A task in your epic could not finish and needs your ruling before a human sees it.',
       '',
       `The escalation packet: ${packetPath} (the same as JSON: ${jsonPath})`,
       '',
       'Decide one of:',
       '- `{"decision": "revise_task", "brief": "<the full new brief>", "files": [optional new paths], "verify": optional, "ruling": "<why>"}`',
       '  when the task was unclear or wrong.',
       '- `{"decision": "split_task", "tasks": [{"title", "brief", "files": [...], "verify"?}, ...], "ruling": "<why>"}`',
       '  when it was too big: 2 to 8 tasks, run in order.',
       '- `{"decision": "accept", "ruling": "<what> — <why> — <cost if wrong>"}` when the work is good enough',
       '  as it is (only if it has commits).',
       '- `{"decision": "contract_change", "request": "<what must change and why>", "ruling": "<why>"}`',
       '  when a contract is wrong; the architect decides.',
       '- `{"decision": "abort_epic", "reason": "<why>"}` when the epic cannot work as planned; a human decides next.',
       '',
       'Paths stay inside the epic and off the contracts. Every decision is recorded as a ruling.',
       '',
       JUDGMENT,
       '',
       DECISION_FORMAT,
     ].join('\n');

   /** @param {{ requestPath: string }} o */
   export const architectPrompt = ({ requestPath }) =>
     [
       'You are the architect of this run. A lead asks to change a contract the epics build against.',
       '',
       `The request, the lead's ruling and the current contracts: ${requestPath}`,
       '',
       'Approve only a change that keeps every epic working (prefer additive changes), as',
       '`{"decision": "approve", "files": [{"path": "<contract path>", "content": "<the whole new file>"}], "ruling": "<why>"}`.',
       'Otherwise `{"decision": "reject", "ruling": "<why, and how the lead should work within the contract>"}`.',
       'Only existing contract files may change.',
       '',
       JUDGMENT,
       '',
       DECISION_FORMAT,
     ].join('\n');

   /** @param {{ problems: string[] }} o */
   export const decisionRetryPrompt = ({ problems }) =>
     [
       'superswarm could not read your decision:',
       '',
       problems.map((p) => `- ${p}`).join('\n'),
       '',
       'Reply again ending with one valid <<<SWARM-DECISION … SWARM-DECISION>>> block.',
     ].join('\n');
   ```

Replace the whole of `swarm/node/jobs.js` with:

````js
// @ts-check
/**
 * Run one leased job on a node: prepare a worktree, drive the agent, run
 * the deterministic gates, push the result to the job's ref, and return the
 * result the broker's transitions read. Throwing means "this node could not
 * run the job" (an infrastructure failure); every agent outcome, good or
 * bad, is a returned result.
 */
import fs from 'node:fs';
import path from 'node:path';
import { git } from '../git.js';
import { jobRef } from '../exchange.js';
import { scopeGuard, runCheckTwice } from '../gate.js';
import { runSetup } from '../setup.js';
import { parsePlan } from '../plan.js';
import { checkEpicPlan } from '../run-plan.js';
import { extractBlock, parseDecision } from '../decisions.js';
import {
  implementPrompt,
  fixPrompt,
  finalFixPrompt,
  gateRetryPrompt,
  reviewPrompt,
  finalReviewPrompt,
  planEpicPrompt,
  planProblemsPrompt,
  planRevisePrompt,
  planReviewPrompt,
  adjudicatePrompt,
  architectPrompt,
  decisionRetryPrompt,
  parseStatus,
  parseVerdict,
} from './prompts.js';

const WRITE = new Set(['IMPLEMENT', 'FIX', 'FINAL_FIX']);

/**
 * @typedef {object} JobContext
 * @property {{ run: (req: any) => Promise<any> }} runner
 * @property {ReturnType<typeof import('./workspace.js').createWorkspace>} workspace
 * @property {any} settings the resolved `swarm` settings
 * @property {{ run: <T>(fn: () => Promise<T>) => Promise<T> }} verifySem
 * @property {(agent: string) => string} agentName roster key to the host's agent id
 * @property {string} setupCacheRoot
 */

/** Commit list, stat and diff with wide context, in one file. @param {string} cwd @param {string} base @param {string} head */
export const buildReviewPackage = async (cwd, base, head) => {
  const range = `${base}..${head}`;
  const log = (await git(cwd, ['log', '--oneline', range])).stdout;
  const stat = (await git(cwd, ['diff', '--stat', base, head])).stdout;
  const diff = (await git(cwd, ['diff', '-U10', base, head])).stdout;
  return `# Review package: ${range}\n\n## Commits\n${log}\n## Files changed\n${stat}\n## Diff\n${diff}`;
};

const newUsage = () => ({
  costUsd: 0,
  inputTokens: 0,
  outputTokens: 0,
  model: /** @type {string | null} */ (null),
});
/** @param {ReturnType<typeof newUsage>} usage @param {any} turn */
const addUsage = (usage, turn) => {
  usage.costUsd += turn.costUsd ?? 0;
  usage.inputTokens += turn.inputTokens ?? 0;
  usage.outputTokens += turn.outputTokens ?? 0;
  usage.model = turn.model ?? usage.model;
};

/** @param {AbortSignal | undefined} signal */
const deadlineHit = (signal) => Boolean(signal?.aborted && signal.reason === 'deadline');

/**
 * The checks a write job's commits must pass.
 * @param {JobContext} ctx @param {any} input @param {string} dir @param {string} head
 * @returns {Promise<{ ok: boolean, failures: string }>}
 */
const runGates = async (ctx, input, dir, head) => {
  const scope = await scopeGuard({
    cwd: dir,
    base: input.forkSha,
    head,
    writeGlobs: input.writeGlobs,
    protectedGlobs: [...ctx.settings.protected, ...(input.protectedGlobs ?? [])],
    maxChangedFiles: ctx.settings.maxChangedFiles,
  });
  if (!scope.ok)
    return {
      ok: false,
      failures: `Scope check:\n${scope.violations.map((v) => `- ${v}`).join('\n')}`,
    };
  for (const command of verifyCommands(ctx, input)) {
    const r = await ctx.verifySem.run(() => runCheckTwice(command, { cwd: dir }));
    if (!r.ok) {
      const why = r.timedOut ? 'timed out' : `exited ${r.code}`;
      return { ok: false, failures: `\`${command}\` ${why}:\n\n${r.output}` };
    }
  }
  return { ok: true, failures: '' };
};

/** @param {JobContext} ctx @param {any} input */
const verifyCommands = (ctx, input) => [
  ...new Set([input.verify, input.epicVerify, ctx.settings.verify].filter(Boolean)),
];

/**
 * IMPLEMENT, FIX and FINAL_FIX. The worktree is keyed by the task (or epic),
 * so a resumed session finds its directory again.
 * @param {any} job @param {JobContext} ctx @param {AbortSignal} [signal]
 */
const runWriteJob = async (job, ctx, signal) => {
  const input = job.input;
  const key = job.taskId ? `task-${job.taskId}` : `epic-${job.epicId}`;
  const { dir, scratch } = await ctx.workspace.prepare(key, input.startSha);
  const usage = newUsage();
  /** @type {string | null} */
  let sessionID = input.resumeSession ?? null;
  const briefPath = path.join(scratch, 'brief.md');
  const findingsPath = path.join(scratch, 'findings.md');
  const reportPath = path.join(scratch, 'report.md');
  fs.writeFileSync(briefPath, input.brief ?? `# ${input.title}\n`);
  if (input.findings) fs.writeFileSync(findingsPath, input.findings);
  fs.rmSync(reportPath, { force: true });

  /** @param {string} prompt */
  const turn = async (prompt) => {
    const r = await ctx.runner.run({
      agent: ctx.agentName(job.agent),
      directory: dir,
      prompt,
      sessionID,
      title: `superswarm ${job.kind.toLowerCase()} ${input.n ?? ''} ${input.title}`
        .replace(/\s+/g, ' ')
        .trim(),
      signal,
    });
    sessionID = r.sessionID;
    addUsage(usage, r);
    if (r.outcome === 'failed')
      throw new Error('the agent session failed (provider or tool error)');
    return r;
  };
  const report = (/** @type {string} */ fallback) =>
    fs.existsSync(reportPath) ? fs.readFileSync(reportPath, 'utf8') : fallback;

  /** Push whatever the agent committed, so a later round can build on it. */
  const finish = async (/** @type {Record<string, unknown>} */ fields) => {
    const head = await ctx.workspace.head(dir);
    /** @type {string | null} */
    let ref = null;
    if (head !== input.startSha) {
      ref = jobRef(job.runId, job.id, job.epoch);
      await ctx.workspace.push(dir, ref);
    }
    return { sessionID, headSha: ref ? head : null, ref, usage, ...fields };
  };

  try {
    const setup = await runSetup({
      dir,
      setup: ctx.settings.setup,
      setupCache: ctx.settings.setupCache,
      keyFiles: ctx.settings.setupKeyFiles,
      cacheRoot: ctx.setupCacheRoot,
    });
    if (!setup.ok) throw new Error(`setup failed: ${setup.output ?? ''}`.slice(0, 2000));

    const verify = verifyCommands(ctx, input);
    let prompt;
    if (job.kind === 'IMPLEMENT') {
      prompt = implementPrompt({
        n: input.n,
        title: input.title,
        briefPath,
        writeGlobs: input.writeGlobs,
        reportPath,
        verify,
      });
    } else if (job.kind === 'FIX') {
      prompt = fixPrompt({
        n: input.n,
        title: input.title,
        briefPath,
        writeGlobs: input.writeGlobs,
        reportPath,
        findings: input.findings,
        round: input.round,
        fresh: !sessionID,
        verify,
      });
    } else {
      prompt = finalFixPrompt({
        title: input.title,
        findingsPath,
        writeGlobs: input.writeGlobs,
        reportPath,
        verify,
      });
    }

    let reply = await turn(prompt);
    for (let attempt = 0; ; attempt += 1) {
      const status = parseStatus(report(reply.text));
      if (status === 'BLOCKED' || status === 'NEEDS_CONTEXT') {
        return await finish({ outcome: 'blocked', report: report(reply.text) });
      }
      const head = await ctx.workspace.head(dir);
      if (head === input.startSha && job.kind !== 'FIX') {
        return await finish({
          outcome: 'no_commits',
          report: report(reply.text),
          findings: 'The job ended without a commit. Commit the work for this task.',
        });
      }
      const gates = await runGates(ctx, input, dir, head);
      if (gates.ok) return await finish({ outcome: 'done', report: report(reply.text) });
      if (attempt >= ctx.settings.gateRetries) {
        return await finish({
          outcome: 'gate_failed',
          report: report(reply.text),
          findings: gates.failures,
        });
      }
      reply = await turn(
        gateRetryPrompt({
          failures: gates.failures,
          attempt: attempt + 1,
          max: ctx.settings.gateRetries,
        }),
      );
    }
  } catch (error) {
    if (deadlineHit(signal)) {
      return await finish({ outcome: 'timeout', report: report('') }).catch(() => ({
        outcome: 'timeout',
        sessionID,
        headSha: null,
        ref: null,
        usage,
      }));
    }
    throw error;
  } finally {
    await ctx.workspace.remove(key).catch(() => {});
  }
};

/**
 * REVIEW, RE_REVIEW and FINAL_REVIEW: read-only.
 * @param {any} job @param {JobContext} ctx @param {AbortSignal} [signal]
 */
const runReviewJob = async (job, ctx, signal) => {
  const input = job.input;
  const { dir, scratch } = await ctx.workspace.prepare(job.id, input.head);
  try {
    const diffBase = input.fixBase ?? input.base;
    const diffPath = path.join(scratch, 'review.diff');
    fs.writeFileSync(diffPath, await buildReviewPackage(dir, diffBase, input.head));
    /** @param {string} name @param {string | null | undefined} text */
    const file = (name, text) => {
      if (!text) return null;
      const p = path.join(scratch, name);
      fs.writeFileSync(p, text);
      return p;
    };
    const reportPath = file('report.md', input.report);
    const findingsPath = file('findings.md', input.findings);
    const prompt =
      job.kind === 'FINAL_REVIEW'
        ? finalReviewPrompt({
            title: input.title,
            diffPath,
            findingsPath,
            reportPath,
            tasks: input.tasks ?? [],
          })
        : reviewPrompt({
            n: input.n,
            title: input.title,
            briefPath: /** @type {string} */ (
              file('brief.md', input.brief ?? `# ${input.title}\n`)
            ),
            diffPath,
            reportPath,
            findingsPath,
          });
    const r = await ctx.runner.run({
      agent: ctx.agentName(job.agent),
      directory: dir,
      prompt,
      title: `superswarm ${job.kind.toLowerCase()} ${input.n ?? ''} ${input.title}`
        .replace(/\s+/g, ' ')
        .trim(),
      signal,
    });
    if (r.outcome === 'failed')
      throw new Error('the reviewer session failed (provider or tool error)');
    const verdict = parseVerdict(r.text);
    if (verdict === 'unclear') throw new Error('the reviewer ended without a SWARM-VERDICT line');
    const usage = newUsage();
    addUsage(usage, r);
    return {
      outcome: verdict,
      findings: verdict === 'changes' ? r.text : null,
      sessionID: r.sessionID,
      usage,
    };
  } finally {
    await ctx.workspace.remove(job.id).catch(() => {});
  }
};

/**
 * A read-only agent session for the judgment jobs: one worktree at
 * `input.startSha`, any number of turns, usage added up.
 * @param {any} job @param {JobContext} ctx @param {AbortSignal} [signal]
 */
const judgmentSession = async (job, ctx, signal) => {
  const { dir, scratch } = await ctx.workspace.prepare(job.id, job.input.startSha);
  const usage = newUsage();
  /** @param {string} name @param {string} text */
  const file = (name, text) => {
    const p = path.join(scratch, name);
    fs.writeFileSync(p, text);
    return p;
  };
  /** @param {string} agent @param {string} prompt @param {string | null} sessionID */
  const ask = async (agent, prompt, sessionID = null) => {
    const r = await ctx.runner.run({
      agent: ctx.agentName(agent),
      directory: dir,
      prompt,
      sessionID,
      title:
        `superswarm ${job.kind.toLowerCase().replace('_', ' ')} ${job.input.slug ?? job.input.epic?.slug ?? ''}`
          .replace(/\s+/g, ' ')
          .trim(),
      signal,
    });
    addUsage(usage, r);
    if (r.outcome === 'failed')
      throw new Error(`the ${agent} session failed (provider or tool error)`);
    return r;
  };
  return { dir, usage, file, ask, done: () => ctx.workspace.remove(job.id).catch(() => {}) };
};

/** @param {string[]} globs */
const bullets = (globs) => (globs.length ? globs.map((g) => `- \`${g}\``).join('\n') : '- (none)');

/** The epic as the lead and the plan reviewer read it. @param {any} input */
const epicMarkdown = (input) =>
  [
    `# Epic ${input.slug}: ${input.title}`,
    '',
    '## Goal',
    '',
    input.goal || '(the run plan gives no more than the title)',
    '',
    '## Paths this epic may write',
    '',
    bullets(input.writeGlobs),
    '',
    '## Contracts (read-only; build against them)',
    '',
    bullets(input.contracts),
    '',
    input.verify ? `## Epic check\n\n\`${input.verify}\` must pass on every merged tree.\n` : '',
    '## The rest of the run',
    '',
    `The run plan: \`${input.runPlan}\` (in this worktree).`,
    '',
    ...(input.others ?? []).map(
      (/** @type {any} */ e) =>
        `- ${e.slug}: ${e.title} (${e.status}) — writes ${e.writeGlobs.join(', ')}`,
    ),
  ].join('\n');

/** Why `text` is not an acceptable task plan for this epic. @param {string} text @param {any} input */
const planProblems = (text, input) => {
  try {
    return checkEpicPlan(parsePlan(text), {
      writeGlobs: input.writeGlobs,
      contracts: input.contracts,
    });
  } catch (error) {
    return [/** @type {Error} */ (error).message];
  }
};

/**
 * PLAN_EPIC: the lead writes the epic's task plan, superswarm checks it
 * parses and stays inside the epic, and plan-reviewer reviews it; up to
 * `planRounds` review rounds, resuming the lead's session each time.
 * @param {any} job @param {JobContext} ctx @param {AbortSignal} [signal]
 */
const runPlanEpicJob = async (job, ctx, signal) => {
  const input = job.input;
  const session = await judgmentSession(job, ctx, signal);
  try {
    const epicPath = session.file('epic.md', epicMarkdown(input));
    const rounds = Math.max(1, ctx.settings.planRounds ?? 3);
    let reply = await session.ask(
      job.agent,
      planEpicPrompt({
        epicPath,
        slug: input.slug,
        writeGlobs: input.writeGlobs,
        contracts: input.contracts,
      }),
    );
    const lead = reply.sessionID;
    let repairs = 0;
    for (let round = 1; ;) {
      const text = extractBlock(reply.text, 'SWARM-PLAN');
      const problems =
        text === null
          ? ['the reply has no <<<SWARM-PLAN … SWARM-PLAN>>> block']
          : planProblems(text, input);
      if (problems.length) {
        if (repairs >= ctx.settings.gateRetries) {
          return {
            outcome: 'rejected',
            rounds: round,
            findings: `The lead's plan stayed invalid:\n${problems.map((p) => `- ${p}`).join('\n')}`,
            planText: text,
            sessionID: lead,
            usage: session.usage,
          };
        }
        repairs += 1;
        reply = await session.ask(job.agent, planProblemsPrompt({ problems }), lead);
        continue;
      }
      const planPath = session.file('plan.md', /** @type {string} */ (text));
      const review = await session.ask(
        input.reviewAgent ?? 'plan-reviewer',
        planReviewPrompt({ planPath, epicPath }),
      );
      const verdict = parseVerdict(review.text);
      if (verdict === 'unclear')
        throw new Error('the plan reviewer ended without a SWARM-VERDICT line');
      if (verdict === 'approve') {
        return {
          outcome: 'approved',
          planText: text,
          rounds: round,
          sessionID: lead,
          usage: session.usage,
        };
      }
      if (round >= rounds) {
        return {
          outcome: 'rejected',
          rounds: round,
          findings: review.text,
          planText: text,
          sessionID: lead,
          usage: session.usage,
        };
      }
      round += 1;
      reply = await session.ask(job.agent, planRevisePrompt({ findings: review.text }), lead);
    }
  } finally {
    await session.done();
  }
};

/** The escalation packet as the lead reads it. @param {any} p */
const packetMarkdown = (p) =>
  [
    `# Escalation: task ${p.n} of epic ${p.epic.slug}: ${p.title}`,
    '',
    `**Why it stopped:** ${p.reason}`,
    `**Fix rounds used:** ${p.fixRound}. **Earlier rulings on it:** ${p.rulings.length}.`,
    p.headSha ? `**Its last commits:** ${p.headSha} (fetch it to look)` : '**It has no commits.**',
    '',
    '## The task brief',
    '',
    p.brief,
    '',
    '## Files it may change',
    '',
    bullets(p.writeGlobs),
    p.verify ? `\nIts check: \`${p.verify}\`` : '',
    '',
    '## The last findings',
    '',
    p.findings || '(none)',
    '',
    "## The implementer's last report",
    '',
    p.report || '(none)',
    '',
    `## The epic: ${p.epic.title}`,
    '',
    p.epic.goal || '',
    '',
    'Paths the epic may write:',
    bullets(p.epic.writeGlobs),
    '',
    'Contracts (read-only):',
    bullets(p.contracts),
    '',
    '## The other tasks of the epic',
    '',
    ...p.siblings.map(
      (/** @type {any} */ t) => `- ${t.n}. ${t.title} — ${t.status} — ${t.files.join(', ')}`,
    ),
    '',
    '## Earlier rulings on this task',
    '',
    ...(p.rulings.length
      ? p.rulings.map((/** @type {any} */ r) => `- ${r.decision}: ${r.ruling}`)
      : ['(none)']),
  ].join('\n');

/** The contract change request as the architect reads it. @param {any} input @param {string} dir */
const requestMarkdown = (input, dir) =>
  [
    `# Contract change request from epic ${input.epic.slug} (task ${input.task.n}: ${input.task.title})`,
    '',
    '## The request',
    '',
    input.request,
    '',
    `**The lead's ruling:** ${input.leadRuling}`,
    '',
    `The run plan: \`${input.runPlan}\` (in this worktree).`,
    '',
    '## The current contracts',
    '',
    ...input.contracts.flatMap((/** @type {string} */ c) => {
      const p = path.join(dir, c);
      const text = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '(missing)';
      return [`### \`${c}\``, '', '```', text.trimEnd(), '```', ''];
    }),
  ].join('\n');

/**
 * ADJUDICATE and ARCHITECT_DECISION: one read-only session that ends in a
 * decision block. One retry in the same session if the block is unreadable;
 * after that the job fails, and the broker retries it like any infra failure.
 * @param {any} job @param {JobContext} ctx @param {AbortSignal} [signal]
 */
const runDecisionJob = async (job, ctx, signal) => {
  const who = job.kind === 'ADJUDICATE' ? 'lead' : 'architect';
  const session = await judgmentSession(job, ctx, signal);
  try {
    let prompt;
    if (who === 'lead') {
      const packetPath = session.file('packet.md', packetMarkdown(job.input));
      const jsonPath = session.file('packet.json', JSON.stringify(job.input, null, 2));
      prompt = adjudicatePrompt({ packetPath, jsonPath });
    } else {
      prompt = architectPrompt({
        requestPath: session.file('request.md', requestMarkdown(job.input, session.dir)),
      });
    }
    let reply = await session.ask(job.agent, prompt);
    let parsed = parseDecision(reply.text, who);
    if (!parsed.ok) {
      reply = await session.ask(
        job.agent,
        decisionRetryPrompt({ problems: parsed.problems }),
        reply.sessionID,
      );
      parsed = parseDecision(reply.text, who);
    }
    if (!parsed.ok) throw new Error(`the ${who} gave no valid decision: ${parsed.problems[0]}`);
    return {
      outcome: 'decided',
      decision: parsed.decision,
      sessionID: reply.sessionID,
      usage: session.usage,
    };
  } finally {
    await session.done();
  }
};

/**
 * Run a leased job.
 * @param {any} job a LeasedJob from the scheduler
 * @param {JobContext} ctx
 * @param {AbortSignal} [signal] aborted with reason 'deadline', 'lost' or 'stopped'
 */
export const runJob = (job, ctx, signal) => {
  if (WRITE.has(job.kind)) return runWriteJob(job, ctx, signal);
  if (job.kind === 'PLAN_EPIC') return runPlanEpicJob(job, ctx, signal);
  if (job.kind === 'ADJUDICATE' || job.kind === 'ARCHITECT_DECISION')
    return runDecisionJob(job, ctx, signal);
  return runReviewJob(job, ctx, signal);
};
````

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/judgment-jobs.test.mjs tests/swarm/jobs.test.mjs`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/node/prompts.js swarm/node/jobs.js tests/swarm/judgment-jobs.test.mjs
git commit -m "feat(swarm): run epic planning, adjudication and architect jobs on the node"
```

---

### Task 9: Sidebar panel

**Files:**
- Create: `swarm/panel.js`
- Modify: `core/panel.js`
- Modify: `.opencode/tui/superagent-tui.js`
- Test: `tests/swarm/panel.test.mjs`

**Interfaces:**
- Consumes: the shape of `scheduler.status()` runs (Task 6). `swarm/panel.js` uses only `node:fs` and `node:path`, so the TUI can import it; `core/panel.js` stays host-neutral and only receives rows.
- Produces:
  - From `swarm/panel.js`: `PANEL_FILE` (`panel.json`), `panelSnapshot(run, at)`, `writePanelSnapshot(swarmDir, snapshot)` (writes only when the content changed; returns whether it wrote), `panelSnapshotPath(projectDir)`, `readPanelSnapshot(projectDir, now?)` (null when missing, unreadable, or the run finished more than `FINISHED_VISIBLE_MS`, 24 h, ago), `swarmPanelRows(snap)`.
  - `core/panel.js`: the panel takes an optional `swarm` prop (rows from `swarmPanelRows`) and shows a **Swarm** section before **Main** when it has rows.
  - The TUI polls `.swarm/panel.json` by mtime on the same timer as the board snapshot and passes `swarmPanelRows(snapshot)` to the panel.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/panel.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  panelSnapshot,
  writePanelSnapshot,
  readPanelSnapshot,
  swarmPanelRows,
  FINISHED_VISIBLE_MS,
} from '../../swarm/panel.js';
import { renderPanel } from '../../core/panel.js';
import { tmpDir } from './helpers/git-fixture.mjs';

const RUN = {
  id: 'shop-1a2b3c',
  status: 'EXECUTING',
  reason: null,
  spent_micros: 1_250_000,
  spent_tokens: 42_000,
  budget: { usd: 20, tokens: null },
  tasks: [
    { status: 'MERGED' },
    { status: 'MERGED' },
    { status: 'IMPLEMENTING' },
    { status: 'ESCALATED' },
    { status: 'CANCELLED' },
  ],
  epics: [
    { slug: 'core', status: 'INTEGRATED', merged: 2, total: 2 },
    { slug: 'api', status: 'EXECUTING', merged: 0, total: 2 },
    { slug: 'cli', status: 'PLANNING', merged: 0, total: 0 },
  ],
  leased: [{ id: 'j1' }],
  rulings: [{}],
};

test('panelSnapshot summarises the latest run', () => {
  const snap = panelSnapshot(RUN, 5);
  assert.deepEqual(
    { ...snap, epics: snap.epics.length },
    {
      version: 1,
      at: 5,
      id: 'shop-1a2b3c',
      status: 'EXECUTING',
      reason: null,
      merged: 2,
      total: 4,
      escalated: 1,
      running: 1,
      spentUsd: 1.25,
      budgetUsd: 20,
      spentTokens: 42_000,
      budgetTokens: null,
      rulings: 1,
      epics: 3,
    },
  );
  assert.equal(panelSnapshot(undefined, 1), null);
});

test('the snapshot file is rewritten only when the run changes', () => {
  const dir = tmpDir('swarm-panel');
  const swarmDir = path.join(dir, '.swarm');
  fs.mkdirSync(swarmDir);
  assert.equal(writePanelSnapshot(swarmDir, panelSnapshot(RUN, 1)), true);
  assert.equal(writePanelSnapshot(swarmDir, panelSnapshot(RUN, 2)), false, 'only the time moved');
  assert.equal(writePanelSnapshot(swarmDir, panelSnapshot({ ...RUN, status: 'PAUSED' }, 3)), true);
  assert.equal(readPanelSnapshot(dir, 10).status, 'PAUSED');
  assert.equal(readPanelSnapshot(tmpDir('swarm-none')), null);
});

test('a run that finished long ago leaves the panel', () => {
  const dir = tmpDir('swarm-panel-old');
  fs.mkdirSync(path.join(dir, '.swarm'));
  writePanelSnapshot(path.join(dir, '.swarm'), panelSnapshot({ ...RUN, status: 'DONE' }, 1_000));
  assert.equal(readPanelSnapshot(dir, 2_000).status, 'DONE');
  assert.equal(readPanelSnapshot(dir, 1_000 + FINISHED_VISIBLE_MS + 1), null);
});

test('swarmPanelRows lists the run, its epics and its spend', () => {
  const rows = swarmPanelRows(panelSnapshot(RUN, 1));
  assert.deepEqual(rows.header, { title: 'Swarm', right: '2/4', done: 2, total: 4 });
  assert.deepEqual(rows.rows, [
    { left: 'shop-1a2b3c', right: 'EXECUTING', tone: 'warning' },
    { left: 'core', right: '2/2 integrated' },
    { left: 'api', right: '0/2 executing' },
    { left: 'cli', right: 'planning' },
    { left: '1 running · 1 ruling', right: '$1.25/$20' },
  ]);
  const flat = swarmPanelRows(
    panelSnapshot(
      {
        ...RUN,
        status: 'PAUSED',
        reason: 'budget: spent $20.00 of $20.00',
        epics: [{ slug: 'main', status: 'EXECUTING', merged: 2, total: 4 }],
        budget: { usd: null, tokens: 50_000 },
        leased: [],
        rulings: [],
      },
      1,
    ),
  );
  assert.deepEqual(flat.rows, [
    { left: 'shop-1a2b3c', right: 'PAUSED', tone: 'warning' },
    { left: '⚠ budget: spent $20.00 of $20.00', tone: 'warning' },
    { left: '', right: '$1.25 · 42k/50k tok' },
  ]);
  assert.equal(swarmPanelRows(null), null);
});

const factory = () => ({
  box: (props, children = []) => ({ tag: 'box', props, children }),
  text: (props, children = []) => ({ tag: 'text', props, children }),
});
const texts = (node, out = []) => {
  if (node?.tag === 'text') for (const c of node.children) if (typeof c === 'string') out.push(c);
  for (const c of node?.children ?? []) if (typeof c === 'object') texts(c, out);
  return out;
};

test('the sidebar panel shows a Swarm section only when there is a run', () => {
  const theme = { text: 't', textMuted: 'm', accent: 'a', success: 's', warning: 'w' };
  const without = texts(renderPanel({ theme, now: 1 }, factory()));
  assert.ok(!without.includes('Swarm'));
  const withRun = texts(
    renderPanel({ theme, now: 1, swarm: swarmPanelRows(panelSnapshot(RUN, 1)) }, factory()),
  );
  const at = withRun.indexOf('Swarm');
  assert.ok(at >= 0, JSON.stringify(withRun));
  assert.ok(at < withRun.indexOf('Subagents'), 'the Swarm section comes before Subagents');
  for (const want of ['shop-1a2b3c', 'EXECUTING', 'api', '0/2 executing', '$1.25/$20']) {
    assert.ok(withRun.includes(want), `missing ${want}`);
  }
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/panel.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `swarm/panel.js`.

- [ ] **Step 3: Implement**

Create `swarm/panel.js`:

```js
// @ts-check
/**
 * The Swarm section of the sidebar panel. The broker writes a small summary
 * of its latest run to `.swarm/panel.json` whenever something changes; the
 * TUI polls that file, the same bridge superagent's panel uses for its
 * board, so the panel never talks to the broker.
 */
import fs from 'node:fs';
import path from 'node:path';

export const PANEL_FILE = 'panel.json';
export const PANEL_VERSION = 1;
/** A finished run stays on the panel this long. */
export const FINISHED_VISIBLE_MS = 24 * 3600 * 1000;
const FINISHED = ['DONE', 'FAILED', 'CANCELLED'];

/**
 * The panel's view of one run from the broker's status.
 * @param {any} run a run from `scheduler.status()`
 * @param {number} at
 */
export const panelSnapshot = (run, at) => {
  if (!run) return null;
  const tasks = run.tasks.filter((/** @type {any} */ t) => t.status !== 'CANCELLED');
  return {
    version: PANEL_VERSION,
    at,
    id: run.id,
    status: run.status,
    reason: run.reason ?? null,
    merged: tasks.filter((/** @type {any} */ t) => t.status === 'MERGED').length,
    total: tasks.length,
    escalated: tasks.filter((/** @type {any} */ t) => t.status === 'ESCALATED').length,
    running: run.leased.length,
    spentUsd: run.spent_micros / 1e6,
    budgetUsd: run.budget?.usd ?? null,
    spentTokens: run.spent_tokens,
    budgetTokens: run.budget?.tokens ?? null,
    rulings: run.rulings?.length ?? 0,
    epics: run.epics.map((/** @type {any} */ e) => ({
      slug: e.slug,
      status: e.status,
      merged: e.merged ?? 0,
      total: e.total ?? 0,
    })),
  };
};

/** Write the snapshot if it changed (ignoring `at`); never throws. @param {string} swarmDir @param {any} snapshot */
export const writePanelSnapshot = (swarmDir, snapshot) => {
  try {
    const file = path.join(swarmDir, PANEL_FILE);
    const strip = (/** @type {any} */ s) => JSON.stringify({ ...s, at: 0 });
    if (fs.existsSync(file)) {
      const old = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (strip(old) === strip(snapshot)) return false;
    }
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(snapshot));
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
};

/** Path the TUI polls for changes. @param {string} projectDir */
export const panelSnapshotPath = (projectDir) => path.join(projectDir, '.swarm', PANEL_FILE);

/**
 * The snapshot for a project directory, or null when there is none, it is
 * unreadable, from another version, or a run that finished long ago.
 * @param {string} projectDir @param {number} [now]
 */
export const readPanelSnapshot = (projectDir, now = Date.now()) => {
  try {
    const snap = JSON.parse(fs.readFileSync(panelSnapshotPath(projectDir), 'utf8'));
    if (snap?.version !== PANEL_VERSION) return null;
    if (FINISHED.includes(snap.status) && now - snap.at > FINISHED_VISIBLE_MS) return null;
    return snap;
  } catch {
    return null;
  }
};

/** @param {number} usd */
const money = (usd) => `$${usd < 10 ? usd.toFixed(2) : usd.toFixed(0)}`;

/**
 * The section's rows as plain data, so `core/panel.js` only lays them out.
 * `tone` names a theme colour.
 * @param {any} snap
 * @returns {{ header: { title: string, right: string, done: number, total: number }, rows: { left: string, right?: string, tone?: string }[] } | null}
 */
export const swarmPanelRows = (snap) => {
  if (!snap) return null;
  /** @type {{ left: string, right?: string, tone?: string }[]} */
  const rows = [];
  const statusTone =
    snap.status === 'PAUSED' || snap.escalated
      ? 'warning'
      : snap.status === 'DONE'
        ? 'success'
        : 'text';
  rows.push({ left: snap.id, right: snap.status, tone: statusTone });
  if (snap.reason) rows.push({ left: `⚠ ${snap.reason}`, tone: 'warning' });
  if (snap.epics.length > 1 || (snap.epics[0] && snap.epics[0].slug !== 'main')) {
    for (const e of snap.epics) {
      const progress = e.total ? `${e.merged}/${e.total} ` : '';
      rows.push({ left: e.slug, right: `${progress}${e.status.toLowerCase()}` });
    }
  }
  const spend = [];
  if (snap.budgetUsd !== null) spend.push(`${money(snap.spentUsd)}/${money(snap.budgetUsd)}`);
  else if (snap.spentUsd > 0) spend.push(money(snap.spentUsd));
  if (snap.budgetTokens !== null) {
    spend.push(
      `${Math.round(snap.spentTokens / 1000)}k/${Math.round(snap.budgetTokens / 1000)}k tok`,
    );
  }
  const extra = [
    snap.running ? `${snap.running} running` : '',
    snap.rulings ? `${snap.rulings} ruling${snap.rulings === 1 ? '' : 's'}` : '',
  ].filter(Boolean);
  if (extra.length || spend.length) {
    rows.push({ left: extra.join(' · '), right: spend.join(' · ') });
  }
  return {
    header: {
      title: 'Swarm',
      right: `${snap.merged}/${snap.total}`,
      done: snap.merged,
      total: snap.total,
    },
    rows,
  };
};
```

Edit `core/panel.js`:

1. Replace:

   ```js
       main = null,
       plan = null,
       now = Date.now(),
       theme = {},
   ```

   with:

   ```js
       main = null,
       plan = null,
       swarm = null,
       now = Date.now(),
       theme = {},
   ```

2. Replace:

   ```js
       out.push(muted(fit(plan.name ?? '', width)));
       if (plan.current) out.push(line(`▸ ${fit(plan.current, objectiveMax)}`, theme.text));
     }
   ```

   with:

   ```js
       out.push(muted(fit(plan.name ?? '', width)));
       if (plan.current) out.push(line(`▸ ${fit(plan.current, objectiveMax)}`, theme.text));
     }

     // Swarm: the latest superswarm run in this project, from the broker's
     // `.swarm/panel.json` (rows prepared by swarm/panel.js). Absent outside a swarm.
     if (swarm?.header) {
       const { header: sh, rows: swarmRows } = swarm;
       section(sh.title, sh.right, {}, sh.total ? { done: sh.done, total: sh.total } : null);
       for (const row of swarmRows) {
         const tone = theme[row.tone ?? 'textMuted'] ?? theme.textMuted;
         out.push(row.right ? pair(row.left, row.right, tone) : line(fit(row.left, width), tone));
       }
     }
   ```

Edit `.opencode/tui/superagent-tui.js`:

1. Replace:

   ```js
   import { renderPanel, panelTheme, MAX_AGENT_ROWS, MAX_DISPATCH_ROWS } from '../lib/tui-panel.js';
   import { snapshotPath, readSnapshot, sessionRecords, readVersion } from '../lib/tui-snapshot.js';
   import {
     sessionData,
   ```

   with:

   ```js
   import { renderPanel, panelTheme, MAX_AGENT_ROWS, MAX_DISPATCH_ROWS } from '../lib/tui-panel.js';
   import { snapshotPath, readSnapshot, sessionRecords, readVersion } from '../lib/tui-snapshot.js';
   import { panelSnapshotPath, readPanelSnapshot, swarmPanelRows } from '../../swarm/panel.js';
   import {
     sessionData,
   ```

2. Replace:

   ```js
     let snapshot = stamp > 0 ? readSnapshot(file) : null;

     const [tick, setTick] = createSignal(0);
     const bump = () => setTick((n) => n + 1);
   ```

   with:

   ```js
     let snapshot = stamp > 0 ? readSnapshot(file) : null;

     // The swarm's own snapshot, written by this project's broker.
     const swarmFile = panelSnapshotPath(directory);
     let swarmStamp = mtimeOf(swarmFile);
     let swarm = swarmStamp > 0 ? readPanelSnapshot(directory) : null;

     const [tick, setTick] = createSignal(0);
     const bump = () => setTick((n) => n + 1);
   ```

3. Replace:

   ```js
           main,
           plan,
           now: Date.now(),
           snapshotState: dispatchState({ hasFile: stamp > 0, snapshot, panelVersion: version }),
   ```

   with:

   ```js
           main,
           plan,
           swarm: swarmPanelRows(swarm),
           now: Date.now(),
           snapshotState: dispatchState({ hasFile: stamp > 0, snapshot, panelVersion: version }),
   ```

4. Replace:

   ```js
       const mtime = mtimeOf(file);
       const nextConfig = settingsStamp();
       if (mtime === stamp && nextConfig === configStamp) {
         if (active) bump();
   ```

   with:

   ```js
       const mtime = mtimeOf(file);
       const nextConfig = settingsStamp();
       const nextSwarm = mtimeOf(swarmFile);
       if (nextSwarm !== swarmStamp) {
         swarmStamp = nextSwarm;
         swarm = nextSwarm > 0 ? readPanelSnapshot(directory) : null;
         bump();
       }
       if (mtime === stamp && nextConfig === configStamp) {
         if (active) bump();
   ```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/panel.test.mjs && bash tests/opencode/run-tests.sh`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/panel.js core/panel.js .opencode/tui/superagent-tui.js tests/swarm/panel.test.mjs
git commit -m "feat(swarm): show the latest run in the OpenCode sidebar"
```

---

### Task 10: Broker, HTTP, CLI and end-to-end tests

**Files:**
- Modify: `swarm/broker/broker.js` (whole file)
- Modify: `swarm/broker/http.js`
- Modify: `swarm/cli-main.js`
- Modify: `swarm/render.js` (whole file)
- Modify: `.opencode/lib/swarm-command.js`
- Modify: `tests/swarm/helpers/cli-env.mjs` (a `files` option)
- Modify: `tests/swarm/helpers/fake-runner-module.mjs` (whole file: the lead's plan, decisions, and `FAKE: block`)
- Test: `tests/swarm/e2e-hierarchy.test.mjs`

**Interfaces:**
- Consumes: everything from Tasks 1–9.
- Produces:
  - `createBroker` gains:
    - `startRun({ planPath, budget? })`: reads a run plan (each epic's `**Plan:**` file is read and parsed too) or a flat plan, commits the contracts on the base with `commitFiles`, and starts the run. `budget` defaults to `swarm.budget`; run options come from `swarm.adjudicate` and `swarm.maxAdjudications`. Returns `{ runId, branch, epics, tasks, warnings }` (`epics` and `tasks` are counts; an epic the lead still has to plan adds no tasks yet).
    - `resume(run, { addUsd?, addTokens? })`.
    - `stack(run)` → `{ runId, status, base, layers: { branch, slug, title, sha }[] }`: one `swarm-stack/<run>/<NN>-<slug>` branch per integrated epic, in integration order, skipping an epic whose merge didn't move the run branch. Throws while nothing is integrated.
    - After each tick it writes `.swarm/panel.json` for the latest run (Task 9).
  - HTTP: `POST /api/runs { planPath, budget? }`, `POST /api/runs/:run/resume { addUsd?, addTokens? }`, `POST /api/runs/:run/stack`.
  - CLI: `start <plan> [--budget-usd N] [--budget-tokens N]`, `resume [run] [--budget-usd +N] [--budget-tokens +N]`, `rulings [run]`, `stack [run]`. `/swarm` allows `rulings` and `stack`.
  - `swarm/render.js`: `renderStatus` groups tasks by epic and shows spend against budget; new `renderRulings(run)` and `renderStack(stack)`.
  - The fake runner (tests only): the lead (`oracle`) plans an epic as two tasks inside its first write path, and answers an escalation with a `revise_task` decision that drops the brief's `FAKE:` lines; plan-reviewer and reviewers approve; an implementer whose brief has a `FAKE: block` line reports `BLOCKED`.

The end-to-end tests are this phase's exit criteria: a three-epic run plan
with a contract finishes as three stacked branches; a forced escalation is
ruled on by the lead and the ruling is recorded; a budget cap pauses the
run until a human raises it.

- [ ] **Step 1: Write the failing test**

Edit `tests/swarm/helpers/cli-env.mjs`:

1. Replace:

   ```js
   export const FAKE_RUNNER = path.join(here, 'fake-runner-module.mjs');

   /** @param {{ plan: string, swarm?: object, env?: object }} o */
   export const cliRepo = async ({ plan, swarm = {}, env = {} }) => {
     const repo = await makeRepo();
     writeFile(repo, 'docs/plan.md', plan);
     writeFile(
       repo,
   ```

   with:

   ```js
   export const FAKE_RUNNER = path.join(here, 'fake-runner-module.mjs');

   /** @param {{ plan: string, swarm?: object, env?: object, files?: Record<string, string> }} o */
   export const cliRepo = async ({ plan, swarm = {}, env = {}, files = {} }) => {
     const repo = await makeRepo();
     writeFile(repo, 'docs/plan.md', plan);
     for (const [rel, text] of Object.entries(files)) writeFile(repo, rel, text);
     writeFile(
       repo,
   ```

Replace the whole of `tests/swarm/helpers/fake-runner-module.mjs` with:

```js
/**
 * A runner module for end-to-end tests (`swarm.runner` points here).
 * Implementers create each `- Create: \`path\`` file from their brief and
 * commit; a brief line `FAKE: stray-once` makes the first attempt also
 * write `stray.txt`, which the gate retry then removes, and `FAKE: block`
 * makes the implementer report BLOCKED. The lead (oracle) plans an epic as
 * two tasks inside its first write path, and rules on an escalation by
 * dropping the brief's FAKE lines. Reviewers approve.
 * FAKE_RUNNER_DELAY_MS slows each turn; FAKE_RUNNER_LOG gets one JSON line
 * per turn start and end.
 */
import fs from 'node:fs';
import path from 'node:path';
import { git } from '../../../swarm/git.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const record = (event) => {
  if (process.env.FAKE_RUNNER_LOG) {
    fs.appendFileSync(
      process.env.FAKE_RUNNER_LOG,
      `${JSON.stringify({ t: Date.now(), ...event })}\n`,
    );
  }
};

const commitAll = async (dir, message) => {
  await git(dir, ['add', '-A', '--', '.', ':!.superagent']);
  await git(dir, ['commit', '-q', '--allow-empty', '-m', message]);
};

/** @param {string} prompt */
const briefOf = (prompt) => {
  const briefPath = prompt.match(/brief(?: first)?: (\S+?\.md)/)?.[1];
  return briefPath && fs.existsSync(briefPath) ? fs.readFileSync(briefPath, 'utf8') : '';
};

/** Two tasks inside the epic's first write path, the second after the first. */
const leadPlan = (prompt) => {
  const epic = fs.readFileSync(prompt.match(/run: (\S+epic\.md)/)[1], 'utf8');
  const slug = epic.match(/^# Epic ([^:]+):/m)[1];
  const glob = epic.match(/## Paths this epic may write\n\n- `([^`]+)`/)[1];
  const dir = glob.replace(/\/?\*\*.*$/, '');
  const file = (name) => (dir ? `${dir}/${name}` : name);
  return [
    'The plan.',
    '<<<SWARM-PLAN',
    `# ${slug} plan`,
    '',
    '## Task Order & Dependencies',
    '',
    '| Task | Agent | Depends on |',
    '|---|---|---|',
    '| 1 | implementer | — |',
    '| 2 | implementer | 1 |',
    '',
    `### Task 1: ${slug} first`,
    '',
    `- Create: \`${file('first.js')}\``,
    '',
    `### Task 2: ${slug} second`,
    '',
    `- Create: \`${file('second.js')}\``,
    'SWARM-PLAN>>>',
  ].join('\n');
};

export const createRunner = () => {
  let sessions = 0;
  return {
    run: async ({ agent, directory, prompt, sessionID, signal }) => {
      const id = sessionID ?? `ses_e2e_${++sessions}`;
      const n = Number(prompt.match(/task (\d+)/)?.[1] ?? 0);
      record({ event: 'start', agent, n, directory });
      await sleep(Number(process.env.FAKE_RUNNER_DELAY_MS ?? 0));
      if (signal?.aborted) throw new Error('aborted');
      let text;
      if (agent.includes('oracle') && prompt.includes('<<<SWARM-PLAN')) {
        text = leadPlan(prompt);
      } else if (agent.includes('oracle') && prompt.includes('escalation packet')) {
        const packet = JSON.parse(fs.readFileSync(prompt.match(/as JSON: (\S+\.json)/)[1], 'utf8'));
        const brief = packet.brief.replace(/^FAKE: .*\n?/gm, '');
        text = `Dropping the marker.\n<<<SWARM-DECISION\n${JSON.stringify({
          decision: 'revise_task',
          brief,
          ruling: 'the brief told the implementer to stop; the revised brief does not',
        })}\nSWARM-DECISION>>>`;
      } else if (agent.includes('implementer') && /^FAKE: block$/m.test(briefOf(prompt))) {
        const reportPath = prompt.match(/full report to (\S+?\.md)/)?.[1];
        if (reportPath)
          fs.writeFileSync(reportPath, '**Status:** BLOCKED\nThe brief says to stop.\n');
        text = '**Status:** BLOCKED';
      } else if (agent.includes('implementer')) {
        const stray = prompt.match(/outside this task's Files: (\S+)/g);
        if (stray) {
          for (const line of stray) {
            fs.rmSync(path.join(directory, line.split(': ')[1]), { force: true });
          }
          await commitAll(directory, 'remove stray files');
        } else {
          const briefPath = prompt.match(/brief(?: first)?: (\S+?\.md)/)?.[1];
          const brief = briefPath ? fs.readFileSync(briefPath, 'utf8') : '';
          for (const [, rel] of brief.matchAll(/^- Create: `([^`]+)`/gm)) {
            const file = path.join(directory, rel);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.appendFileSync(file, `// written for task ${n}\n`);
          }
          const scratch = path.dirname(briefPath ?? directory);
          const marker = path.join(scratch, 'stray-done');
          if (/^FAKE: stray-once$/m.test(brief) && !fs.existsSync(marker)) {
            fs.writeFileSync(path.join(directory, 'stray.txt'), 'oops\n');
            fs.writeFileSync(marker, '');
          }
          await commitAll(directory, `task ${n}`);
        }
        const reportPath = prompt.match(/full report to (\S+?\.md)/)?.[1];
        if (reportPath) fs.writeFileSync(reportPath, `**Status:** DONE\nTask ${n} done.\n`);
        text = '**Status:** DONE';
      } else {
        text = 'Checked.\nSWARM-VERDICT: approve';
      }
      record({ event: 'end', agent, n });
      return {
        sessionID: id,
        text,
        outcome: 'succeeded',
        costUsd: 0.001,
        inputTokens: 1,
        outputTokens: 1,
        model: 'fake/e2e',
      };
    },
    interrupt: async () => {},
  };
};
```

Create `tests/swarm/e2e-hierarchy.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openStore } from '../../swarm/store.js';
import { gitOut } from '../../swarm/git.js';
import { cliRepo } from './helpers/cli-env.mjs';

const RUN_PLAN = `# Shop Run Plan

## Contracts

### Contract: \`src/contract.js\`

\`\`\`js
export const VERSION = 1;
\`\`\`

## Epics

### Epic core: Core

**Depends on:** —
**Writes:** \`src/core/**\`

The core model.

### Epic api: API

**Depends on:** core
**Writes:** \`src/api/**\`

The API on top of the core.

### Epic cli: CLI

**Depends on:** —
**Writes:** \`src/cli/**\`
**Plan:** \`docs/cli-plan.md\`

A command line.
`;

const CLI_PLAN = `# CLI plan

### Task 1: Entry point

- Create: \`src/cli/main.js\`
`;

const read = (repo, fn) => {
  const store = openStore(path.join(repo, '.swarm', 'swarm.db'));
  try {
    return fn(store);
  } finally {
    store.close();
  }
};

test('a three-epic run plan with a contract finishes as three stacked branches', async (t) => {
  const { repo, cli } = await cliRepo({
    plan: RUN_PLAN,
    files: { 'docs/cli-plan.md': CLI_PLAN },
    swarm: { verify: 'test -f src/contract.js' },
  });
  t.after(() => cli(['stop']));
  const start = await cli(['start', 'docs/plan.md']);
  assert.equal(start.code, 0, start.stderr);
  assert.match(start.stdout, /3 epics, 1 tasks planned so far, 1 contract\(s\)/);
  const wait = await cli(['wait', '--timeout', '120']);
  assert.equal(wait.code, 0, wait.stdout + wait.stderr);
  assert.match(wait.stdout, /epic core: INTEGRATED 2\/2/);
  assert.match(wait.stdout, /stacked PRs: superswarm stack/);

  const facts = read(repo, (store) => ({
    epics: store.all('SELECT * FROM epics ORDER BY integrated_at'),
    planned: store
      .all(
        "SELECT e.slug FROM events v JOIN epics e ON e.id = v.entity_id WHERE v.type = 'PLANNED'",
      )
      .map((r) => r.slug)
      .sort(),
    contractTasks: store.all("SELECT * FROM tasks WHERE write_globs LIKE '%contract%'").length,
  }));
  assert.deepEqual(facts.planned, ['api', 'core'], 'the lead planned the two epics without a plan');
  assert.equal(facts.contractTasks, 0);
  const bySlug = Object.fromEntries(facts.epics.map((e) => [e.slug, e]));
  assert.equal(bySlug.api.fork_sha, bySlug.core.run_sha, 'api forked once core was integrated');
  assert.equal(facts.epics.at(-1).slug, 'api');

  const stack = await cli(['stack', '--json']);
  assert.equal(stack.code, 0, stack.stderr);
  const { layers, base } = JSON.parse(stack.stdout);
  assert.equal(base, 'main');
  assert.deepEqual(
    layers.map((l) => l.branch),
    facts.epics.map((e, i) => `swarm-stack/${JSON.parse(stack.stdout).runId}/0${i + 1}-${e.slug}`),
  );
  const expected = {
    core: ['src/core/first.js', 'src/core/second.js'],
    api: ['src/api/first.js', 'src/api/second.js'],
    cli: ['src/cli/main.js'],
  };
  let below = 'main';
  for (const [i, layer] of layers.entries()) {
    assert.equal(await gitOut(repo, ['rev-parse', `refs/heads/${layer.branch}`]), layer.sha);
    const changed = (await gitOut(repo, ['diff', '--name-only', below, layer.branch]))
      .split('\n')
      .sort();
    const want = [...expected[layer.slug], ...(i === 0 ? ['src/contract.js'] : [])].sort();
    assert.deepEqual(changed, want, `layer ${layer.branch} holds exactly its epic`);
    below = layer.branch;
  }
  const top = layers.at(-1).branch;
  assert.equal(await gitOut(repo, ['show', `${top}:src/contract.js`]), 'export const VERSION = 1;');
  const runTip = await gitOut(repo, [
    'rev-parse',
    `refs/heads/swarm/${JSON.parse(stack.stdout).runId}`,
  ]);
  assert.equal(layers.at(-1).sha, runTip, 'the top of the stack is the run branch');
  const panel = JSON.parse(fs.readFileSync(path.join(repo, '.swarm', 'panel.json'), 'utf8'));
  assert.equal(panel.status, 'DONE');
  assert.deepEqual(panel.epics.map((e) => e.slug).sort(), ['api', 'cli', 'core']);
});

const FLAT = (extra) => `# Flat Plan

### Task 1: One

- Create: \`src/one.js\`

### Task 2: Two

- Create: \`src/two.js\`
${extra}

### Task 3: Three

- Create: \`src/three.js\`
`;

test('a forced escalation is ruled on by the lead and the ruling is recorded', async (t) => {
  const { repo, cli } = await cliRepo({ plan: FLAT('\nFAKE: block\n') });
  t.after(() => cli(['stop']));
  assert.equal((await cli(['start', 'docs/plan.md'])).code, 0);
  const wait = await cli(['wait', '--timeout', '120']);
  assert.equal(wait.code, 0, wait.stdout + wait.stderr);
  assert.match(wait.stdout, /1 ruling\(s\)/);
  const rulings = await cli(['rulings']);
  assert.equal(rulings.code, 0);
  assert.match(rulings.stdout, /lead revise_task \(task 2, epic main\)/);
  assert.match(rulings.stdout, /ruling: the brief told the implementer to stop/);
  assert.match(rulings.stdout, /after: the implementer is blocked/);
  const task = read(repo, (store) => store.get('SELECT * FROM tasks WHERE n = 2'));
  assert.equal(task.status, 'MERGED');
  assert.equal(task.adjudications, 1);
  assert.doesNotMatch(task.brief, /FAKE: block/);
});

test('a budget cap pauses the run until a human raises it', async (t) => {
  const { repo, cli } = await cliRepo({ plan: FLAT(''), swarm: { maxAgentJobs: 1 } });
  t.after(() => cli(['stop']));
  const start = await cli(['start', 'docs/plan.md', '--budget-usd', '0.004']);
  assert.equal(start.code, 0, start.stderr);
  const paused = await cli(['wait', '--timeout', '120']);
  assert.equal(paused.code, 1);
  assert.match(paused.stdout, /PAUSED — \d\/3 merged · \$0\.00[45]0 of \$0\.0040/);
  assert.match(paused.stdout, /budget: spent \$0\.00[45]0 of \$0\.0040; raise it/);
  const refused = await cli(['resume']);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /over budget/);
  const resumed = await cli(['resume', '--budget-usd', '+1']);
  assert.equal(resumed.code, 0, resumed.stderr);
  const done = await cli(['wait', '--timeout', '120']);
  assert.equal(done.code, 0, done.stdout + done.stderr);
  const events = read(repo, (store) =>
    store.all("SELECT type FROM events WHERE type LIKE 'BUDGET_%' ORDER BY seq").map((e) => e.type),
  );
  assert.deepEqual(events, ['BUDGET_WARNING', 'BUDGET_EXHAUSTED', 'BUDGET_RAISED']);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/e2e-hierarchy.test.mjs`
Expected: FAIL. `start` reads the run plan as a flat plan with no tasks, and `stack`, `rulings` and the budget flags don't exist.

- [ ] **Step 3: Implement**

Replace the whole of `swarm/broker/broker.js` with:

```js
// @ts-check
/**
 * The broker: owns the blackboard, the scheduler, the merge queue and the
 * built-in local node, for one repository. `swarm/cli.js broker` runs one
 * per repository; everything else talks to it over loopback HTTP.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, gitOut } from '../git.js';
import { openStore } from '../store.js';
import { parsePlan } from '../plan.js';
import { isRunPlan, parseRunPlan, flatRunPlan, checkEpicPlan } from '../run-plan.js';
import { panelSnapshot, writePanelSnapshot } from '../panel.js';
import { createScheduler, newRunId, LOCAL_NODE_ID } from '../scheduler.js';
import { applyJobResult, retryEntity } from '../transitions.js';
import {
  ensureExchange,
  fetchBase,
  createRunRefs,
  commitFiles,
  syncBack,
  runBranch,
  stackBranch,
  publishStack,
} from '../exchange.js';
import { createSemaphore } from '../semaphore.js';
import { createLocalClient } from '../client-local.js';
import { createNodeDaemon } from '../node/daemon.js';
import { createWorkspace, repoKeyFor } from '../node/workspace.js';
import { runJob } from '../node/jobs.js';
import { createIntegrator } from './integrator.js';
import { ensureSwarmDir, homeDir, packageVersion } from '../paths.js';

/**
 * Remove `*.lock` files a killed git process left in a repository's
 * metadata. Only safe while nothing else uses the repository: the broker
 * calls it at startup, holding the broker lock.
 * @param {string} gitDir
 */
export const clearStaleGitLocks = (gitDir) => {
  if (!fs.existsSync(gitDir)) return 0;
  let removed = 0;
  /** @param {string} dir @param {number} depth */
  const walk = (dir, depth) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'objects' && depth < 8) walk(full, depth + 1);
      } else if (entry.name.endsWith('.lock')) {
        fs.rmSync(full, { force: true });
        removed += 1;
      }
    }
  };
  walk(gitDir, 0);
  return removed;
};

/**
 * @param {{
 *   repoRoot: string,
 *   settings: any,
 *   runnerFactory: (swarm: any) => { run: (req: any) => Promise<any> },
 *   log?: (msg: string) => void,
 *   now?: () => number,
 *   tickMs?: number,
 *   onIdle?: () => void,
 * }} o
 */
export const createBroker = async ({
  repoRoot,
  settings,
  runnerFactory,
  log = () => {},
  now = Date.now,
  tickMs = 5000,
  onIdle = () => {},
}) => {
  const swarm = settings.swarm;
  const swarmDir = ensureSwarmDir(repoRoot);
  const store = openStore(path.join(swarmDir, 'swarm.db'));
  const scheduler = createScheduler({
    store,
    now,
    leaseMs: swarm.leaseMs,
    deadlinesMin: swarm.deadlines,
    applyResult: applyJobResult,
  });
  const recovered = scheduler.recoverAfterRestart(swarm.restartGraceMs);
  if (recovered.requeued) log(`requeued ${recovered.requeued} job(s) the last broker left running`);

  const exchange = await ensureExchange({ repoRoot, swarmDir });
  const home = homeDir(swarm);
  const workspace = createWorkspace({
    home,
    originUrl: `file://${exchange}`,
    repoKey: repoKeyFor(exchange),
  });
  const stale = clearStaleGitLocks(exchange) + clearStaleGitLocks(workspace.cachePath);
  if (stale) log(`removed ${stale} stale git lock file(s) left by an earlier broker`);
  const setupCacheRoot = path.join(home, 'setup-cache');
  const maxVerify = swarm.maxVerify ?? Math.max(1, Math.floor(os.availableParallelism() / 2));
  const verifySem = createSemaphore(maxVerify);

  /** @type {ReturnType<typeof createNodeDaemon> | null} */
  let daemon = null;

  const integrator = createIntegrator({
    store,
    exchange,
    swarmDir,
    settings: swarm,
    verifySem,
    setupCacheRoot,
    now,
    log,
    onRunBranch: (runId) => syncBack({ repoRoot, exchange, runId }),
    onRunDone: (runId) =>
      log(`run ${runId} is done: branch ${runBranch(runId)} is in your repository`),
  });

  const writePanel = () => {
    const [latestRun] = scheduler.status();
    if (latestRun) writePanelSnapshot(swarmDir, panelSnapshot(latestRun, now()));
  };

  const onChange = () => {
    writePanel();
    daemon?.wake();
    void integrator
      .kick()
      .then(() => {
        writePanel();
        daemon?.wake();
      })
      .catch((error) => log(`merge queue: ${error.message}`));
  };

  const ensureNode = async () => {
    if (daemon) return;
    const runner = runnerFactory(swarm);
    const prefix = settings.agents?.prefix ?? '';
    const ctx = {
      runner,
      workspace,
      settings: swarm,
      verifySem,
      agentName: (/** @type {string} */ key) => `${prefix}${key}`,
      setupCacheRoot,
    };
    daemon = createNodeDaemon({
      client: createLocalClient({ scheduler, onChange }),
      info: {
        id: LOCAL_NODE_ID,
        name: os.hostname(),
        isLocal: true,
        maxAgentJobs: swarm.maxAgentJobs,
        maxVerify,
        versions: { superswarm: packageVersion(), node: process.version },
      },
      maxAgentJobs: swarm.maxAgentJobs,
      heartbeatMs: swarm.heartbeatMs,
      execute: (job, signal) => runJob(job, ctx, signal),
      log,
    });
    await daemon.start();
  };

  const executing = () =>
    store.get("SELECT COUNT(*) AS c FROM runs WHERE status = 'EXECUTING'").c > 0;

  if (store.get("SELECT COUNT(*) AS c FROM runs WHERE status IN ('EXECUTING', 'PAUSED')").c > 0) {
    await ensureNode().catch((error) => log(`local node not started: ${error.message}`));
    onChange();
  }

  let idleSince = now();
  const timer = setInterval(() => {
    try {
      if (scheduler.reap() > 0) onChange();
      else void integrator.kick().catch((error) => log(`merge queue: ${error.message}`));
      writePanel();
      if (executing()) idleSince = now();
      else if (now() - idleSince > swarm.idleExitMinutes * 60_000) onIdle();
    } catch (error) {
      log(`tick: ${/** @type {Error} */ (error).message}`);
    }
  }, tickMs);
  timer.unref?.();

  /**
   * Read a plan: a run plan of epics (with any task plans it names), or a
   * flat plan, which runs as one epic.
   * @param {string} abs
   */
  const readPlan = (abs) => {
    const text = fs.readFileSync(abs, 'utf8');
    if (!isRunPlan(text)) {
      const plan = parsePlan(text);
      return { runPlan: flatRunPlan(plan), epicPlans: { main: plan }, flat: true };
    }
    const runPlan = parseRunPlan(text);
    /** @type {Record<string, import('../plan.js').Plan>} */
    const epicPlans = {};
    const contracts = runPlan.contracts.map((c) => c.path);
    for (const e of runPlan.epics) {
      if (!e.planPath) continue;
      const plan = parsePlan(fs.readFileSync(path.resolve(repoRoot, e.planPath), 'utf8'));
      const problems = checkEpicPlan(plan, { writeGlobs: e.writeGlobs, contracts });
      if (problems.length)
        throw new Error(`epic ${e.slug} (${e.planPath}): ${problems.join('; ')}`);
      epicPlans[e.slug] = plan;
    }
    return { runPlan, epicPlans, flat: false };
  };

  /** @param {{ planPath: string, budget?: { usd?: number | null, tokens?: number | null } }} o */
  const startRun = async ({ planPath, budget = {} }) => {
    const abs = path.resolve(repoRoot, planPath);
    const { runPlan, epicPlans, flat } = readPlan(abs);
    const rel = path.relative(repoRoot, abs);
    await ensureNode();
    /** @type {string[]} */
    const warnings = [];
    if (await gitOut(repoRoot, ['status', '--porcelain', '--untracked-files=no'])) {
      warnings.push(
        'You have uncommitted changes. The run starts from your last commit and does not see them.',
      );
    }
    const runId = newRunId(rel);
    const baseSha = await fetchBase({ exchange, repoRoot, runId });
    const runSha = runPlan.contracts.length
      ? await commitFiles({
          repo: exchange,
          parent: baseSha,
          files: runPlan.contracts,
          message: `superswarm: contracts for ${runId}`,
        })
      : baseSha;
    await createRunRefs({ exchange, runId, baseSha, runSha, epicSlug: flat ? 'main' : null });
    const baseRef =
      (
        await git(repoRoot, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFail: true })
      ).stdout.trim() || null;
    scheduler.createRun({
      runId,
      planPath: rel,
      runPlan,
      epicPlans,
      baseSha,
      runSha,
      baseRef,
      budget: {
        usd: budget.usd ?? swarm.budget?.usd ?? null,
        tokens: budget.tokens ?? swarm.budget?.tokens ?? null,
      },
      options: {
        adjudicate: swarm.adjudicate !== false,
        maxAdjudications: swarm.maxAdjudications ?? 2,
      },
    });
    idleSince = now();
    onChange();
    const tasks = Object.values(epicPlans).reduce((n, p) => n + p.tasks.length, 0);
    log(
      `run ${runId} started from ${baseSha.slice(0, 10)}: ${runPlan.epics.length} epic(s), ${tasks} task(s) planned`,
    );
    return {
      runId,
      branch: runBranch(runId),
      epics: runPlan.epics.length,
      tasks,
      contracts: runPlan.contracts.length,
      warnings,
    };
  };

  /** @param {string} runId */
  const latest = (runId) =>
    runId === 'latest'
      ? store.get('SELECT id FROM runs ORDER BY created_at DESC LIMIT 1')?.id
      : runId;

  return {
    startRun,
    status: () => ({
      runs: scheduler.status(),
      nodes: store.all('SELECT id, name, status, max_agent_jobs, last_seen_at FROM nodes'),
      activeJobs: daemon?.activeCount() ?? 0,
    }),
    /** @param {string} runId */
    pause: (runId) => scheduler.pauseRun(latest(runId)),
    /** @param {string} runId @param {{ addUsd?: number, addTokens?: number }} [raise] */
    resume: async (runId, raise = {}) => {
      await ensureNode();
      const ok = scheduler.resumeRun(latest(runId), raise);
      onChange();
      return ok;
    },
    /** @param {string} runId */
    cancel: (runId) => scheduler.cancelRun(latest(runId)),
    /** @param {string} id a task or epic id */
    retry: async (id) => {
      await ensureNode();
      const r = retryEntity(store, now(), id);
      onChange();
      return r;
    },
    /** Copy the run branch into the repository now, finished or not. @param {string} runId */
    sync: async (runId) => {
      const id = latest(runId);
      await syncBack({ repoRoot, exchange, runId: id });
      return { branch: runBranch(id) };
    },
    /**
     * One branch per integrated epic, in the order they reached the run
     * branch, each at the run-branch commit that merged it: a stack of
     * PRs whose diffs are one epic each. Copied into the repository.
     * @param {string} runId
     */
    stack: async (runId) => {
      const id = latest(runId);
      const run = store.get('SELECT * FROM runs WHERE id = ?', id);
      if (!run) throw new Error(`no run ${runId}`);
      const integrated = store.all(
        `SELECT slug, title, run_sha FROM epics WHERE run_id = ? AND status = 'INTEGRATED'
         ORDER BY integrated_at, id`,
        id,
      );
      if (!integrated.length) throw new Error(`no epic of run ${id} has been integrated yet`);
      /** @type {{ branch: string, slug: string, title: string, sha: string }[]} */
      const layers = [];
      for (const e of integrated) {
        if (layers.at(-1)?.sha === e.run_sha) continue;
        layers.push({
          branch: stackBranch(id, layers.length + 1, e.slug),
          slug: e.slug,
          title: e.title,
          sha: e.run_sha,
        });
      }
      await publishStack({ repoRoot, exchange, runId: id, layers });
      return { runId: id, status: run.status, base: run.base_ref ?? run.base_sha, layers };
    },
    /** Let the merge queue drain (tests). */
    settle: () => integrator.idle(),
    stop: async () => {
      clearInterval(timer);
      await daemon?.stop();
      await integrator.idle();
      store.close();
    },
  };
};
```

Edit `swarm/broker/http.js`:

1. Replace:

   ```js
         'POST',
         /^\/api\/runs$/,
         (_m, body) => broker.startRun({ planPath: String(body.planPath ?? '') }),
       ],
       ['POST', /^\/api\/runs\/([\w.-]+)\/pause$/, (m) => ({ ok: broker.pause(m[1]) })],
       ['POST', /^\/api\/runs\/([\w.-]+)\/resume$/, async (m) => ({ ok: await broker.resume(m[1]) })],
       ['POST', /^\/api\/runs\/([\w.-]+)\/cancel$/, (m) => ({ ok: broker.cancel(m[1]) })],
       ['POST', /^\/api\/runs\/([\w.-]+)\/sync$/, (m) => broker.sync(m[1])],
   ```

   with:

   ```js
         'POST',
         /^\/api\/runs$/,
         (_m, body) =>
           broker.startRun({ planPath: String(body.planPath ?? ''), budget: body.budget ?? {} }),
       ],
       ['POST', /^\/api\/runs\/([\w.-]+)\/pause$/, (m) => ({ ok: broker.pause(m[1]) })],
       [
         'POST',
         /^\/api\/runs\/([\w.-]+)\/resume$/,
         async (m, body) => ({
           ok: await broker.resume(m[1], {
             addUsd: Number(body.addUsd ?? 0),
             addTokens: Number(body.addTokens ?? 0),
           }),
         }),
       ],
       ['POST', /^\/api\/runs\/([\w.-]+)\/stack$/, (m) => broker.stack(m[1])],
       ['POST', /^\/api\/runs\/([\w.-]+)\/cancel$/, (m) => ({ ok: broker.cancel(m[1]) })],
       ['POST', /^\/api\/runs\/([\w.-]+)\/sync$/, (m) => broker.sync(m[1])],
   ```

Edit `swarm/cli-main.js`:

1. Replace:

   ```js
   } from './broker/process.js';
   import { createRunner as createOpenCodeRunner } from './node/runner-opencode.js';
   import { renderStatus } from './render.js';
   import { runDoctor } from './doctor.js';
   import { packageVersion } from './paths.js';

   const CLI_PATH = fileURLToPath(new URL('./cli.js', import.meta.url));
   const USAGE = `  superswarm start <plan.md>    start a run (starts the broker if needed)
     superswarm status [--json] [--all]
     superswarm wait [run] [--timeout <s>]
     superswarm pause|resume|cancel|sync [run]   (run defaults to the latest)
     superswarm retry <task-or-epic-id>
     superswarm stop               stop this repository's broker
   ```

   with:

   ```js
   } from './broker/process.js';
   import { createRunner as createOpenCodeRunner } from './node/runner-opencode.js';
   import { renderStatus, renderRulings, renderStack } from './render.js';
   import { runDoctor } from './doctor.js';
   import { packageVersion } from './paths.js';

   const CLI_PATH = fileURLToPath(new URL('./cli.js', import.meta.url));
   const USAGE = `  superswarm start <plan.md> [--budget-usd N] [--budget-tokens N]
                                   start a run (starts the broker if needed)
     superswarm status [--json] [--all]
     superswarm wait [run] [--timeout <s>]
     superswarm pause|cancel|sync [run]   (run defaults to the latest)
     superswarm resume [run] [--budget-usd +N] [--budget-tokens +N]
     superswarm rulings [run]      what the lead and the architect decided
     superswarm stack [run]        one branch per integrated epic, for stacked PRs
     superswarm retry <task-or-epic-id>
     superswarm stop               stop this repository's broker
   ```

2. Replace:

   ```js
         const key = a.slice(2);
         const next = argv[i + 1];
         if (['repo', 'timeout'].includes(key) && next !== undefined) {
           flags[key] = next;
           i += 1;
   ```

   with:

   ```js
         const key = a.slice(2);
         const next = argv[i + 1];
         if (['repo', 'timeout', 'budget-usd', 'budget-tokens'].includes(key) && next !== undefined) {
           flags[key] = next;
           i += 1;
   ```

3. Replace:

   ```js
     }
     return { positional, flags };
   };
   ```

   with:

   ```js
     }
     return { positional, flags };
   };

   /**
    * A non-negative number from a flag, `+N` allowed; undefined when absent.
    * @param {string | boolean | undefined} value @param {string} name
    */
   const amount = (value, name) => {
     if (value === undefined) return undefined;
     const n = Number(String(value).replace(/^\+/, ''));
     if (typeof value !== 'string' || !Number.isFinite(n) || n < 0) {
       throw new Error(`--${name} needs a number, e.g. --${name} 20`);
     }
     return n;
   };
   ```

4. Replace:

   ```js
         if (!rest[0]) throw new Error('usage: superswarm start <plan.md>');
         const planPath = path.relative(repoRoot, path.resolve(process.cwd(), rest[0]));
         const r = await callBroker(await broker(), 'POST', '/api/runs', { planPath });
         for (const w of r.warnings) console.log(`warning: ${w}`);
         console.log(
           `started run ${r.runId}: ${r.tasks} tasks. The result lands on branch ${r.branch}.`,
         );
         console.log('Follow it with: superswarm status');
         return 0;
   ```

   with:

   ```js
         if (!rest[0]) throw new Error('usage: superswarm start <plan.md>');
         const planPath = path.relative(repoRoot, path.resolve(process.cwd(), rest[0]));
         const budget = {
           usd: amount(flags['budget-usd'], 'budget-usd'),
           tokens: amount(flags['budget-tokens'], 'budget-tokens'),
         };
         const r = await callBroker(await broker(), 'POST', '/api/runs', { planPath, budget });
         for (const w of r.warnings) console.log(`warning: ${w}`);
         const shape =
           r.epics > 1 || r.contracts
             ? `${r.epics} epics, ${r.tasks} tasks planned so far${r.contracts ? `, ${r.contracts} contract(s)` : ''}`
             : `${r.tasks} tasks`;
         console.log(`started run ${r.runId}: ${shape}. The result lands on branch ${r.branch}.`);
         console.log('Follow it with: superswarm status');
         return 0;
   ```

5. Replace:

   ```js
         }
       }
       case 'pause':
       case 'resume':
       case 'cancel':
       case 'sync': {
         const r = await callBroker(
           await broker(),
           'POST',
           `/api/runs/${encodeURIComponent(run)}/${command}`,
         );
         console.log(
   ```

   with:

   ```js
         }
       }
       case 'rulings': {
         const status = await callBroker(await broker(), 'GET', '/api/status');
         const r =
           run === 'latest'
             ? status.runs[0]
             : status.runs.find((/** @type {any} */ x) => x.id === run);
         if (!r) throw new Error(`no run ${run}`);
         console.log(flags.json ? JSON.stringify(r.rulings, null, 2) : renderRulings(r));
         return 0;
       }
       case 'stack': {
         const r = await callBroker(
           await broker(),
           'POST',
           `/api/runs/${encodeURIComponent(run)}/stack`,
         );
         console.log(flags.json ? JSON.stringify(r, null, 2) : renderStack(r));
         return 0;
       }
       case 'pause':
       case 'resume':
       case 'cancel':
       case 'sync': {
         const body =
           command === 'resume'
             ? {
                 addUsd: amount(flags['budget-usd'], 'budget-usd') ?? 0,
                 addTokens: amount(flags['budget-tokens'], 'budget-tokens') ?? 0,
               }
             : undefined;
         const r = await callBroker(
           await broker(),
           'POST',
           `/api/runs/${encodeURIComponent(run)}/${command}`,
           body,
         );
         console.log(
   ```

Replace the whole of `swarm/render.js` with:

```js
// @ts-check
/** Plain-text rendering of the broker's status, for the CLI and `/swarm`. */
import { formatUsd } from './records.js';

const ICON = /** @type {Record<string, string>} */ ({
  BLOCKED: '·',
  READY: '○',
  IMPLEMENTING: '◐',
  IN_REVIEW: '◑',
  FIXING: '◐',
  QUEUED: '◕',
  MERGED: '●',
  ESCALATED: '!',
  CANCELLED: '×',
});

/** @param {number} ms */
const ago = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s}s`;
  if (s < 5400) return `${Math.round(s / 60)}m`;
  return `${Math.round(s / 3600)}h`;
};

/** A run of one epic named `main` is a flat plan: no epic lines. @param {any} run */
const isFlat = (run) => run.epics.length === 1 && run.epics[0].slug === 'main';

/** Spend, against the budget when there is one. @param {any} run */
const spend = (run) => {
  const parts = [];
  const usd = run.budget?.usd;
  const spent = run.spent_micros / 1e6;
  if (typeof usd === 'number') parts.push(`${formatUsd(spent)} of ${formatUsd(usd)}`);
  else if (run.spent_micros) parts.push(formatUsd(spent));
  const tokens = run.budget?.tokens;
  if (typeof tokens === 'number') parts.push(`${run.spent_tokens} of ${tokens} tokens`);
  return parts.length ? ` · ${parts.join(' · ')}` : '';
};

/** @param {any} t */
const taskLine = (t) => {
  const round = t.fix_round ? ` (fix ${t.fix_round})` : '';
  const ruling = /\(the lead is ruling\)$/.test(t.reason ?? '');
  const why =
    t.status === 'ESCALATED' && t.reason
      ? ` — ${t.reason}${ruling ? '' : ` [retry: superswarm retry ${t.id}]`}`
      : t.status === 'CANCELLED' && t.reason
        ? ` — ${t.reason}`
        : '';
  return `${ICON[t.status] ?? '?'} ${String(t.n).padStart(2)} ${t.title} — ${t.status}${round}${why}`;
};

/**
 * @param {{ runs: any[], nodes: any[], activeJobs: number }} status
 * @param {{ now?: number, all?: boolean }} [o]
 */
export const renderStatus = (status, { now = Date.now(), all = false } = {}) => {
  if (!status.runs.length) return 'No swarm runs yet. Start one with: superswarm start <plan.md>';
  const runs = all ? status.runs : status.runs.slice(0, 1);
  const lines = [];
  for (const run of runs) {
    const live = run.tasks.filter((/** @type {any} */ t) => t.status !== 'CANCELLED');
    const merged = live.filter((/** @type {any} */ t) => t.status === 'MERGED').length;
    lines.push(
      `${run.id} — ${run.status} — ${merged}/${live.length} merged${spend(run)} — ${run.plan_path}`,
    );
    if (run.reason) lines.push(`  ${run.reason}`);
    if (isFlat(run)) {
      const epic = run.epics[0];
      if (!['EXECUTING', 'INTEGRATED'].includes(epic.status)) {
        lines.push(`  epic ${epic.slug}: ${epic.status}${epic.reason ? ` — ${epic.reason}` : ''}`);
      }
      for (const t of run.tasks) lines.push(`  ${taskLine(t)}`);
    } else {
      for (const epic of run.epics) {
        const progress = epic.total ? ` ${epic.merged}/${epic.total}` : '';
        const retry = epic.status === 'ESCALATED' ? ` [retry: superswarm retry ${epic.id}]` : '';
        lines.push(
          `  epic ${epic.slug}: ${epic.status}${progress}${epic.reason ? ` — ${epic.reason}` : ''}${retry}`,
        );
        for (const t of run.tasks.filter((/** @type {any} */ x) => x.epic === epic.slug)) {
          lines.push(`    ${taskLine(t)}`);
        }
      }
    }
    if (run.leased.length) {
      lines.push('  running:');
      for (const j of run.leased) {
        const where = [j.n ? `task ${j.n}` : '', j.epic && !isFlat(run) ? `of ${j.epic}` : '']
          .filter(Boolean)
          .join(' ');
        lines.push(
          `    ${j.kind}${where ? ` ${where}` : ''} on ${j.lease_node} (${ago(now - j.updated_at)})`,
        );
      }
    }
    if (run.rulings?.length) {
      lines.push(`  ${run.rulings.length} ruling(s): superswarm rulings ${run.id}`);
    }
    if (run.status === 'DONE') {
      lines.push(`  result: branch ${run.run_branch}`);
      if (!isFlat(run)) lines.push(`  stacked PRs: superswarm stack ${run.id}`);
    }
  }
  return lines.join('\n');
};

/** Every ruling of a run, oldest first. @param {any} run */
export const renderRulings = (run) => {
  if (!run.rulings?.length) return `Run ${run.id} has no rulings.`;
  const lines = [`Rulings in run ${run.id}:`];
  for (const r of run.rulings) {
    const p = r.payload;
    const where = [p.task ? `task ${p.task}` : '', p.epic ? `epic ${p.epic}` : '']
      .filter(Boolean)
      .join(', ');
    lines.push(
      `- ${new Date(r.at).toISOString()} ${p.by ?? 'swarm'} ${p.decision ?? ''} (${where || r.entity_id})`,
    );
    if (p.ruling) lines.push(`    ruling: ${p.ruling}`);
    if (p.escalation) lines.push(`    after: ${p.escalation}`);
    if (p.request) lines.push(`    request: ${p.request}`);
    if (p.into) lines.push(`    into: ${p.into.join('; ')}`);
  }
  return lines.join('\n');
};

/** The stack the broker published, with the PR order. @param {any} stack */
export const renderStack = (stack) => {
  const lines = [
    `Stack for run ${stack.runId} (${stack.status}), one branch per epic, bottom first:`,
  ];
  stack.layers.forEach((/** @type {any} */ l, /** @type {number} */ i) => {
    const below = i === 0 ? stack.base : stack.layers[i - 1].branch;
    lines.push(`  ${i + 1}. ${l.branch} — ${l.title} (base: ${below})`);
  });
  lines.push(
    '',
    'Open one PR per branch against the branch below it, bottom first',
    '(superagent:using-stacked-prs does this with gh-stack or plain git).',
  );
  return lines.join('\n');
};
```

Edit `.opencode/lib/swarm-command.js`:

1. Replace:

   ```js
    *   /swarm                 status of the latest run
    *   /swarm start <plan>    start a run
    *   /swarm pause|resume|cancel|sync|retry|stop|doctor ...
    */
   import { execFile } from 'child_process';
   ```

   with:

   ```js
    *   /swarm                 status of the latest run
    *   /swarm start <plan>    start a run
    *   /swarm pause|resume|cancel|sync|retry|rulings|stack|stop|doctor ...
    */
   import { execFile } from 'child_process';
   ```

2. Replace:

   ```js
     'sync',
     'retry',
     'stop',
     'doctor',
   ```

   with:

   ```js
     'sync',
     'retry',
     'rulings',
     'stack',
     'stop',
     'doctor',
   ```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bash tests/swarm/run-tests.sh`
Expected: PASS: the whole swarm suite, phase 1 tests included.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/broker swarm/cli-main.js swarm/render.js .opencode/lib/swarm-command.js tests/swarm
git commit -m "feat(swarm): run plans, rulings, budgets and stacks from the CLI"
```

---

### Task 11: Skills

**Files:**
- Modify: `skills/writing-plans/SKILL.md` (a "Run Plans: the Epic Layer (swarm only)" section)
- Modify: `skills/swarm-execution/SKILL.md` (whole file)

**Interfaces:**
- Consumes: the run plan format (Task 3) and the CLI (Task 10).
- Produces: `superagent:writing-plans` documents when to write a run plan, its format and its rules, with an example. `superagent:swarm-execution` covers choosing the swarm over subagent-driven development, budgets, reading rulings, and finishing with `superswarm stack` for stacked PRs.

- [ ] **Step 1: Update the skills**

Edit `skills/writing-plans/SKILL.md`:

1. Replace:

   ```markdown
   Give it when the task has a fast, specific check.

   ## Execution Handoff
   ```

   with:

   `````markdown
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
     format, whose `Files:` stay inside the epic's `Writes`. Without it the
     epic's lead writes one when the epic starts, and `plan-reviewer` approves
     it.
   - **Verify** is optional: a check every tree merged into the epic must pass.

   Your human partner approves the run plan once. Epic task plans are reviewed
   by `plan-reviewer`, not by your human partner.

   ## Execution Handoff
   `````

2. Replace:

   ```markdown
   **2. Inline Execution** - Execute tasks in this session using executing-plans, batch execution with checkpoints

   **3. Swarm (OpenCode)** - superswarm runs the plan in the background on parallel workers, reviews and merges each task, and survives restarts; the result is a `swarm/<run>` branch

   **Which approach?"**
   ```

   with:

   ```markdown
   **2. Inline Execution** - Execute tasks in this session using executing-plans, batch execution with checkpoints

   **3. Swarm (OpenCode)** - superswarm runs the plan in the background on parallel workers, reviews and merges each task, and survives restarts; the result is a `swarm/<run>` branch (a run plan is swarm-only and finishes as one stacked PR per epic)

   **Which approach?"**
   ```

Replace the whole of `skills/swarm-execution/SKILL.md` with:

````markdown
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
scripts/swarm start docs/superagent/plans/<plan>.md [--budget-usd 20] [--budget-tokens 5000000]
```

It prints the run id and the branch the result will land on. Commit the plan
(and any epic task plans it names) first: the run starts from your last
commit and does not see uncommitted changes (it warns if there are any).
Ask your human partner for a budget before a large run; `swarm.budget` in
`superagent.json` is the default.

A run plan starts every epic that waits on no other epic. An epic without a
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
(`swarm.maxAdjudications`) waits for a human.

## When it stops

A run pauses itself when only escalations are left, and when it reaches its
budget. `status` names each escalation with its reason:

- **Merge conflict:** the plan's file lists were wrong. Tell your human
  partner which tasks collided; fixing the plan is their decision.
- **Still failing after 5 fix rounds**, or **blocked**: show the reason.
  Once the cause is fixed, `scripts/swarm retry <task-id>` runs that task
  again from scratch.
- **Infrastructure** (runner crashed, lease expired three times): usually
  the OpenCode server. Check `scripts/swarm doctor`, then `retry`.
- **An epic's task plan was not approved**, or **the lead aborted an epic**:
  show the reason. Fixing the run plan is your human partner's decision; an
  escalated epic can be retried with `scripts/swarm retry <epic-id>`.
- **Budget:** the reason says what was spent. Only your human partner may
  raise it: `scripts/swarm resume --budget-usd +10`.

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
also holds the contracts). Hand off with
`superagent:finishing-a-development-branch`, which uses
`superagent:using-stacked-prs`: one PR per stack branch, each based on the
branch below it, the first on the branch the run started from. Include the
run's rulings in the PR descriptions.

Never edit `.swarm/`: it is the broker's state.
````

- [ ] **Step 2: Check that the example run plan in the skill parses**

The run plan example sits in a four-backtick fence in the skill; this
checks it with the real parser:

Run: `node --input-type=module -e "import fs from 'node:fs'; import { parseRunPlan } from './swarm/run-plan.js'; const s = fs.readFileSync('skills/writing-plans/SKILL.md', 'utf8'); const ex = [...s.matchAll(/\x60{4}markdown\n([\s\S]*?)\n\x60{4}/g)].map((m) => m[1]).find((b) => b.includes('## Epics')); const p = parseRunPlan(ex); if (p.epics.length < 2) process.exit(1);"`
Expected: PASS.

Run: `bash tests/opencode/run-tests.sh`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add skills/writing-plans/SKILL.md skills/swarm-execution/SKILL.md
git commit -m "docs(skills): run plans in writing-plans; rulings, budgets and stacks in swarm-execution"
```

---

### Task 12: Docs and spec corrections

**Files:**
- Modify: `docs/swarm.md` (whole file)
- Modify: `docs/specs/2026-12-09-superswarm-design.md` (§5, §8.2, §8.3, §9, §11, §12, §15)

**Interfaces:**
- Consumes: the behaviour built in Tasks 1–10. Every claim in `docs/swarm.md` must match the code: setting names and defaults (Task 1), commands and flags (Task 10), the decision list (Task 6).
- Produces: user documentation for phase 2, and a spec that matches what was built.

Building phase 2 showed six places where the spec is wrong or ahead of the
code:

- §5: the lead's escalation packet holds more than the spec listed (the epic's other tasks, earlier rulings, the implementer's report), and both the node and the broker check a decision before acting on it.
- §8.2: epic branches are created at the epic's first merge, not when the epic starts; the `swarm-stack/<run>/<NN>-<slug>` branches are new.
- §8.3: an approved contract change is committed as the same file contents on the run branch and on each live epic, not merged. Every tree is checked before any ref moves.
- §9: flaky-test quarantine is phase 4, not built.
- §11: model slot lists are not built; the lead and architect use `oracle`'s model. The budget section gains the resume rule.
- §12: the panel reads `.swarm/panel.json`; `stack` and `rulings` are new. §15 links this plan.

- [ ] **Step 1: Update the docs**

Replace the whole of `docs/swarm.md` with:

`````markdown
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
| `resume [run] [--budget-usd +N] [--budget-tokens +N]` | Start leasing again, first raising the budget. Refused while the run is over budget. |
| `rulings [run] [--json]` | Every decision the leads and the architect made, with what led to it. |
| `stack [run] [--json]` | One branch per integrated epic, for stacked PRs (below). |
| `retry <task-or-epic-id>` | Run an escalated task again from scratch, or an escalated epic from its final review (or from planning, if it never got a task plan). |
| `sync [run]` | Copy the run branch into your repository now, finished or not. |
| `stop` | Stop the broker. Unfinished runs resume when it next starts. |
| `doctor` | Check what a run needs. |

`run` defaults to the latest run.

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

When the run starts, the broker commits the contracts on top of your last
commit; that commit is the start of `swarm/<run>`. Then:

1. **Epics start** when every epic they depend on is integrated, forked from
   the run branch as it is then (the epics with no dependencies start at
   once, from the contract commit).
2. **Planning.** An epic with a `**Plan:**` uses it. Otherwise a `PLAN_EPIC`
   job asks the epic's lead for a task plan, checks that it parses and that
   every file stays inside the epic's `Writes` and off the contracts, and has
   `plan-reviewer` review it, for up to `swarm.planRounds` rounds. A plan that
   is still not approved escalates the epic to you.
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
  every epic still planning or executing, checks each tree, and only then
  moves the branches; the task that asked starts again on top of the change.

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
| `deadlines` | `IMPLEMENT`/`FIX` 45, reviews 15, final review 30, `PLAN_EPIC` 30, `ADJUDICATE`/`ARCHITECT_DECISION` 20 | Minutes per job. A write job past its deadline ends as a fix round; any other job is retried. |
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
  job three times, usually because the OpenCode server is down or the URL is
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
`````

Edit `docs/specs/2026-12-09-superswarm-design.md`:

1. Replace:

   ```markdown
   | Scope | Can decide | Never sees | Runs as |
   |---|---|---|---|
   | **Architect** | The epic breakdown, the contents of contract files, contract-change requests, aborting an epic | Raw diffs, stack traces | The human-facing orchestrator during planning. Later, `ARCHITECT_DECISION` jobs (slot `orchestrator`/`oracle`). |
   | **Lead** (per epic) | The task plan for its epic; responses to escalation (revise, split, accept with a ruling, request a contract change, abort the epic) | Other epics' internals; full transcripts | `PLAN_EPIC` and `ADJUDICATE` jobs (new slot `lead`) |
   | **Worker** | How to implement one task inside its write globs | Anything outside its brief | `IMPLEMENT` / `FIX` jobs (slots `implementer`, `implementerDeep`) |
   | *Reviewers* | Whether a diff meets its brief | Other tasks | `REVIEW`, `RE_REVIEW`, `FINAL_REVIEW` jobs (`reviewer`, `deepReviewer`) |
   ```

   with:

   ```markdown
   | Scope | Can decide | Never sees | Runs as |
   |---|---|---|---|
   | **Architect** | The epic breakdown, the contents of contract files, contract-change requests, aborting an epic | Raw diffs, stack traces | The human-facing orchestrator during planning. During a run, `ARCHITECT_DECISION` jobs (the roster's `oracle` agent). |
   | **Lead** (per epic) | The task plan for its epic; responses to escalation (revise, split, accept with a ruling, request a contract change, abort the epic) | Other epics' internals; full transcripts | `PLAN_EPIC` and `ADJUDICATE` jobs. Phase 2 runs them as the roster's `oracle` agent; a separate `lead` slot comes with per-slot model lists (§11). |
   | **Worker** | How to implement one task inside its write globs | Anything outside its brief | `IMPLEMENT` / `FIX` jobs (slots `implementer`, `implementerDeep`) |
   | *Reviewers* | Whether a diff meets its brief | Other tasks | `REVIEW`, `RE_REVIEW`, `FINAL_REVIEW` jobs (`reviewer`, `deepReviewer`) |
   ```

2. Replace:

   ````markdown

   **Packets are built deterministically.** For example, an `ADJUDICATE` packet
   holds: the task brief; the latest review findings; the last 100 lines of
   the failing verify output; `git diff --stat`; fix-round history (one line
   per round, from the event log); and the epic's contract file list. Its
   output is one of these:

   ```jsonc
   ````

   with:

   ````markdown

   **Packets are built deterministically.** For example, an `ADJUDICATE` packet
   holds: the task brief, files and check; why it stopped; the latest findings
   (review findings or the failing check's output) and the implementer's
   report; the fix rounds used and the head commit, if any; the epic's goal and
   paths; the contract list; the epic's other tasks with their states; and
   earlier rulings on the task. The lead reads code in a worktree at the epic's
   tip. Its output is one of these:

   ```jsonc
   ````

3. Replace:

   ```markdown

   Every decision is written to the event log as a superagent **ruling**.

   ### Session affinity for fix rounds
   ```

   with:

   ```markdown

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
   ```

4. Replace:

   ```markdown
   |---|---|---|
   | `swarm/<run>` | scheduler (`INTEGRATE`) | The run branch. Starts at `base_sha` plus the contract commit. |
   | `swarm-epic/<run>/<slug>` | scheduler (merge queue) | Forks from `swarm/<run>` once the epic's dependencies are integrated. Not under `swarm/<run>/`: git can't hold a branch and a branch below it. |
   | `refs/swarm/<run>/j/<job>/<epoch>` | the node holding that lease | A job's result. Write-once, one per epoch. |
   ```

   with:

   ```markdown
   |---|---|---|
   | `swarm/<run>` | scheduler (`INTEGRATE`) | The run branch. Starts at `base_sha` plus the contract commit. |
   | `swarm-epic/<run>/<slug>` | scheduler (merge queue) | Forks from `swarm/<run>` once the epic's dependencies are integrated; the ref itself is created at the epic's first merge. Not under `swarm/<run>/`: git can't hold a branch and a branch below it. |
   | `swarm-stack/<run>/<NN>-<slug>` | `superswarm stack` | One per integrated epic, at the run-branch commit that merged it, in integration order: the stacked-PR layers. Copied into the user's repository. |
   | `refs/swarm/<run>/j/<job>/<epoch>` | the node holding that lease | A job's result. Write-once, one per epoch. |
   ```

5. Replace:

   ```markdown
   Their paths go into `contracts`, and both the plan validator and the scope
   guard reject any task whose write globs touch them. A `contract_change`
   decision becomes an `ARCHITECT_DECISION` job. If it is approved, the change
   is committed to `swarm/<run>` and merged into every epic branch that is
   running. Contracts change rarely and visibly.

   ### 8.4 Merge queue (per epic, serialized)
   ```

   with:

   ```markdown
   Their paths go into `contracts`, and both the plan validator and the scope
   guard reject any task whose write globs touch them. A `contract_change`
   decision becomes an `ARCHITECT_DECISION` job. If it is approved, the merge
   queue commits the new file contents on `swarm/<run>` and, as the same
   contents, on every epic still planning or executing (tasks never write
   contracts, so this is exact and needs no merge). Every changed tree is
   checked before any ref moves; a failing check rejects the change. Epics
   already in final review meet the change when they integrate. The task that
   asked starts again on top of it. Contracts change rarely and visibly.

   ### 8.4 Merge queue (per epic, serialized)
   ```

6. Replace:

   ```markdown
     expecting them to fail.
   - Flaky verify: one automatic re-run before a failure counts. Two flakes on
     the same command in one run raise a `RULING` event for the lead.

   ---
   ```

   with:

   ```markdown
     expecting them to fail.
   - Flaky verify: one automatic re-run before a failure counts. Two flakes on
     the same command in one run raise a `RULING` event for the lead (not built
     yet: phase 4).

   ---
   ```

7. Replace:

   ```markdown
     first model in the list that the leasing node has. The model used is
     recorded on the job, so a review can say what produced the code.
   - **Capacity:** per node, `maxAgentJobs` and `maxVerify`. Per provider,
     `swarm.providers.<id>.maxConcurrent` across the swarm. That second cap is
     the one that keeps you clear of rate-limit storms.
   - **Budget:** per run, in USD and tokens. Nodes report usage per job, taken
     from OpenCode session totals. At 80% of budget the run emits a warning
     event. At 100% it sets `PAUSED` and leases nothing new. Running jobs
     finish.

   ---
   ```

   with:

   ```markdown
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
   ```

8. Replace:

   ```markdown
     registers agents, skills and commands but no tools, so the agent drives
     the swarm through the skill's script; plugin tools can follow if
     OpenCode's tool API suits. Panel rows come in phase 2. All of these are
     thin calls to the broker's HTTP API. Keeping
     the tool logic in the broker, behind a versioned API, leaves room to add
   ```

   with:

   ```markdown
     registers agents, skills and commands but no tools, so the agent drives
     the swarm through the skill's script; plugin tools can follow if
     OpenCode's tool API suits. Phase 2 adds the panel's Swarm section, `stack`
     and `rulings`. All of these are
     thin calls to the broker's HTTP API. Keeping
     the tool logic in the broker, behind a versioned API, leaves room to add
   ```

9. Replace:

   ```markdown
     when the plugin versions differ.
   - **Panel:** superagent's sidebar panel gets a `Swarm` section (run status,
     epics with progress bars, running jobs per node, spend against budget),
     read from the broker's snapshot.

   ---
   ```

   with:

   ```markdown
     when the plugin versions differ.
   - **Panel:** superagent's sidebar panel gets a `Swarm` section (run status,
     epics with progress, running jobs, rulings, spend against budget), read
     from `.swarm/panel.json`, which the broker rewrites when the latest run
     changes. The TUI polls the file, as it does the board snapshot.

   ---
   ```

10. Replace:

   ```markdown
   `PLAN_EPIC`, `ADJUDICATE` and `ARCHITECT_DECISION` jobs with schemas, epic
   dependencies, run-level integration, stacked-PR finish, budgets, panel.
   *Exit:* a 3-epic plan with one cross-epic contract finishes as 3 stacked
   PRs. A forced escalation produces a recorded ruling. A budget cap pauses the
   ```

   with:

   ```markdown
   `PLAN_EPIC`, `ADJUDICATE` and `ARCHITECT_DECISION` jobs with schemas, epic
   dependencies, run-level integration, stacked-PR finish, budgets, panel.
   Plan: `docs/superagent/plans/2026-12-09-swarm-phase-2.md`.
   *Exit:* a 3-epic plan with one cross-epic contract finishes as 3 stacked
   PRs. A forced escalation produces a recorded ruling. A budget cap pauses the
   ```

- [ ] **Step 2: Check the docs against the code**

Run: `node --input-type=module -e "import fs from 'node:fs'; import { DEFAULTS } from './core/config.js'; const d = fs.readFileSync('docs/swarm.md', 'utf8'); for (const k of ['budget', 'adjudicate', 'maxAdjudications', 'planRounds']) { if (!(k in DEFAULTS.swarm) || !d.includes(k)) { console.error(k); process.exit(1); } }"`
Expected: PASS.

Run: `bash tests/swarm/run-tests.sh && bash tests/opencode/run-tests.sh && bash tests/claude-code/run-tests.sh && npm run lint && npm run format:check`
Expected: PASS: every suite and both linters.

- [ ] **Step 3: Commit**

```bash
git add docs/swarm.md docs/specs/2026-12-09-superswarm-design.md
git commit -m "docs(swarm): document phase 2 and correct the spec"
```

---

### Task 13: Verification against a real OpenCode

**Files:**
- Modify: `docs/swarm.md` (the "Verified against" section)
- Modify: `swarm/node/prompts.js`, `swarm/node/jobs.js` (only if a real model can't follow the block formats)

**Interfaces:**
- Consumes: the whole phase 2 build, and phase 1 Task 18's setup: a machine with OpenCode 2 installed and a working model provider (any provider, including a local OpenAI-compatible one).
- Produces: evidence that the judgment jobs work with a real model, recorded in `docs/swarm.md`.

The tests drive a fake runner that always answers in the right format. Only
a real model can show four things:

1. The lead, as `oracle`, writes a task plan in a `SWARM-PLAN` block that `parsePlan` and `checkEpicPlan` accept, within the planning rounds.
2. plan-reviewer ends its review with a `SWARM-VERDICT` line.
3. The lead answers an escalation packet with a valid `SWARM-DECISION` block and a three-part ruling.
4. A budget cap set below a run's real cost pauses the run, and `resume --budget-usd +N` continues it.

**If OpenCode or a model provider isn't available, stop here and report
it.** Don't mark the task done, and don't fake or simulate the
verification.

- [ ] **Step 1: Start OpenCode and check**

```bash
opencode serve --port 4096 &
mkdir -p /tmp/swarm-verify-2 && cd /tmp/swarm-verify-2 && git init -q -b main
mkdir -p .opencode docs src/a src/b
printf '{ "swarm": { "opencode": { "url": "http://127.0.0.1:4096" } } }\n' > .opencode/superagent.json
printf 'export const greet = (name) => `hi ${name}`;\n' > src/a/greet.js
git add -A && git commit -qm init
<repo>/swarm/cli.js doctor
```

Expected: every line `ok`.

- [ ] **Step 2: Run a two-epic run plan**

Write `docs/run.md`:

````markdown
# Greetings — Run Plan

**Goal:** Add a farewell helper and a module that uses both helpers.

## Contracts

### Contract: `src/contract.md`

```markdown
`greet(name)` and `farewell(name)` both return a string.
```

## Epics

### Epic farewell: Farewell helper

**Depends on:** —
**Writes:** `src/a/**`
**Verify:** `node -e "import('./src/a/farewell.js').then(m => { if (m.farewell('x') !== 'bye x') process.exit(1) })"`

Add `src/a/farewell.js` exporting `farewell(name)`, which returns `bye <name>`.

### Epic both: Use both helpers

**Depends on:** farewell
**Writes:** `src/b/**`

Add `src/b/both.js` exporting `both(name)`, which returns `greet(name)` and
`farewell(name)` joined with `, `.
````

Then:

```bash
git add -A && git commit -qm plan
<repo>/swarm/cli.js start docs/run.md --budget-usd 5
<repo>/swarm/cli.js wait --timeout 1800
<repo>/swarm/cli.js status
<repo>/swarm/cli.js stack
```

Expected: both epics `INTEGRATED`, the run `DONE`, and two `swarm-stack/`
branches listed. If an epic is `ESCALATED` with a planning reason, read its
`PLAN_EPIC` job's events (`status --json`) to see which format the model
missed, fix the prompt in `swarm/node/prompts.js`, and run again.

- [ ] **Step 3: Force a ruling**

Start a new run of a one-epic run plan whose task's brief asks for
something its `**Verify:**` command rejects (for example, a function that
must return `1` while the check requires `2`). Then:

```bash
<repo>/swarm/cli.js wait --timeout 1800
<repo>/swarm/cli.js rulings
```

Expected: at least one ruling by the lead, with a three-part ruling text.

- [ ] **Step 4: Hit a budget**

Run the Step 2 plan again with `--budget-usd 0.01`. Expected: the run is
`PAUSED` with a budget reason. Then `resume --budget-usd +5` and `wait`:
the run finishes.

- [ ] **Step 5: Record the result**

Replace the body of the "Verified against" section of `docs/swarm.md` with
the OpenCode version (`opencode --version`), the provider and model used,
the date, and one line per step above: passed, or what failed and what was
changed. Then:

```bash
git add docs/swarm.md swarm/node
git commit -m "docs(swarm): record phase 2 verification against OpenCode"
```
