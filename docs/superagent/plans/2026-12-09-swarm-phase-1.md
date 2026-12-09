# Swarm Phase 1 — Durable Local Substrate — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superagent:subagent-driven-development (recommended) or superagent:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run an approved superagent plan as a durable swarm run on this machine.
A broker process owns a SQLite blackboard and a scheduler, and leases jobs
to a built-in local node. The node drives OpenCode sessions in per-job
worktrees. Deterministic gates and a serialized merge queue integrate the
work. Killing the broker mid-run redoes no merged task.

**Architecture:** A separate `superswarm broker` process (Node ≥ 22.13,
`node:sqlite`) is the only writer to `.swarm/swarm.db`. All state changes
are synchronous SQLite transactions in two pure-ish modules:
`swarm/scheduler.js` (leases, locks, fencing, reaping) and
`swarm/transitions.js` (the task and epic state machine). Git work happens
in a separate bare **exchange repo** (`.swarm/exchange.git`). The local
node reaches it over `file://` through a partial-clone cache, exactly as a
remote node will in phase 3. The integrator merges approved task commits
into the epic branch one at a time and verifies each merged tree, then
merges the epic into the run branch. OpenCode users reach the swarm
through a skill-shipped CLI wrapper (`skills/swarm-execution/scripts/swarm`)
and a `/swarm` status command. A flat superagent plan runs as one epic.

**Tech Stack:** JavaScript ES modules with JSDoc and `// @ts-check`, no build
step. Node ≥ 22.13 built-ins (`node:sqlite`, `node:http`,
`node:child_process`, `node:test`). git ≥ 2.38. The OpenCode 2 HTTP API
(`/api/session`, `/api/session/{id}/prompt`,
`/api/experimental/session/{id}/wait`, `/api/session/{id}/message`), checked
against `https://opencode.ai/docs/openapi.json` on 2026-12-09.

**Spec:** `docs/specs/2026-12-09-superswarm-design.md` (accepted; decisions in §16)

## Global Constraints

- Runtime: the broker, node and CLI need **Node ≥ 22.13** (`node:sqlite` without a flag). Spawn Node with `--disable-warning=ExperimentalWarning`. Bun support is out of scope for phase 1.
- **Zero runtime dependencies.** Only Node built-ins and the repo's own modules. `package.json` gains no `dependencies`.
- Every new `swarm/` source file starts with `// @ts-check`, is an ES module, and documents its exports with JSDoc.
- Code style: Prettier (`singleQuote`, `printWidth: 100`) and ESLint must pass (`npm run lint`, `npm run format:check`). Shell scripts pass `bash scripts/lint-shell.sh --all`.
- Tests use `node:test` and `node:assert/strict`, live in `tests/swarm/*.test.mjs`, and run with `bash tests/swarm/run-tests.sh`. Existing suites must stay green: `bash tests/opencode/run-tests.sh` and `bash tests/claude-code/run-tests.sh`.
- `core/` stays host-neutral (no Node modules, no `process`/`fetch`). Swarm code lives in `swarm/`, not `core/`.
- Internal superagent names stay unchanged (`superagent` agent, `superagent:` skills, `superagent.json`, `.superagent/`). New user-facing names: the `superswarm` CLI, the `/swarm` command, the `swarm` config section, the `.swarm/` state directory.
- **The swarm never writes the user's repository** except the local branch `swarm/<run>`, fetched back when a run finishes. It never pushes to any remote.
- Ref names: run branch `refs/heads/swarm/<run>`. Epic branch `refs/heads/swarm-epic/<run>/<slug>` (not under `swarm/<run>/`: git can't hold a branch and a branch below it). Job result `refs/swarm/<run>/j/<job>/<epoch>`.
- Fix policy (superagent's): rounds 1–3 resume the same implementer session. Rounds 4–5 use a fresh `implementer-deep`. Past round 5 the task escalates. More than 3 infrastructure retries also escalate.
- Leases: 90 s, renewed by a 30 s heartbeat. On broker restart, jobs leased by the built-in local node are requeued at once. Jobs leased by any other node get a 120 s grace period.
- Write locks: a task's write globs stay locked from the moment it is leased until it is `MERGED`. No two unmerged tasks with overlapping globs are ever in flight together.
- Phase 1 scope: OpenCode only, local node only, loopback HTTP only. No remote nodes, no epic layer in plans, no budgets, no panel.

## Task Order & Dependencies

| Task | Agent | Depends on | Parallel with | Shared-file note |
|---|---|---|---|---|
| 1 — Config defaults and glob matcher | implementer | — | 2, 3, 4, 9 | `core/config.js`, `core/presets.js`, `core/ownership.js` |
| 2 — Store, schema, ids, test runner | implementer | — | 1, 3, 4, 9 | creates `tests/swarm/run-tests.sh` and the CI step |
| 3 — Plan parser | implementer | — | 1, 2, 4, 9 | — |
| 4 — Git helpers and exchange repo | implementer | — | 1, 2, 3, 9 | creates `tests/swarm/helpers/git-fixture.mjs`, imported by later tests |
| 5 — Gates, checks and setup | implementer | 1, 4 | 6, 8 | — |
| 6 — Scheduler core | implementer | 2, 3, 4 | 5, 8 | creates `swarm/records.js`, imported by 7 |
| 7 — Transitions | implementer | 6 | 10 | — |
| 8 — Node workspace | implementer | 4 | 5, 6 | — |
| 9 — OpenCode runner | implementer | — | 1, 2, 3, 4 | — |
| 10 — Job handlers and prompts | implementer | 5, 8 | 7 | creates `tests/swarm/helpers/fake-runner.mjs` |
| 11 — Node daemon and local client | implementer | 7, 10 | 12 | — |
| 12 — Integrator (merge queue) | implementer | 5, 7 | 11 | — |
| 13 — Broker and HTTP API | implementer | 11, 12 | — | creates `tests/swarm/helpers/fake-runner-module.mjs`, used by 14 and 15 |
| 14 — Broker process, CLI, doctor | implementer | 9, 13 | — | `package.json` (bin); creates `tests/swarm/helpers/cli-env.mjs`, used by 15 and 16 |
| 15 — End-to-end and crash tests | implementer | 14 | 16 | — |
| 16 — OpenCode integration | implementer | 14 | 15 | `.opencode/lib/commands.js`, `tests/opencode/test-superagent.mjs`, `skills/writing-plans/SKILL.md`, `README.md` (skills list; 17 edits its status block) |
| 17 — Docs and spec corrections | implementer | 15, 16 | 18 | `README.md`, `docs/specs/2026-12-09-superswarm-design.md`, `docs/testing.md` |
| 18 — Verification against a real OpenCode | implementer | 16 | 17 | `swarm/node/runner-opencode.js` (only if the API differs), `docs/swarm.md` §Verified |

Waves: **W1** 1, 2, 3, 4, 9 · **W2** 5, 6, 8 · **W3** 7, 10 · **W4** 11, 12 · **W5** 13 · **W6** 14 · **W7** 15, 16 · **W8** 17, 18.
Task 17 creates `docs/swarm.md` and task 18 adds a section to it, so task 18 runs after 17 within W8 (serialize the pair).

Task 18 needs a machine with OpenCode 2 and a working model provider. If
the executor has neither, it stops at task 18 and reports. It doesn't
fake the verification.

---

### Task 1: Config defaults and glob matcher

**Files:**
- Modify: `core/config.js` (`DEFAULTS`, `validate`)
- Modify: `core/presets.js` (`solo` preset)
- Modify: `core/ownership.js` (export `globMatches`)
- Test: `tests/swarm/config.test.mjs`

**Interfaces:**
- Consumes: nothing new.
- Produces:
  - `settings.swarm` with exactly these keys and defaults: `enabled: true`, `verify: null`, `setup: null`, `setupCache: []`, `setupKeyFiles: string[]`, `protected: ['.github/**']`, `maxChangedFiles: 100`, `maxAgentJobs: 4`, `maxVerify: null`, `gateRetries: 2`, `leaseMs: 90000`, `heartbeatMs: 30000`, `restartGraceMs: 120000`, `idleExitMinutes: 15`, `deadlines: { IMPLEMENT: 45, FIX: 45, FINAL_FIX: 45, REVIEW: 15, RE_REVIEW: 15, FINAL_REVIEW: 30 }` (minutes), `runner: 'opencode'`, `opencode: { url: null, headers: {} }`, `home: null`.
  - `globMatches(glob: string, path: string): boolean` from `core/ownership.js`. It uses the same glob dialect as `globsOverlap`: `**` crosses `/`, `*` and `?` don't.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/config.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveSettings, DEFAULTS } from '../../core/config.js';
import { globMatches } from '../../core/ownership.js';

test('swarm defaults resolve', () => {
  const s = resolveSettings({});
  assert.equal(s.swarm.enabled, true);
  assert.equal(s.swarm.verify, null);
  assert.equal(s.swarm.leaseMs, 90000);
  assert.equal(s.swarm.heartbeatMs, 30000);
  assert.equal(s.swarm.maxAgentJobs, 4);
  assert.equal(s.swarm.deadlines.REVIEW, 15);
  assert.equal(s.swarm.runner, 'opencode');
  assert.deepEqual(s.swarm.opencode, { url: null, headers: {} });
});

test('a project file overrides swarm settings and keeps the rest', () => {
  const s = resolveSettings({ projectFile: { swarm: { verify: 'npm test', maxAgentJobs: 2 } } });
  assert.equal(s.swarm.verify, 'npm test');
  assert.equal(s.swarm.maxAgentJobs, 2);
  assert.equal(s.swarm.leaseMs, DEFAULTS.swarm.leaseMs);
});

test('a non-object swarm section falls back to the defaults', () => {
  const s = resolveSettings({ projectFile: { swarm: 'yes' } });
  assert.equal(s.swarm.enabled, true);
  assert.equal(s.swarm.maxAgentJobs, 4);
});

test('the solo preset turns the swarm off', () => {
  const s = resolveSettings({ projectFile: { preset: 'solo' } });
  assert.equal(s.swarm.enabled, false);
});

test('globMatches uses the ownership glob dialect', () => {
  assert.ok(globMatches('src/**', 'src/a/b.js'));
  assert.ok(globMatches('src/*.js', 'src/a.js'));
  assert.ok(!globMatches('src/*.js', 'src/a/b.js'));
  assert.ok(globMatches('src/a.js', 'src/a.js'));
  assert.ok(!globMatches('src/a.js', 'src/a.jsx'));
  assert.ok(globMatches('.github/**', '.github/workflows/ci.yml'));
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/config.test.mjs`
Expected: FAIL. `s.swarm` is undefined (`TypeError: Cannot read properties of undefined`), and `globMatches` isn't exported (`SyntaxError: The requested module ... does not provide an export named 'globMatches'`).

- [ ] **Step 3: Implement**

In `core/ownership.js`, add directly after `globsOverlap`:

```js
/** Does `path` match `glob`? Same dialect as `globsOverlap`: `**` crosses `/`, `*` does not. */
export const globMatches = (glob, path) => cachedRegExp(glob).test(path);
```

In `core/config.js`, add this section to `DEFAULTS` after `updateCheck`:

```js
  swarm: {
    /** Offer `/swarm` and the swarm-execution skill. */
    enabled: true,
    /** Run-wide check run on every task and every merged tree, e.g. "npm test". null: none. */
    verify: null,
    /** Run once in each new worktree before any check, e.g. "npm ci". null: none. */
    setup: null,
    /** Directories `setup` produces that can be reused between worktrees, e.g. ["node_modules"]. */
    setupCache: [],
    /** Files whose contents key the setup cache. */
    setupKeyFiles: [
      'package-lock.json',
      'pnpm-lock.yaml',
      'yarn.lock',
      'bun.lock',
      'bun.lockb',
      'requirements.txt',
      'poetry.lock',
      'uv.lock',
      'Cargo.lock',
      'go.sum',
    ],
    /** Paths no task may change, on top of `.swarm/**` and `.superagent/**`. */
    protected: ['.github/**'],
    /** A task that changes more files than this fails its scope check. */
    maxChangedFiles: 100,
    /** Concurrent agent jobs on the local node. */
    maxAgentJobs: 4,
    /** Concurrent check commands; null means half the CPU cores (at least 1). */
    maxVerify: null,
    /** In-job retries after a failed check, before the job ends as a fix round. */
    gateRetries: 2,
    leaseMs: 90000,
    heartbeatMs: 30000,
    restartGraceMs: 120000,
    /** The broker exits after this many minutes with no run executing. */
    idleExitMinutes: 15,
    /** Wall-clock cap per job kind, in minutes. */
    deadlines: { IMPLEMENT: 45, FIX: 45, FINAL_FIX: 45, REVIEW: 15, RE_REVIEW: 15, FINAL_REVIEW: 30 },
    /** `opencode`, or a path to a module exporting `createRunner(settings)` (used by tests). */
    runner: 'opencode',
    /** The OpenCode server worker sessions run on. See docs/swarm.md. */
    opencode: { url: null, headers: {} },
    /** Where node caches and worktrees live; null means $SUPERSWARM_HOME or ~/.superswarm. */
    home: null,
  },
```

In `validate`, add `'swarm'` to the list of sections restored when not an object:

```js
  for (const section of ['agents', 'council', 'board', 'bootstrap', 'tui', 'updateCheck', 'swarm']) {
```

and directly after the `tui.agents` check, add:

```js
  if (!isObject(config.swarm.deadlines)) config.swarm.deadlines = { ...DEFAULTS.swarm.deadlines };
  if (!isObject(config.swarm.opencode)) config.swarm.opencode = { ...DEFAULTS.swarm.opencode };
```

In `core/presets.js`, give the `solo` preset `swarm: { enabled: false }`:

```js
  solo: {
    agents: { enabled: false },
    board: { enabled: false },
    swarm: { enabled: false },
  },
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/config.test.mjs && bash tests/opencode/run-tests.sh && bash tests/claude-code/run-tests.sh`
Expected: all PASS. If an existing test snapshots the full `DEFAULTS` object or the solo preset, update that snapshot to include the new `swarm` section. Change nothing else in it.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npx prettier --write core tests/swarm && npm run format:check
git add core/config.js core/presets.js core/ownership.js tests/swarm/config.test.mjs
git commit -m "feat(swarm): add swarm config defaults and globMatches"
```

---

### Task 2: Store, schema, ids and test runner

**Files:**
- Create: `swarm/schema.js`
- Create: `swarm/store.js`
- Create: `swarm/ids.js`
- Create: `tests/swarm/run-tests.sh`
- Modify: `.github/workflows/tests.yml` (add the swarm step)
- Test: `tests/swarm/store.test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `SCHEMA_VERSION: number` (1) and `SCHEMA_SQL: string` from `swarm/schema.js`.
  - `openStore(file: string): Store` from `swarm/store.js`, where `Store = { get(sql, ...params): object|undefined, all(sql, ...params): object[], run(sql, ...params): { changes, lastInsertRowid }, tx<T>(fn: () => T): T, close(): void }`. `tx` uses `BEGIN IMMEDIATE`, rolls back on throw, and runs nested calls inline.
  - `newId(prefix: string): string` from `swarm/ids.js`: `<prefix>_<12 hex>`.
  - Table and column names exactly as in `SCHEMA_SQL` below. Later tasks write raw SQL against them.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/store.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../../swarm/store.js';
import { SCHEMA_VERSION } from '../../swarm/schema.js';
import { newId } from '../../swarm/ids.js';

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-store-')), 'swarm.db');

test('a new store has every table and records its schema version', () => {
  const store = openStore(tmpFile());
  const tables = store
    .all("SELECT name FROM sqlite_master WHERE type = 'table'")
    .map((r) => r.name)
    .sort();
  for (const t of [
    'epic_deps',
    'epics',
    'events',
    'jobs',
    'meta',
    'nodes',
    'runs',
    'task_deps',
    'tasks',
    'usage',
  ]) {
    assert.ok(tables.includes(t), `missing table ${t}`);
  }
  assert.equal(
    store.get("SELECT value FROM meta WHERE key = 'schema_version'").value,
    String(SCHEMA_VERSION),
  );
  store.close();
});

test('tx commits on success and rolls back on throw', () => {
  const store = openStore(tmpFile());
  store.tx(() => store.run("INSERT INTO meta (key, value) VALUES ('a', '1')"));
  assert.throws(() =>
    store.tx(() => {
      store.run("INSERT INTO meta (key, value) VALUES ('b', '2')");
      throw new Error('boom');
    }),
  );
  assert.equal(store.get("SELECT value FROM meta WHERE key = 'a'").value, '1');
  assert.equal(store.get("SELECT value FROM meta WHERE key = 'b'"), undefined);
  store.close();
});

test('nested tx runs inside the outer transaction', () => {
  const store = openStore(tmpFile());
  assert.throws(() =>
    store.tx(() => {
      store.tx(() => store.run("INSERT INTO meta (key, value) VALUES ('c', '3')"));
      throw new Error('outer fails');
    }),
  );
  assert.equal(store.get("SELECT value FROM meta WHERE key = 'c'"), undefined);
  store.close();
});

test('data survives reopening', () => {
  const file = tmpFile();
  const a = openStore(file);
  a.run("INSERT INTO meta (key, value) VALUES ('kept', 'yes')");
  a.close();
  const b = openStore(file);
  assert.equal(b.get("SELECT value FROM meta WHERE key = 'kept'").value, 'yes');
  b.close();
});

test('a database from a newer superswarm is refused', () => {
  const file = tmpFile();
  const a = openStore(file);
  a.run("UPDATE meta SET value = '999' WHERE key = 'schema_version'");
  a.close();
  assert.throws(() => openStore(file), /newer than this superswarm/);
});

test('newId has a prefix and 12 hex characters', () => {
  assert.match(newId('job'), /^job_[0-9a-f]{12}$/);
  assert.notEqual(newId('job'), newId('job'));
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/store.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `swarm/store.js`.

- [ ] **Step 3: Implement**

Create `swarm/schema.js`:

```js
// @ts-check
/**
 * The blackboard schema. One SQLite database per repository, at
 * `.swarm/swarm.db`, written only by the broker process. Status lists
 * include the states later phases use (epic planning, approval), so adding
 * those phases needs no table rebuild.
 */

export const SCHEMA_VERSION = 1;

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  plan_path TEXT NOT NULL,
  base_sha TEXT NOT NULL,
  run_branch TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN
    ('PLANNING','AWAITING_APPROVAL','EXECUTING','PAUSED','INTEGRATING','DONE','FAILED','CANCELLED')),
  reason TEXT,
  budget_json TEXT NOT NULL DEFAULT '{}',
  spent_micros INTEGER NOT NULL DEFAULT 0,
  spent_tokens INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS epics (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  branch TEXT NOT NULL,
  fork_sha TEXT NOT NULL,
  tip_sha TEXT NOT NULL,
  final_head TEXT,
  final_findings TEXT,
  status TEXT NOT NULL CHECK (status IN
    ('BLOCKED','PLANNING','EXECUTING','FINAL_REVIEW','FINAL_FIX','FINAL_RE_REVIEW',
     'INTEGRATING','INTEGRATED','ESCALATED','ABORTED')),
  reason TEXT,
  updated_at INTEGER NOT NULL,
  UNIQUE (run_id, slug)
);

CREATE TABLE IF NOT EXISTS epic_deps (
  epic_id TEXT NOT NULL REFERENCES epics(id),
  depends_on_epic_id TEXT NOT NULL REFERENCES epics(id),
  PRIMARY KEY (epic_id, depends_on_epic_id)
);

CREATE TABLE IF NOT EXISTS contracts (
  run_id TEXT NOT NULL REFERENCES runs(id),
  glob TEXT NOT NULL,
  PRIMARY KEY (run_id, glob)
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  epic_id TEXT NOT NULL REFERENCES epics(id),
  n INTEGER NOT NULL,
  title TEXT NOT NULL,
  brief TEXT NOT NULL,
  write_globs TEXT NOT NULL,
  read_globs TEXT NOT NULL DEFAULT '[]',
  verify_cmd TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN
    ('BLOCKED','READY','IMPLEMENTING','IN_REVIEW','FIXING','QUEUED','MERGED','ESCALATED','CANCELLED')),
  reason TEXT,
  fix_round INTEGER NOT NULL DEFAULT 0,
  fork_sha TEXT,
  head_sha TEXT,
  agent_session TEXT,
  agent_node TEXT,
  report TEXT,
  findings TEXT,
  queued_at INTEGER,
  updated_at INTEGER NOT NULL,
  UNIQUE (epic_id, n)
);

CREATE TABLE IF NOT EXISTS task_deps (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  depends_on_task_id TEXT NOT NULL REFERENCES tasks(id),
  PRIMARY KEY (task_id, depends_on_task_id)
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  epic_id TEXT REFERENCES epics(id),
  task_id TEXT REFERENCES tasks(id),
  kind TEXT NOT NULL CHECK (kind IN
    ('IMPLEMENT','FIX','REVIEW','RE_REVIEW','FINAL_REVIEW','FINAL_FIX',
     'PLAN_EPIC','ADJUDICATE','ARCHITECT_DECISION')),
  agent TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('BLOCKED','READY','LEASED','DONE','FAILED','CANCELLED')),
  priority INTEGER NOT NULL DEFAULT 0,
  input_json TEXT NOT NULL,
  output_json TEXT,
  lease_node TEXT,
  lease_epoch INTEGER NOT NULL DEFAULT 0,
  lease_expires_at INTEGER,
  deadline_at INTEGER,
  infra_retries INTEGER NOT NULL DEFAULT 0,
  result_ref TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_ready ON jobs (status, priority DESC, created_at);

CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  credential_hash TEXT,
  is_local INTEGER NOT NULL DEFAULT 0,
  trusted_integrator INTEGER NOT NULL DEFAULT 0,
  slots_json TEXT NOT NULL DEFAULT '{}',
  max_agent_jobs INTEGER NOT NULL,
  max_verify INTEGER NOT NULL,
  versions_json TEXT NOT NULL DEFAULT '{}',
  last_seen_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ONLINE','DRAINING','OFFLINE','REVOKED'))
);

CREATE TABLE IF NOT EXISTS usage (
  job_id TEXT NOT NULL REFERENCES jobs(id),
  node_id TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cost_micros INTEGER,
  at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_run ON events (run_id, seq);
`;
```

Create `swarm/store.js`:

```js
// @ts-check
/**
 * The blackboard store: a thin layer over `node:sqlite`. The broker is the
 * only writer, so transactions are plain `BEGIN IMMEDIATE` blocks with no
 * retry logic; `busy_timeout` covers readers such as tests and `status`.
 */
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_SQL, SCHEMA_VERSION } from './schema.js';

/**
 * @typedef {object} Store
 * @property {(sql: string, ...params: any[]) => any} get
 * @property {(sql: string, ...params: any[]) => any[]} all
 * @property {(sql: string, ...params: any[]) => { changes: number | bigint, lastInsertRowid: number | bigint }} run
 * @property {<T>(fn: () => T) => T} tx
 * @property {() => void} close
 */

/**
 * Open (creating if needed) the blackboard at `file`.
 * @param {string} file
 * @returns {Store}
 */
export const openStore = (file) => {
  const db = new DatabaseSync(file);
  db.exec(
    'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; ' +
      'PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;',
  );
  migrate(db);

  /** @type {Map<string, any>} */
  const statements = new Map();
  const prepare = (/** @type {string} */ sql) => {
    let statement = statements.get(sql);
    if (!statement) {
      statement = db.prepare(sql);
      statements.set(sql, statement);
    }
    return statement;
  };

  let depth = 0;
  return {
    get: (sql, ...params) => prepare(sql).get(...params),
    all: (sql, ...params) => prepare(sql).all(...params),
    run: (sql, ...params) => prepare(sql).run(...params),
    tx: (fn) => {
      if (depth > 0) return fn();
      db.exec('BEGIN IMMEDIATE');
      depth += 1;
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      } finally {
        depth -= 1;
      }
    },
    close: () => db.close(),
  };
};

/** @param {DatabaseSync} db */
const migrate = (db) => {
  db.exec(SCHEMA_SQL);
  const row = /** @type {{ value: string } | undefined} */ (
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

Create `swarm/ids.js`:

```js
// @ts-check
import crypto from 'node:crypto';

/** A short random id with a readable prefix: `job_3f9a1c0b2d4e`. */
export const newId = (/** @type {string} */ prefix) =>
  `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
```

Create `tests/swarm/run-tests.sh` (then `chmod +x`):

```bash
#!/usr/bin/env bash
# Run the swarm layer's tests: unit tests and the end-to-end runs.
set -euo pipefail
cd "$(dirname "$0")/../.."

version=$(node --version)
major=${version#v}
major=${major%%.*}
minor=${version#v*.}
minor=${minor%%.*}
if [ "$major" -lt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -lt 13 ]; }; then
  echo "superswarm needs Node >= 22.13, found ${version}" >&2
  exit 1
fi

exec node --disable-warning=ExperimentalWarning --test --test-concurrency=1 tests/swarm/*.test.mjs
```

In `.github/workflows/tests.yml`, add this step to the `tests` job, directly after "OpenCode plugin tests":

```yaml
      - name: Swarm tests
        run: bash tests/swarm/run-tests.sh
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bash tests/swarm/run-tests.sh`
Expected: PASS (config and store tests).

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npx prettier --write swarm tests/swarm && npm run format:check && bash scripts/lint-shell.sh --all
git add swarm/schema.js swarm/store.js swarm/ids.js tests/swarm/store.test.mjs tests/swarm/run-tests.sh .github/workflows/tests.yml
git commit -m "feat(swarm): add the SQLite blackboard store and schema"
```

---

### Task 3: Plan parser

**Files:**
- Create: `swarm/plan.js`
- Test: `tests/swarm/plan.test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces (from `swarm/plan.js`):
  - `parsePlan(text: string): Plan`, where `Plan = { title: string, tasks: PlanTask[] }` and `PlanTask = { n: number, title: string, brief: string, writeGlobs: string[], readGlobs: string[], verify: string | null, deps: number[] }`. Tasks are sorted by `n`. `brief` is the task's full section text, extracted with the same rule as `skills/subagent-driven-development/scripts/task-brief`.
  - `class PlanError extends Error`, thrown for: no task headings, a duplicate task number, a task without `Files:` entries, a dependency on an unknown task or on itself, or a cycle.
  - `criticalPathLengths(tasks: PlanTask[]): Map<number, number>`: for each task, the number of tasks on the longest chain from it to the end of the plan, itself included. A task nothing depends on has length 1.

The format follows `skills/writing-plans/SKILL.md`. Task headings are `### Task N: Title` outside code fences. File entries are `- Create|Modify|Test|Delete: \`path\``, with an optional `:lines` suffix that is stripped. Dependencies come from the `## Task Order & Dependencies` table, column 3 ("Depends on"): `—`, `-` or empty means none. An optional per-task check is a line `**Verify:** \`command\``.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/plan.test.mjs`:

````js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePlan, PlanError, criticalPathLengths } from '../../swarm/plan.js';

const PLAN = `# Demo Implementation Plan

**Goal:** demo

## Task Order & Dependencies

| Task | Agent | Depends on | Parallel with | Shared-file note |
|---|---|---|---|---|
| 1 — Model | implementer | — | 2 | — |
| 2 — Config | implementer | — | 1 | — |
| 3 — API | implementer | 1, 2 | — | — |

---

### Task 1: Model

**Files:**
- Create: \`src/model.js\`
- Test: \`tests/model.test.js\`

**Verify:** \`npm test -- model\`

\`\`\`md
### Task 9: Not a real task
- Create: \`nope.js\`
\`\`\`

### Task 2: Config

**Files:**
- Modify: \`src/config.js:10-20\`

### Task 3: API

**Files:**
- Create: \`src/api/**\`
`;

test('parses tasks, files, verify lines and dependencies', () => {
  const plan = parsePlan(PLAN);
  assert.equal(plan.title, 'Demo Implementation Plan');
  assert.deepEqual(
    plan.tasks.map((t) => t.n),
    [1, 2, 3],
  );
  const [t1, t2, t3] = plan.tasks;
  assert.equal(t1.title, 'Model');
  assert.deepEqual(t1.writeGlobs, ['src/model.js', 'tests/model.test.js']);
  assert.equal(t1.verify, 'npm test -- model');
  assert.ok(t1.brief.startsWith('### Task 1: Model'));
  assert.ok(t1.brief.includes('Task 9: Not a real task'), 'fenced text stays in the brief');
  assert.deepEqual(t2.writeGlobs, ['src/config.js']);
  assert.equal(t2.verify, null);
  assert.deepEqual(t3.deps, [1, 2]);
  assert.deepEqual(t1.deps, []);
  assert.deepEqual(t1.readGlobs, []);
});

test('a plan without a dependency table has no dependencies', () => {
  const plan = parsePlan(
    '# P\n\n### Task 1: A\n- Create: `a.js`\n\n### Task 2: B\n- Create: `b.js`\n',
  );
  assert.deepEqual(
    plan.tasks.map((t) => t.deps),
    [[], []],
  );
});

test('rejects plans the swarm cannot schedule', () => {
  assert.throws(() => parsePlan('# Empty\n'), PlanError);
  assert.throws(() => parsePlan('# P\n### Task 1: A\nno files here\n'), /Task 1 has no Files/);
  assert.throws(
    () => parsePlan('# P\n### Task 1: A\n- Create: `a`\n### Task 1: B\n- Create: `b`\n'),
    /more than once/,
  );
  const table = (rows) =>
    `# P\n## Task Order & Dependencies\n| Task | Agent | Depends on |\n|---|---|---|\n${rows}\n` +
    '### Task 1: A\n- Create: `a`\n### Task 2: B\n- Create: `b`\n';
  assert.throws(() => parsePlan(table('| 1 | x | 7 |')), /unknown task 7/);
  assert.throws(() => parsePlan(table('| 1 | x | 1 |')), /itself/);
  assert.throws(() => parsePlan(table('| 1 | x | 2 |\n| 2 | x | 1 |')), /cycle/);
});

test('critical path lengths count the longest chain to the end', () => {
  const tasks = [
    { n: 1, deps: [] },
    { n: 2, deps: [1] },
    { n: 3, deps: [2] },
    { n: 4, deps: [] },
  ];
  const lengths = criticalPathLengths(/** @type {any} */ (tasks));
  assert.equal(lengths.get(1), 3);
  assert.equal(lengths.get(2), 2);
  assert.equal(lengths.get(3), 1);
  assert.equal(lengths.get(4), 1);
});
````

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/plan.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `swarm/plan.js`.

- [ ] **Step 3: Implement**

Create `swarm/plan.js`:

```js
// @ts-check
/**
 * Read a superagent implementation plan (skills/writing-plans) into the
 * tasks a swarm run schedules. Pure: text in, data out.
 */

/**
 * @typedef {{ n: number, title: string, brief: string, writeGlobs: string[], readGlobs: string[], verify: string | null, deps: number[] }} PlanTask
 * @typedef {{ title: string, tasks: PlanTask[] }} Plan
 */

export class PlanError extends Error {}

const FENCE = /^```/;
const TASK_HEADING = /^#+[ \t]+Task[ \t]+(\d+)\b[ \t]*[:.\-—]?[ \t]*(.*)$/;
const ANY_HEADING = /^#+\s/;
const DEPS_HEADING = /^#+\s+Task Order & Dependencies\s*$/;
const FILE_LINE = /^\s*[-*]\s*(?:Create|Modify|Test|Delete):\s*`([^`]+)`/;
const VERIFY_LINE = /^\*\*Verify:\*\*\s*`([^`]+)`/;

/**
 * @param {string} text
 * @returns {Plan}
 */
export const parsePlan = (text) => {
  const lines = text.split('\n');
  const titleLine = lines.find((line) => /^#\s+/.test(line));
  const title = titleLine ? titleLine.replace(/^#\s+/, '').trim() : 'Untitled plan';

  /** @type {{ n: number, title: string, lines: string[], files: string[], verify: string | null }[]} */
  const sections = [];
  /** @type {Map<number, number[]>} */
  const deps = new Map();
  let inFence = false;
  let inDeps = false;
  /** @type {(typeof sections)[number] | null} */
  let current = null;

  for (const line of lines) {
    if (FENCE.test(line)) {
      inFence = !inFence;
      current?.lines.push(line);
      continue;
    }
    if (!inFence) {
      const heading = line.match(TASK_HEADING);
      if (heading) {
        current = {
          n: Number(heading[1]),
          title: heading[2].trim(),
          lines: [],
          files: [],
          verify: null,
        };
        sections.push(current);
        inDeps = false;
      } else if (DEPS_HEADING.test(line)) {
        inDeps = true;
        current = null;
        continue;
      } else if (ANY_HEADING.test(line) && !current) {
        inDeps = false;
      }
      if (inDeps && line.trim().startsWith('|')) readDepsRow(line, deps);
      if (current) {
        const file = line.match(FILE_LINE);
        if (file) current.files.push(file[1].replace(/:\d+(?:-\d+)?$/, ''));
        const verify = line.match(VERIFY_LINE);
        if (verify) current.verify = verify[1];
      }
    }
    current?.lines.push(line);
  }

  if (!sections.length) throw new PlanError('no "### Task N" headings found');
  const seen = new Set();
  for (const s of sections) {
    if (seen.has(s.n)) throw new PlanError(`Task ${s.n} appears more than once`);
    seen.add(s.n);
    if (!s.files.length) {
      throw new PlanError(
        `Task ${s.n} has no Files: entries; swarm tasks need them to lock and scope-check writes`,
      );
    }
  }

  /** @type {PlanTask[]} */
  const tasks = sections
    .map((s) => ({
      n: s.n,
      title: s.title,
      brief: trimTrailingBlank(s.lines).join('\n'),
      writeGlobs: [...new Set(s.files)],
      readGlobs: [],
      verify: s.verify,
      deps: deps.get(s.n) ?? [],
    }))
    .sort((a, b) => a.n - b.n);

  for (const t of tasks) {
    for (const d of t.deps) {
      if (d === t.n) throw new PlanError(`Task ${t.n} depends on itself`);
      if (!seen.has(d)) throw new PlanError(`Task ${t.n} depends on unknown task ${d}`);
    }
  }
  assertAcyclic(tasks);
  return { title, tasks };
};

/**
 * @param {string} line
 * @param {Map<number, number[]>} deps
 */
const readDepsRow = (line, deps) => {
  const cells = line
    .split('|')
    .slice(1, -1)
    .map((c) => c.trim());
  if (cells.length < 3) return;
  const task = cells[0].match(/^(\d+)/);
  if (!task) return;
  const numbers = cells[2].match(/\d+/g) ?? [];
  deps.set(Number(task[1]), [...new Set(numbers.map(Number))]);
};

/** @param {string[]} lines */
const trimTrailingBlank = (lines) => {
  let end = lines.length;
  while (end > 0 && /^\s*(---)?\s*$/.test(lines[end - 1])) end -= 1;
  return lines.slice(0, end);
};

/** @param {PlanTask[]} tasks */
const assertAcyclic = (tasks) => {
  const byN = new Map(tasks.map((t) => [t.n, t]));
  const state = new Map();
  const visit = (/** @type {number} */ n, /** @type {number[]} */ trail) => {
    if (state.get(n) === 'done') return;
    if (state.get(n) === 'active') {
      throw new PlanError(`dependency cycle: ${[...trail, n].join(' → ')}`);
    }
    state.set(n, 'active');
    for (const d of byN.get(n)?.deps ?? []) visit(d, [...trail, n]);
    state.set(n, 'done');
  };
  for (const t of tasks) visit(t.n, []);
};

/**
 * Longest chain from each task to the end of the plan, itself included.
 * The scheduler leases longer chains first.
 * @param {Pick<PlanTask, 'n' | 'deps'>[]} tasks
 * @returns {Map<number, number>}
 */
export const criticalPathLengths = (tasks) => {
  /** @type {Map<number, number[]>} */
  const dependents = new Map(tasks.map((t) => [t.n, []]));
  for (const t of tasks) for (const d of t.deps) dependents.get(d)?.push(t.n);
  /** @type {Map<number, number>} */
  const memo = new Map();
  const length = (/** @type {number} */ n) => {
    const cached = memo.get(n);
    if (cached !== undefined) return cached;
    const next = dependents.get(n) ?? [];
    const value = 1 + (next.length ? Math.max(...next.map(length)) : 0);
    memo.set(n, value);
    return value;
  };
  return new Map(tasks.map((t) => [t.n, length(t.n)]));
};
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/plan.test.mjs`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npx prettier --write swarm tests/swarm && npm run format:check
git add swarm/plan.js tests/swarm/plan.test.mjs
git commit -m "feat(swarm): parse superagent plans into schedulable tasks"
```

---

### Task 4: Git helpers and exchange repo

**Files:**
- Create: `swarm/git.js`
- Create: `swarm/exchange.js`
- Create: `tests/swarm/helpers/git-fixture.mjs`
- Test: `tests/swarm/exchange.test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - From `swarm/git.js`:
    - `git(cwd: string, args: string[], opts?: { allowFail?: boolean, input?: string, env?: object }): Promise<{ stdout: string, stderr: string, code: number }>`. It rejects with `GitError` on a non-zero exit unless `allowFail` is set. Every call carries `-c user.name=superswarm -c user.email=superswarm@localhost` and `GIT_TERMINAL_PROMPT=0`.
    - `gitOut(cwd, args): Promise<string>`: trimmed stdout.
    - `isAncestor(cwd, ancestor, descendant): Promise<boolean>`.
    - `class GitError extends Error { args; code; stderr }`.
  - From `swarm/exchange.js`:
    - Ref names: `runBranch(runId)` = `swarm/<run>`, `epicBranch(runId, slug)` = `swarm-epic/<run>/<slug>`, `jobRef(runId, jobId, epoch)` = `refs/swarm/<run>/j/<job>/<epoch>`.
    - `exchangePath(swarmDir)`: `<swarmDir>/exchange.git`.
    - `ensureExchange({ repoRoot, swarmDir }): Promise<string>`. It creates the bare repo with `clone --bare --local --no-tags` and sets `uploadpack.allowFilter`, `uploadpack.allowAnySHA1InWant` and `gc.auto=0`. It returns the repo's path.
    - `fetchBase({ exchange, repoRoot, runId }): Promise<string>`. It fetches the user's `HEAD` into `refs/swarm/<run>/base` and returns its SHA.
    - `createRunRefs({ exchange, runId, baseSha, epicSlug }): Promise<void>`. It creates the run and epic branches at `baseSha` and fails if either exists.
    - `casRef(exchange, ref, newSha, oldSha): Promise<boolean>`.
    - `syncBack({ repoRoot, exchange, runId }): Promise<void>`. It fetches `swarm/<run>` into the user's repo.
  - From `tests/swarm/helpers/git-fixture.mjs`:
    - `tmpDir(prefix): string`.
    - `makeRepo(): Promise<string>`: a repo on branch `main` with one commit of `README.md`.
    - `writeFile(dir, rel, text): void`, which creates parent directories.
    - `commitAll(dir, message): Promise<string>`, which returns the new HEAD SHA.

- [ ] **Step 1: Write the fixture helper and the failing test**

Create `tests/swarm/helpers/git-fixture.mjs`:

```js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, gitOut } from '../../../swarm/git.js';

export const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));

export const writeFile = (dir, rel, text) => {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

export const commitAll = async (dir, message) => {
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '--allow-empty', '-m', message]);
  return gitOut(dir, ['rev-parse', 'HEAD']);
};

export const makeRepo = async () => {
  const dir = tmpDir('swarm-repo');
  await git(dir, ['init', '-q', '-b', 'main']);
  writeFile(dir, 'README.md', 'hello\n');
  await commitAll(dir, 'init');
  return dir;
};
```

Create `tests/swarm/exchange.test.mjs`:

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
} from '../../swarm/exchange.js';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

test('ref names never nest a branch under another branch', () => {
  assert.equal(runBranch('r1'), 'swarm/r1');
  assert.equal(epicBranch('r1', 'main'), 'swarm-epic/r1/main');
  assert.equal(jobRef('r1', 'job_a', 2), 'refs/swarm/r1/j/job_a/2');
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/exchange.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `swarm/git.js`.

- [ ] **Step 3: Implement**

Create `swarm/git.js`:

```js
// @ts-check
/** Run git. The only place swarm code spawns it. */
import { execFile } from 'node:child_process';

export class GitError extends Error {
  /**
   * @param {string[]} args
   * @param {number} code
   * @param {string} stderr
   */
  constructor(args, code, stderr) {
    const tail = stderr.trim().split('\n').slice(-5).join('\n');
    super(`git ${args.join(' ')} failed (${code}): ${tail}`);
    this.args = args;
    this.code = code;
    this.stderr = stderr;
  }
}

const IDENTITY = ['-c', 'user.name=superswarm', '-c', 'user.email=superswarm@localhost'];

/**
 * @param {string} cwd
 * @param {string[]} args
 * @param {{ allowFail?: boolean, input?: string, env?: Record<string, string> }} [opts]
 * @returns {Promise<{ stdout: string, stderr: string, code: number }>}
 */
export const git = (cwd, args, { allowFail = false, input, env } = {}) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      [...IDENTITY, ...args],
      {
        cwd,
        maxBuffer: 256 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        if (error && !allowFail) reject(new GitError(args, code, String(stderr)));
        else resolve({ stdout: String(stdout), stderr: String(stderr), code });
      },
    );
    if (input !== undefined) child.stdin?.end(input);
  });

/** Trimmed stdout of a git command that must succeed. */
export const gitOut = async (/** @type {string} */ cwd, /** @type {string[]} */ args) =>
  (await git(cwd, args)).stdout.trim();

/** Whether `ancestor` is reachable from `descendant`. */
export const isAncestor = async (
  /** @type {string} */ cwd,
  /** @type {string} */ ancestor,
  /** @type {string} */ descendant,
) =>
  (await git(cwd, ['merge-base', '--is-ancestor', ancestor, descendant], { allowFail: true }))
    .code === 0;
```

Create `swarm/exchange.js`:

```js
// @ts-check
/**
 * The exchange repo: a bare clone under `.swarm/` that holds every swarm
 * ref. Nodes fetch from and push to it; the user's own repository is only
 * ever written by `syncBack`, and only the `swarm/<run>` branch.
 */
import fs from 'node:fs';
import path from 'node:path';
import { git, gitOut } from './git.js';

export const runBranch = (/** @type {string} */ runId) => `swarm/${runId}`;
export const epicBranch = (/** @type {string} */ runId, /** @type {string} */ slug) =>
  `swarm-epic/${runId}/${slug}`;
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
 * Create the run branch and the epic branch at the base commit.
 * @param {{ exchange: string, runId: string, baseSha: string, epicSlug: string }} o
 */
export const createRunRefs = async ({ exchange, runId, baseSha, epicSlug }) => {
  await git(exchange, ['update-ref', `refs/heads/${runBranch(runId)}`, baseSha, '']);
  await git(exchange, ['update-ref', `refs/heads/${epicBranch(runId, epicSlug)}`, baseSha, '']);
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
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/exchange.test.mjs`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npx prettier --write swarm tests/swarm && npm run format:check
git add swarm/git.js swarm/exchange.js tests/swarm/helpers/git-fixture.mjs tests/swarm/exchange.test.mjs
git commit -m "feat(swarm): add git helpers and the exchange repo"
```

---

### Task 5: Gates, checks and setup

**Files:**
- Create: `swarm/gate.js`
- Create: `swarm/semaphore.js`
- Create: `swarm/setup.js`
- Test: `tests/swarm/gate.test.mjs`

**Interfaces:**
- Consumes: `globMatches` (Task 1), and `git` and `gitOut` (Task 4).
- Produces:
  - From `swarm/gate.js`:
    - `ALWAYS_PROTECTED: string[]` = `['.swarm/**', '.superagent/**']`.
    - `parseRawDiff(raw): { oldMode, newMode, status, paths: string[] }[]`, which parses `git diff --raw -z` output.
    - `scopeGuard({ cwd, base, head, writeGlobs, protectedGlobs?, maxChangedFiles? }): Promise<{ ok: boolean, violations: string[], files: string[] }>`. It works in a bare repo or a worktree.
    - `runCheck(command, { cwd, timeoutMs?, tailLines? }): Promise<{ ok, code, output, timedOut }>`. `output` is the last `tailLines` (default 100) lines of combined stdout and stderr.
    - `runCheckTwice(command, opts): Promise<{ ok, code, output, timedOut, flaky: boolean }>`. It runs once more after a failure that wasn't a timeout. `flaky` is true when the second run passes.
  - `createSemaphore(limit): { run<T>(fn: () => Promise<T>): Promise<T> }` from `swarm/semaphore.js`.
  - From `swarm/setup.js`, `runSetup({ dir, setup, setupCache, keyFiles, cacheRoot }): Promise<{ ok: boolean, skipped?: boolean, cached?: boolean, output?: string }>`. It does nothing when `setup` is null. Otherwise it reuses `setupCache` directories, cached under `cacheRoot/<key>`, where the key is a hash of the setup command and every key file present.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/gate.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, gitOut } from '../../swarm/git.js';
import { scopeGuard, runCheck, runCheckTwice, parseRawDiff } from '../../swarm/gate.js';
import { createSemaphore } from '../../swarm/semaphore.js';
import { runSetup } from '../../swarm/setup.js';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

const setupRepo = async () => {
  const repo = await makeRepo();
  writeFile(repo, 'src/a.js', 'a\n');
  const base = await commitAll(repo, 'base');
  return { repo, base };
};

test('changes inside the write globs pass', async () => {
  const { repo, base } = await setupRepo();
  writeFile(repo, 'src/b.js', 'b\n');
  const head = await commitAll(repo, 'task');
  const r = await scopeGuard({ cwd: repo, base, head, writeGlobs: ['src/**'] });
  assert.deepEqual(r, { ok: true, violations: [], files: ['src/b.js'] });
});

test('out-of-scope, renamed-away and protected paths are violations', async () => {
  const { repo, base } = await setupRepo();
  writeFile(repo, 'other.js', 'x\n');
  fs.mkdirSync(path.join(repo, 'lib'));
  await git(repo, ['mv', 'src/a.js', 'lib/a.js']);
  writeFile(repo, '.github/workflows/ci.yml', 'on: push\n');
  writeFile(repo, '.superagent/notes.md', 'n\n');
  const head = await commitAll(repo, 'task');
  const r = await scopeGuard({
    cwd: repo,
    base,
    head,
    writeGlobs: ['src/**', '.github/**', '.superagent/**'],
    protectedGlobs: ['.github/**'],
  });
  assert.equal(r.ok, false);
  assert.ok(r.violations.includes("outside this task's Files: other.js"));
  assert.ok(r.violations.includes("outside this task's Files: lib/a.js"), 'rename target checked');
  assert.ok(r.violations.includes('protected path: .github/workflows/ci.yml'));
  assert.ok(r.violations.includes('protected path: .superagent/notes.md'));
});

test('merge commits and oversized diffs are violations', async () => {
  const { repo, base } = await setupRepo();
  await git(repo, ['checkout', '-q', '-b', 'side']);
  writeFile(repo, 'src/side.js', 's\n');
  await commitAll(repo, 'side');
  await git(repo, ['checkout', '-q', 'main']);
  writeFile(repo, 'src/main.js', 'm\n');
  await commitAll(repo, 'main');
  await git(repo, ['merge', '-q', '--no-ff', '--no-edit', 'side']);
  const head = await gitOut(repo, ['rev-parse', 'HEAD']);
  const r = await scopeGuard({ cwd: repo, base, head, writeGlobs: ['src/**'], maxChangedFiles: 1 });
  assert.ok(r.violations.some((v) => v.startsWith('merge commits are not allowed')));
  assert.ok(r.violations.includes('2 files changed; the limit is 1'));
});

test('parseRawDiff reads renames as two paths', () => {
  const raw = ':100644 100644 aaa bbb R100\0old.js\0new.js\0:000000 100644 000 ccc A\0x.js\0';
  assert.deepEqual(parseRawDiff(raw), [
    { oldMode: '100644', newMode: '100644', status: 'R100', paths: ['old.js', 'new.js'] },
    { oldMode: '000000', newMode: '100644', status: 'A', paths: ['x.js'] },
  ]);
});

test('runCheck reports success, failure with a tail, and timeouts', async () => {
  const cwd = tmpDir('swarm-check');
  assert.equal((await runCheck('true', { cwd })).ok, true);
  const fail = await runCheck('for i in 1 2 3; do echo line$i; done; exit 3', {
    cwd,
    tailLines: 2,
  });
  assert.equal(fail.ok, false);
  assert.equal(fail.code, 3);
  assert.equal(fail.output.trim(), 'line2\nline3');
  const slow = await runCheck('sleep 5', { cwd, timeoutMs: 200 });
  assert.equal(slow.timedOut, true);
  assert.equal(slow.ok, false);
});

test('runCheckTwice marks a pass on the second run as flaky', async () => {
  const cwd = tmpDir('swarm-flaky');
  const r = await runCheckTwice('test -f marker || { touch marker; exit 1; }', { cwd });
  assert.equal(r.ok, true);
  assert.equal(r.flaky, true);
  const solid = await runCheckTwice('exit 2', { cwd });
  assert.equal(solid.ok, false);
  assert.equal(solid.flaky, false);
});

test('the semaphore never exceeds its limit', async () => {
  const sem = createSemaphore(2);
  let active = 0;
  let peak = 0;
  const work = () =>
    sem.run(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 10));
      active -= 1;
    });
  await Promise.all(Array.from({ length: 8 }, work));
  assert.equal(peak, 2);
});

test('runSetup reuses cached directories for the same lockfiles', async () => {
  const cacheRoot = tmpDir('swarm-setup-cache');
  const counter = path.join(tmpDir('swarm-counter'), 'count');
  const setup = `echo run >> ${counter}; mkdir -p deps && echo ok > deps/x`;
  const one = tmpDir('swarm-wt1');
  const two = tmpDir('swarm-wt2');
  for (const dir of [one, two]) fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"v":1}');
  const opts = { setup, setupCache: ['deps'], keyFiles: ['package-lock.json'], cacheRoot };
  assert.equal((await runSetup({ dir: one, ...opts })).ok, true);
  const second = await runSetup({ dir: two, ...opts });
  assert.equal(second.cached, true);
  assert.equal(fs.readFileSync(path.join(two, 'deps/x'), 'utf8'), 'ok\n');
  assert.equal(fs.readFileSync(counter, 'utf8'), 'run\n', 'setup ran once');
  assert.equal((await runSetup({ dir: one, ...opts, setup: null })).skipped, true);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/gate.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `swarm/gate.js`.

- [ ] **Step 3: Implement**

Create `swarm/semaphore.js`:

```js
// @ts-check
/**
 * At most `limit` concurrent runs. A finishing run hands its slot straight
 * to the next waiter, so a new caller can never slip in between.
 * @param {number} limit
 */
export const createSemaphore = (limit) => {
  let active = 0;
  /** @type {(() => void)[]} */
  const queue = [];
  return {
    /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
    run: async (fn) => {
      if (active < limit) active += 1;
      else await new Promise((resolve) => queue.push(() => resolve(undefined)));
      try {
        return await fn();
      } finally {
        const next = queue.shift();
        if (next) next();
        else active -= 1;
      }
    },
  };
};
```

Create `swarm/gate.js`:

```js
// @ts-check
/**
 * Deterministic gates: the scope guard over a task's commits, and the
 * check commands (`verify`) run against a tree. No LLM is involved.
 */
import { spawn } from 'node:child_process';
import { git } from './git.js';
import { globMatches } from '../core/ownership.js';

export const ALWAYS_PROTECTED = ['.swarm/**', '.superagent/**'];

/**
 * Parse `git diff --raw -z` output.
 * @param {string} raw
 * @returns {{ oldMode: string, newMode: string, status: string, paths: string[] }[]}
 */
export const parseRawDiff = (raw) => {
  const parts = raw.split('\0');
  const out = [];
  for (let i = 0; i < parts.length; i += 1) {
    const meta = parts[i];
    if (!meta.startsWith(':')) continue;
    const [oldMode, newMode, , , status] = meta.slice(1).split(' ');
    const two = status.startsWith('R') || status.startsWith('C');
    const paths = two ? [parts[i + 1], parts[i + 2]] : [parts[i + 1]];
    i += two ? 2 : 1;
    out.push({ oldMode, newMode, status, paths });
  }
  return out;
};

/**
 * Check that the commits in `base..head` stay inside `writeGlobs`.
 * @param {{ cwd: string, base: string, head: string, writeGlobs: string[], protectedGlobs?: string[], maxChangedFiles?: number }} o
 */
export const scopeGuard = async ({
  cwd,
  base,
  head,
  writeGlobs,
  protectedGlobs = [],
  maxChangedFiles = 100,
}) => {
  /** @type {string[]} */
  const violations = [];
  const merges = (await git(cwd, ['rev-list', '--merges', `${base}..${head}`])).stdout.trim();
  if (merges) {
    violations.push(
      `merge commits are not allowed in a task's range: ${merges.split('\n').join(', ')}`,
    );
  }
  const raw = (await git(cwd, ['diff', '--raw', '-z', '-M', '--no-abbrev', base, head])).stdout;
  const entries = parseRawDiff(raw);
  const files = [...new Set(entries.flatMap((e) => e.paths))];
  if (files.length > maxChangedFiles) {
    violations.push(`${files.length} files changed; the limit is ${maxChangedFiles}`);
  }
  const protectedAll = [...ALWAYS_PROTECTED, ...protectedGlobs];
  for (const entry of entries) {
    if (entry.oldMode === '160000' || entry.newMode === '160000') {
      violations.push(`submodule change: ${entry.paths.join(' -> ')}`);
    }
    for (const p of entry.paths) {
      if (protectedAll.some((g) => globMatches(g, p))) violations.push(`protected path: ${p}`);
      else if (!writeGlobs.some((g) => globMatches(g, p))) {
        violations.push(`outside this task's Files: ${p}`);
      }
    }
  }
  return { ok: violations.length === 0, violations: [...new Set(violations)], files };
};

/**
 * Run a shell command, keeping the tail of its output.
 * @param {string} command
 * @param {{ cwd: string, timeoutMs?: number, tailLines?: number }} o
 * @returns {Promise<{ ok: boolean, code: number, output: string, timedOut: boolean }>}
 */
export const runCheck = (command, { cwd, timeoutMs = 20 * 60000, tailLines = 100 }) =>
  new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      detached: process.platform !== 'win32',
      env: { ...process.env, CI: '1' },
    });
    let out = '';
    const keep = (/** @type {Buffer} */ chunk) => {
      out += chunk.toString();
      if (out.length > 1_000_000) out = out.slice(-500_000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, timeoutMs);
    const finish = (/** @type {number} */ code) => {
      clearTimeout(timer);
      const output = out.replace(/\n$/, '').split('\n').slice(-tailLines).join('\n');
      resolve({ ok: code === 0 && !timedOut, code, output, timedOut });
    };
    child.on('error', (error) => {
      out += `\n${error.message}`;
      finish(-1);
    });
    child.on('close', (code) => finish(code ?? -1));
  });

/**
 * Run a check, and once more if it failed without timing out.
 * @param {string} command
 * @param {{ cwd: string, timeoutMs?: number, tailLines?: number }} opts
 */
export const runCheckTwice = async (command, opts) => {
  const first = await runCheck(command, opts);
  if (first.ok || first.timedOut) return { ...first, flaky: false };
  const second = await runCheck(command, opts);
  return { ...second, flaky: second.ok };
};
```

Create `swarm/setup.js`:

```js
// @ts-check
/**
 * Project setup for a fresh worktree (`swarm.setup`, e.g. `npm ci`), with
 * the directories it produces cached by the contents of the lockfiles.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { runCheck } from './gate.js';

/**
 * @param {{ dir: string, setup: string | null, setupCache?: string[], keyFiles?: string[], cacheRoot: string }} o
 * @returns {Promise<{ ok: boolean, skipped?: boolean, cached?: boolean, output?: string }>}
 */
export const runSetup = async ({ dir, setup, setupCache = [], keyFiles = [], cacheRoot }) => {
  if (!setup) return { ok: true, skipped: true };
  const hash = crypto.createHash('sha256').update(setup);
  for (const file of keyFiles) {
    const full = path.join(dir, file);
    if (fs.existsSync(full)) hash.update(`\0${file}\0`).update(fs.readFileSync(full));
  }
  const entry = path.join(cacheRoot, hash.digest('hex').slice(0, 20));
  const copy = { recursive: true, verbatimSymlinks: true };

  if (setupCache.length && setupCache.every((d) => fs.existsSync(path.join(entry, d)))) {
    for (const d of setupCache) fs.cpSync(path.join(entry, d), path.join(dir, d), copy);
    return { ok: true, cached: true };
  }

  const result = await runCheck(setup, { cwd: dir });
  if (result.ok && setupCache.length && !fs.existsSync(entry)) {
    const staging = `${entry}.tmp-${process.pid}-${Date.now()}`;
    for (const d of setupCache) {
      const source = path.join(dir, d);
      if (fs.existsSync(source)) fs.cpSync(source, path.join(staging, d), copy);
    }
    try {
      if (fs.existsSync(staging)) fs.renameSync(staging, entry);
    } catch {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
  return { ok: result.ok, output: result.output };
};
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/gate.test.mjs`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npx prettier --write swarm tests/swarm && npm run format:check
git add swarm/gate.js swarm/semaphore.js swarm/setup.js tests/swarm/gate.test.mjs
git commit -m "feat(swarm): add scope guard, check runner, semaphore and setup cache"
```

---

### Task 6: Scheduler core

**Files:**
- Create: `swarm/records.js`
- Create: `swarm/scheduler.js`
- Test: `tests/swarm/scheduler.test.mjs`

**Interfaces:**
- Consumes:
  - `Store` from `openStore` (Task 2), `newId` (Task 2) and the `SCHEMA_SQL` tables.
  - `Plan` and `criticalPathLengths` (Task 3).
  - `runBranch` and `epicBranch` (Task 4).
  - `globsOverlap` from `core/ownership.js` (existing).
- Produces:
  - From `swarm/records.js`. These are row helpers, all synchronous, and all must be called inside `store.tx`:
    - `AGENT_FOR`: `{ IMPLEMENT: 'implementer', FIX: 'implementer', FIX_DEEP: 'implementer-deep', REVIEW: 'task-reviewer', RE_REVIEW: 're-reviewer', FINAL_REVIEW: 'code-reviewer', FINAL_RE_REVIEW: 're-reviewer', FINAL_FIX: 'implementer-deep' }`.
    - `WRITE_KINDS`: a Set of `IMPLEMENT`, `FIX` and `FINAL_FIX`.
    - `REVIEW_BOOST = 1000`.
    - `UNMERGED_WORK = ['IMPLEMENTING', 'IN_REVIEW', 'FIXING', 'QUEUED']`.
    - `emit(store, at, runId, entity, entityId, type, payload?)`.
    - `insertJob(store, at, { runId, epicId?, taskId?, kind, agent, priority?, input? }) → jobId`.
    - Row updates: `setTask(store, at, id, fields)`, `setEpic(store, at, id, fields)` and `setRun(store, at, id, fields)`.
    - Row reads: `getTask(store, id)`, `getEpic(store, id)` and `getRun(store, id)`.
    - `readJob(row) → row & { input, output }`.
    - `implementInput(taskRow) → { n, title, brief, writeGlobs, verify }`.
    - Escalation: `escalateTask(store, at, taskId, reason)` and `escalateEpic(store, at, epicId, reason)`. Both cancel the entity's open jobs and then call `checkRunStall`.
    - `checkRunStall(store, at, runId)` pauses an `EXECUTING` run that has nothing left to do but escalations.
  - From `swarm/scheduler.js`:
    - `LOCAL_NODE_ID = 'local'`.
    - `newRunId(planPath) → '<slug>-<6 hex>'`.
    - `class StaleLeaseError extends Error { status = 409 }`.
    - `createScheduler({ store, now?, leaseMs, deadlinesMin, maxInfraRetries?, affinityMs?, applyResult? })`. It returns the methods below.
      - Runs: `createRun({ runId?, planPath, plan, baseSha }) → runId`, plus `pauseRun(runId)`, `resumeRun(runId)` and `cancelRun(runId)`.
      - Leasing: `lease(nodeId, capacity) → LeasedJob[]`, `heartbeat(nodeId, [{ id, epoch }]) → { renewed: string[], lost: string[] }`, `complete(nodeId, jobId, epoch, result)` and `failJob(nodeId, jobId, epoch, error)`.
      - Recovery: `reap() → number` and `recoverAfterRestart(graceMs) → { requeued, extended }`.
      - Nodes and reporting: `registerNode({ id?, name, isLocal, maxAgentJobs, maxVerify, versions }) → nodeId` and `status() → RunSnapshot[]`.
  - `LeasedJob = { id, epoch, kind, agent, runId, epicId, taskId, input, deadlineAt }`. For `IMPLEMENT`, leasing sets `input.startSha = input.forkSha` = the epic tip, or the task's existing `fork_sha` when the job is re-leased.
  - `applyResult({ store, at, job, result })` is called inside `complete`'s transaction with the finished job row (`lease_node` set). Task 7 supplies the real one.

The scheduler is synchronous: every method is one SQLite transaction. The
broker is the only caller.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/scheduler.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../../swarm/store.js';
import { createScheduler, StaleLeaseError, newRunId } from '../../swarm/scheduler.js';

const BASE = 'a'.repeat(40);
const task = (n, writeGlobs, deps = []) => ({
  n,
  title: `T${n}`,
  brief: `### Task ${n}: T${n}`,
  writeGlobs,
  readGlobs: [],
  verify: null,
  deps,
});

const setup = (tasks, opts = {}) => {
  const clock = { t: 1_000_000 };
  const results = [];
  const store = openStore(':memory:');
  const scheduler = createScheduler({
    store,
    now: () => clock.t,
    leaseMs: 90_000,
    deadlinesMin: { IMPLEMENT: 45, FIX: 45, REVIEW: 15 },
    applyResult: (r) => results.push(r),
    ...opts,
  });
  const runId = scheduler.createRun({
    runId: 'r1',
    planPath: 'docs/plan.md',
    plan: { title: 'Plan', tasks },
    baseSha: BASE,
  });
  return { store, scheduler, clock, results, runId };
};

test('newRunId is ref-safe and unique', () => {
  assert.match(
    newRunId('docs/superagent/plans/2026-12-09 My Plan!.md'),
    /^2026-12-09-my-plan-[0-9a-f]{6}$/,
  );
});

test('createRun blocks dependent tasks and queues roots by critical path', () => {
  const { store } = setup([task(1, ['a.js']), task(2, ['b.js'], [1]), task(3, ['c.js'])]);
  const rows = store.all('SELECT n, status, priority FROM tasks ORDER BY n');
  assert.deepEqual(
    rows.map((r) => [r.n, r.status, r.priority]),
    [
      [1, 'READY', 2],
      [2, 'BLOCKED', 1],
      [3, 'READY', 1],
    ],
  );
  assert.equal(store.get("SELECT COUNT(*) AS c FROM jobs WHERE kind = 'IMPLEMENT'").c, 2);
});

test('lease hands out the longest chain first and pins the fork', () => {
  const { scheduler, store } = setup([
    task(1, ['a.js']),
    task(2, ['b.js'], [1]),
    task(3, ['c.js']),
  ]);
  const [first] = scheduler.lease('local', 1);
  assert.equal(first.kind, 'IMPLEMENT');
  assert.equal(first.input.n, 1);
  assert.equal(first.input.startSha, BASE);
  assert.equal(first.input.forkSha, BASE);
  assert.equal(first.epoch, 1);
  const t1 = store.get('SELECT status, fork_sha FROM tasks WHERE n = 1');
  assert.deepEqual({ ...t1 }, { status: 'IMPLEMENTING', fork_sha: BASE });
  assert.equal(scheduler.lease('local', 5).length, 1, 'only task 3 is left ready');
});

test('overlapping write globs are never in flight together until merged', () => {
  // Task 4 depends on task 1, which gives task 1 the higher priority, so it leases first.
  const { scheduler, store } = setup([
    task(1, ['src/**']),
    task(2, ['src/a.js']),
    task(3, ['lib/x.js']),
    task(4, ['docs/x.md'], [1]),
  ]);
  const leased = scheduler
    .lease('local', 5)
    .map((j) => j.input.n)
    .sort();
  assert.deepEqual(leased, [1, 3]);
  store.run("UPDATE tasks SET status = 'QUEUED' WHERE n = 1");
  assert.equal(scheduler.lease('local', 5).length, 0, 'still locked while queued');
  store.run("UPDATE tasks SET status = 'MERGED' WHERE n = 1");
  assert.deepEqual(
    scheduler.lease('local', 5).map((j) => j.input.n),
    [2],
  );
});

test('a job preferring another node waits out the affinity window', () => {
  const { scheduler, store, clock } = setup([task(1, ['a.js'])]);
  store.run('DELETE FROM jobs');
  store.run(
    `INSERT INTO jobs (id, run_id, task_id, kind, agent, status, priority, input_json, created_at, updated_at)
     VALUES ('job_fix', 'r1', (SELECT id FROM tasks WHERE n = 1), 'FIX', 'implementer', 'READY', 5, ?, ?, ?)`,
    JSON.stringify({ writeGlobs: ['a.js'], preferNode: 'other' }),
    clock.t,
    clock.t,
  );
  assert.equal(scheduler.lease('local', 1).length, 0);
  clock.t += 61_000;
  assert.equal(scheduler.lease('local', 1)[0].id, 'job_fix');
});

test('heartbeat renews held leases and reports lost ones', () => {
  const { scheduler, clock } = setup([task(1, ['a.js'])]);
  const [job] = scheduler.lease('local', 1);
  clock.t += 60_000;
  assert.deepEqual(scheduler.heartbeat('local', [{ id: job.id, epoch: job.epoch }]), {
    renewed: [job.id],
    lost: [],
  });
  clock.t += 60_000;
  assert.equal(scheduler.reap(), 0, 'renewed lease has not expired');
  assert.deepEqual(scheduler.heartbeat('local', [{ id: job.id, epoch: job.epoch + 1 }]).lost, [
    job.id,
  ]);
});

test('complete fences stale epochs and applies results once', () => {
  const { scheduler, store, clock, results } = setup([task(1, ['a.js'])]);
  scheduler.registerNode({
    id: 'local',
    name: 'here',
    isLocal: true,
    maxAgentJobs: 4,
    maxVerify: 2,
    versions: {},
  });
  const [job] = scheduler.lease('local', 1);
  clock.t += 91_000;
  assert.equal(scheduler.reap(), 1);
  const [again] = scheduler.lease('local', 1);
  assert.equal(again.epoch, job.epoch + 1);
  assert.throws(
    () => scheduler.complete('local', job.id, job.epoch, { outcome: 'done' }),
    StaleLeaseError,
  );
  scheduler.complete('local', again.id, again.epoch, {
    outcome: 'done',
    usage: { model: 'm', inputTokens: 10, outputTokens: 5, costUsd: 0.25 },
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].job.lease_node, 'local');
  assert.equal(store.get('SELECT status FROM jobs WHERE id = ?', job.id).status, 'DONE');
  const run = store.get('SELECT spent_micros, spent_tokens FROM runs');
  assert.deepEqual({ ...run }, { spent_micros: 250000, spent_tokens: 15 });
});

test('too many infrastructure retries escalate and pause an idle run', () => {
  const { scheduler, store, clock } = setup([task(1, ['a.js'])]);
  for (let i = 0; i < 4; i += 1) {
    const [job] = scheduler.lease('local', 1);
    scheduler.failJob('local', job.id, job.epoch, 'runner crashed');
    clock.t += 1;
  }
  assert.equal(store.get('SELECT status FROM tasks').status, 'ESCALATED');
  const run = store.get('SELECT status, reason FROM runs');
  assert.equal(run.status, 'PAUSED');
  assert.match(run.reason, /task 1 .*infrastructure: node reported: runner crashed/);
});

test('after a restart, local leases requeue and remote ones get grace', () => {
  const { scheduler, store, clock } = setup([task(1, ['a.js']), task(2, ['b.js'])]);
  const [local] = scheduler.lease('local', 1);
  const [remote] = scheduler.lease('node_x', 1);
  assert.deepEqual(scheduler.recoverAfterRestart(120_000), { requeued: 1, extended: 1 });
  assert.equal(store.get('SELECT status FROM jobs WHERE id = ?', local.id).status, 'READY');
  const r = store.get('SELECT status, lease_expires_at FROM jobs WHERE id = ?', remote.id);
  assert.deepEqual({ ...r }, { status: 'LEASED', lease_expires_at: clock.t + 120_000 });
});

test('pause stops leasing; cancel cancels everything', () => {
  const { scheduler, store } = setup([task(1, ['a.js']), task(2, ['b.js'])]);
  scheduler.pauseRun('r1');
  assert.equal(scheduler.lease('local', 5).length, 0);
  scheduler.resumeRun('r1');
  const [job] = scheduler.lease('local', 1);
  scheduler.cancelRun('r1');
  assert.equal(store.get('SELECT status FROM runs').status, 'CANCELLED');
  assert.equal(store.get("SELECT COUNT(*) AS c FROM jobs WHERE status != 'CANCELLED'").c, 0);
  assert.deepEqual(scheduler.heartbeat('local', [{ id: job.id, epoch: job.epoch }]).lost, [job.id]);
});

test('status lists runs with their tasks and leased jobs', () => {
  const { scheduler } = setup([task(1, ['a.js'])]);
  scheduler.lease('local', 1);
  const [run] = scheduler.status();
  assert.equal(run.id, 'r1');
  assert.equal(run.tasks[0].status, 'IMPLEMENTING');
  assert.equal(run.leased.length, 1);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/scheduler.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `swarm/scheduler.js`.

- [ ] **Step 3: Implement**

Create `swarm/records.js`:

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
};
export const WRITE_KINDS = new Set(['IMPLEMENT', 'FIX', 'FINAL_FIX']);
export const REVIEW_BOOST = 1000;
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

/** The input of a task's IMPLEMENT job: everything a node needs, no DB access. */
export const implementInput = (/** @type {any} */ task) => ({
  n: task.n,
  title: task.title,
  brief: task.brief,
  writeGlobs: JSON.parse(task.write_globs),
  verify: task.verify_cmd,
});

/** @param {Store} store @param {number} at @param {string} taskId @param {string} reason */
export const escalateTask = (store, at, taskId, reason) => {
  const task = getTask(store, taskId);
  setTask(store, at, taskId, { status: 'ESCALATED', reason });
  store.run(
    `UPDATE jobs SET status = 'CANCELLED', updated_at = ?
     WHERE task_id = ? AND status IN ('BLOCKED', 'READY', 'LEASED')`,
    at,
    taskId,
  );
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
          + (SELECT COUNT(*) FROM epics WHERE run_id = ? AND status = 'INTEGRATING') AS c`,
    runId,
    runId,
    runId,
  ).c;
  if (active > 0) return;
  const stuck = store.all(
    `SELECT 'task ' || n AS what, id, reason FROM tasks WHERE run_id = ? AND status = 'ESCALATED'
     UNION ALL
     SELECT 'epic ' || slug AS what, id, reason FROM epics WHERE run_id = ? AND status = 'ESCALATED'`,
    runId,
    runId,
  );
  if (!stuck.length) return;
  const reason = `waiting on a human: ${stuck.map((s) => `${s.what} (${s.id}): ${s.reason}`).join('; ')}`;
  setRun(store, at, runId, { status: 'PAUSED', reason });
  emit(store, at, runId, 'RUN', runId, 'PAUSED', { reason });
};
```

Create `swarm/scheduler.js`:

```js
// @ts-check
/**
 * The scheduler: runs, leases, write locks, fencing and the reaper. Every
 * method is one synchronous SQLite transaction; the broker is the only caller.
 * What a finished job *means* is not decided here but in `applyResult`
 * (swarm/transitions.js).
 */
import path from 'node:path';
import crypto from 'node:crypto';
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
  getTask,
  getEpic,
  getRun,
  readJob,
  escalateTask,
  escalateEpic,
  checkRunStall,
} from './records.js';

export const LOCAL_NODE_ID = 'local';

export class StaleLeaseError extends Error {
  /** @param {string} jobId @param {number} epoch */
  constructor(jobId, epoch) {
    super(`job ${jobId} lease epoch ${epoch} is no longer held`);
    this.name = 'StaleLeaseError';
    this.status = 409;
  }
}

/** A ref-safe run id from the plan's file name. */
export const newRunId = (/** @type {string} */ planPath) => {
  const slug =
    path
      .basename(planPath, '.md')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'run';
  return `${slug}-${crypto.randomBytes(3).toString('hex')}`;
};

/**
 * @typedef {{ id: string, epoch: number, kind: string, agent: string, runId: string, epicId: string | null, taskId: string | null, input: any, deadlineAt: number }} LeasedJob
 * @param {{ store: import('./store.js').Store, now?: () => number, leaseMs: number, deadlinesMin: Record<string, number>, maxInfraRetries?: number, affinityMs?: number, applyResult?: (o: { store: any, at: number, job: any, result: any }) => void }} opts
 */
export const createScheduler = ({
  store,
  now = Date.now,
  leaseMs,
  deadlinesMin,
  maxInfraRetries = 3,
  affinityMs = 60_000,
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

  /** Write globs held by unmerged tasks (other than `exceptTaskId`) and running final fixes. */
  const heldLocks = (/** @type {string | null} */ exceptTaskId) => [
    ...store
      .all(
        `SELECT id, write_globs FROM tasks WHERE status IN (${UNMERGED_WORK.map(() => '?').join(', ')})`,
        ...UNMERGED_WORK,
      )
      .filter((row) => row.id !== exceptTaskId)
      .flatMap((row) => JSON.parse(row.write_globs)),
    ...store
      .all("SELECT input_json FROM jobs WHERE status = 'LEASED' AND kind = 'FINAL_FIX'")
      .flatMap((row) => JSON.parse(row.input_json).writeGlobs ?? []),
  ];

  /** @param {string} nodeId @param {number} capacity @returns {LeasedJob[]} */
  const lease = (nodeId, capacity) =>
    store.tx(() => {
      if (capacity <= 0) return [];
      const at = now();
      const rows = store.all(
        `SELECT j.* FROM jobs j JOIN runs r ON r.id = j.run_id
         WHERE j.status = 'READY' AND r.status = 'EXECUTING'
         ORDER BY j.priority DESC, j.created_at ASC, j.id ASC LIMIT 200`,
      );
      /** @type {LeasedJob[]} */
      const granted = [];
      for (const row of rows) {
        if (granted.length >= capacity) break;
        const job = readJob(row);
        const prefer = job.input.preferNode;
        if (prefer && prefer !== nodeId && at - job.created_at < affinityMs) continue;
        if (WRITE_KINDS.has(job.kind)) {
          const held = heldLocks(job.task_id);
          const globs = job.input.writeGlobs ?? [];
          if (globs.some((/** @type {string} */ g) => held.some((h) => globsOverlap(g, h))))
            continue;
        }
        let input = job.input;
        if (job.kind === 'IMPLEMENT') {
          const task = getTask(store, job.task_id);
          const fork = task.fork_sha ?? getEpic(store, job.epic_id).tip_sha;
          input = { ...input, startSha: fork, forkSha: fork };
          setTask(store, at, task.id, {
            status: 'IMPLEMENTING',
            fork_sha: fork,
            agent_node: nodeId,
          });
        }
        const epoch = job.lease_epoch + 1;
        const deadlineAt = at + (deadlinesMin[job.kind] ?? 45) * 60_000;
        store.run(
          `UPDATE jobs SET status = 'LEASED', lease_node = ?, lease_epoch = ?, lease_expires_at = ?,
             deadline_at = ?, input_json = ?, updated_at = ? WHERE id = ?`,
          nodeId,
          epoch,
          at + leaseMs,
          deadlineAt,
          JSON.stringify(input),
          at,
          job.id,
        );
        emit(store, at, job.run_id, 'JOB', job.id, 'LEASED', { nodeId, epoch, kind: job.kind });
        granted.push({
          id: job.id,
          epoch,
          kind: job.kind,
          agent: job.agent,
          runId: job.run_id,
          epicId: job.epic_id,
          taskId: job.task_id,
          input,
          deadlineAt,
        });
      }
      return granted;
    });

  /** @param {string} nodeId @param {{ id: string, epoch: number }[]} leases */
  const heartbeat = (nodeId, leases) =>
    store.tx(() => {
      const at = now();
      /** @type {string[]} */
      const renewed = [];
      /** @type {string[]} */
      const lost = [];
      for (const { id, epoch } of leases) {
        const r = store.run(
          `UPDATE jobs SET lease_expires_at = ?, updated_at = ?
           WHERE id = ? AND status = 'LEASED' AND lease_node = ? AND lease_epoch = ?`,
          at + leaseMs,
          at,
          id,
          nodeId,
          epoch,
        );
        (Number(r.changes) ? renewed : lost).push(id);
      }
      store.run('UPDATE nodes SET last_seen_at = ? WHERE id = ?', at, nodeId);
      return { renewed, lost };
    });

  /** The job row if `nodeId` still holds this lease epoch; otherwise StaleLeaseError. */
  const holdLease = (
    /** @type {string} */ nodeId,
    /** @type {string} */ jobId,
    /** @type {number} */ epoch,
  ) => {
    const row = store.get(
      "SELECT * FROM jobs WHERE id = ? AND status = 'LEASED' AND lease_node = ? AND lease_epoch = ?",
      jobId,
      nodeId,
      epoch,
    );
    if (!row) throw new StaleLeaseError(jobId, epoch);
    return readJob(row);
  };

  /** @param {any} job @param {number} at @param {string} reason */
  const infraRetry = (job, at, reason) => {
    const retries = job.infra_retries + 1;
    if (retries > maxInfraRetries) {
      store.run(
        "UPDATE jobs SET status = 'FAILED', infra_retries = ?, updated_at = ? WHERE id = ?",
        retries,
        at,
        job.id,
      );
      emit(store, at, job.run_id, 'JOB', job.id, 'FAILED', { reason });
      const why = `infrastructure: ${reason} (${retries} attempts)`;
      if (job.task_id) escalateTask(store, at, job.task_id, why);
      else if (job.epic_id) escalateEpic(store, at, job.epic_id, why);
      return;
    }
    store.run(
      `UPDATE jobs SET status = 'READY', lease_node = NULL, lease_expires_at = NULL, deadline_at = NULL,
         infra_retries = ?, updated_at = ? WHERE id = ?`,
      retries,
      at,
      job.id,
    );
    emit(store, at, job.run_id, 'JOB', job.id, 'REQUEUED', { reason, retries });
  };

  /** @param {string} nodeId @param {string} jobId @param {number} epoch @param {any} result */
  const complete = (nodeId, jobId, epoch, result) =>
    store.tx(() => {
      const at = now();
      const job = holdLease(nodeId, jobId, epoch);
      store.run(
        "UPDATE jobs SET status = 'DONE', output_json = ?, result_ref = ?, updated_at = ? WHERE id = ?",
        JSON.stringify(result),
        result.ref ?? null,
        at,
        jobId,
      );
      const usage = result.usage;
      if (usage) {
        const micros = Math.round((usage.costUsd ?? 0) * 1_000_000);
        const tokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
        store.run(
          `INSERT INTO usage (job_id, node_id, model, input_tokens, output_tokens, cost_micros, at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          jobId,
          nodeId,
          usage.model ?? 'unknown',
          usage.inputTokens ?? 0,
          usage.outputTokens ?? 0,
          micros,
          at,
        );
        store.run(
          'UPDATE runs SET spent_micros = spent_micros + ?, spent_tokens = spent_tokens + ? WHERE id = ?',
          micros,
          tokens,
          job.run_id,
        );
      }
      emit(store, at, job.run_id, 'JOB', jobId, 'DONE', { outcome: result.outcome });
      applyResult({ store, at, job: { ...job, status: 'DONE' }, result });
    });

  /** A node could not run the job (runner crash, setup failure): retry elsewhere or escalate. */
  const failJob = (
    /** @type {string} */ nodeId,
    /** @type {string} */ jobId,
    /** @type {number} */ epoch,
    /** @type {string} */ error,
  ) =>
    store.tx(() => {
      const at = now();
      const job = holdLease(nodeId, jobId, epoch);
      infraRetry(job, at, `node reported: ${String(error).split('\n')[0].slice(0, 300)}`);
    });

  /** Requeue jobs whose lease expired or whose deadline passed a lease period ago. */
  const reap = () =>
    store.tx(() => {
      const at = now();
      const rows = store.all(
        "SELECT * FROM jobs WHERE status = 'LEASED' AND (lease_expires_at < ? OR deadline_at < ?)",
        at,
        at - leaseMs,
      );
      for (const row of rows) {
        emit(store, at, row.run_id, 'JOB', row.id, 'LEASE_EXPIRED', { node: row.lease_node });
        infraRetry(
          readJob(row),
          at,
          row.lease_expires_at < at ? 'lease expired' : 'deadline passed',
        );
      }
      return rows.length;
    });

  /** The local node died with the broker; remote nodes get time to reconnect. */
  const recoverAfterRestart = (/** @type {number} */ graceMs) =>
    store.tx(() => {
      const at = now();
      const local = store.all(
        "SELECT * FROM jobs WHERE status = 'LEASED' AND lease_node = ?",
        LOCAL_NODE_ID,
      );
      for (const row of local) infraRetry(readJob(row), at, 'broker restarted');
      const extended = store.run(
        "UPDATE jobs SET lease_expires_at = ? WHERE status = 'LEASED' AND lease_node != ?",
        at + graceMs,
        LOCAL_NODE_ID,
      );
      return { requeued: local.length, extended: Number(extended.changes) };
    });

  /** @param {{ id?: string, name: string, isLocal: boolean, maxAgentJobs: number, maxVerify: number, versions: object }} info */
  const registerNode = ({ id = newId('node'), name, isLocal, maxAgentJobs, maxVerify, versions }) =>
    store.tx(() => {
      store.run(
        `INSERT INTO nodes (id, name, is_local, trusted_integrator, max_agent_jobs, max_verify, versions_json, last_seen_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ONLINE')
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, max_agent_jobs = excluded.max_agent_jobs,
           max_verify = excluded.max_verify, versions_json = excluded.versions_json,
           last_seen_at = excluded.last_seen_at, status = 'ONLINE'`,
        id,
        name,
        isLocal ? 1 : 0,
        isLocal ? 1 : 0,
        maxAgentJobs,
        maxVerify,
        JSON.stringify(versions ?? {}),
        now(),
      );
      return id;
    });

  const pauseRun = (/** @type {string} */ runId) =>
    store.tx(() => {
      const at = now();
      if (getRun(store, runId)?.status !== 'EXECUTING') return false;
      setRun(store, at, runId, { status: 'PAUSED', reason: 'paused by a human' });
      emit(store, at, runId, 'RUN', runId, 'PAUSED', { reason: 'paused by a human' });
      return true;
    });

  const resumeRun = (/** @type {string} */ runId) =>
    store.tx(() => {
      const at = now();
      if (getRun(store, runId)?.status !== 'PAUSED') return false;
      setRun(store, at, runId, { status: 'EXECUTING', reason: null });
      emit(store, at, runId, 'RUN', runId, 'RESUMED');
      checkRunStall(store, at, runId);
      return true;
    });

  const cancelRun = (/** @type {string} */ runId) =>
    store.tx(() => {
      const at = now();
      const run = getRun(store, runId);
      if (!run || ['DONE', 'CANCELLED'].includes(run.status)) return false;
      setRun(store, at, runId, { status: 'CANCELLED', reason: 'cancelled by a human' });
      store.run(
        `UPDATE jobs SET status = 'CANCELLED', updated_at = ?
         WHERE run_id = ? AND status IN ('BLOCKED', 'READY', 'LEASED')`,
        at,
        runId,
      );
      store.run(
        "UPDATE tasks SET status = 'CANCELLED', updated_at = ? WHERE run_id = ? AND status != 'MERGED'",
        at,
        runId,
      );
      store.run(
        "UPDATE epics SET status = 'ABORTED', updated_at = ? WHERE run_id = ? AND status != 'INTEGRATED'",
        at,
        runId,
      );
      emit(store, at, runId, 'RUN', runId, 'CANCELLED');
      return true;
    });

  /** A snapshot of the ten most recent runs, for `/swarm status`. */
  const status = () =>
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
        ),
        events: store.all(
          'SELECT type, entity, entity_id, payload, at FROM events WHERE run_id = ? ORDER BY seq DESC LIMIT 15',
          run.id,
        ),
      }));

  return {
    createRun,
    lease,
    heartbeat,
    complete,
    failJob,
    reap,
    recoverAfterRestart,
    registerNode,
    pauseRun,
    resumeRun,
    cancelRun,
    status,
  };
};
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --disable-warning=ExperimentalWarning --test tests/swarm/scheduler.test.mjs`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npx prettier --write swarm tests/swarm && npm run format:check
git add swarm/records.js swarm/scheduler.js tests/swarm/scheduler.test.mjs
git commit -m "feat(swarm): add the scheduler with leases, locks, fencing and reaping"
```

---

### Task 7: Transitions

**Files:**
- Create: `swarm/transitions.js`
- Test: `tests/swarm/transitions.test.mjs`

**Interfaces:**
- Consumes:
  - From `swarm/records.js` (Task 6): `AGENT_FOR`, `REVIEW_BOOST`, `emit`, `insertJob`, `setTask`, `setEpic`, `setRun`, `getTask`, `getEpic`, `getRun`, `escalateTask`, `escalateEpic`, `checkRunStall` and `implementInput`.
  - `createScheduler` (Task 6), in tests only.
- Produces (from `swarm/transitions.js`):
  - `MAX_FIX_ROUNDS = 5` and `RESUME_ROUNDS = 3`.
  - `applyJobResult({ store, at, job, result })`. Pass it to `createScheduler` as `applyResult`. The result shapes are:
    - Write jobs (`IMPLEMENT`, `FIX`, `FINAL_FIX`): `{ outcome: 'done' | 'gate_failed' | 'blocked' | 'timeout', headSha, ref, sessionID, report, findings, usage }`.
    - Review jobs (`REVIEW`, `RE_REVIEW`, `FINAL_REVIEW`): `{ outcome: 'approve' | 'changes' | 'unclear', findings, sessionID, usage }`.
  - `applyMergeResult(store, at, taskId, result)` opens its own transaction. `result` is one of:
    - `{ ok: true, mergeSha }`
    - `{ ok: false, conflict: true, files: string[] }`
    - `{ ok: false, verifyFailed: true, output }`
    - `{ ok: false, error }`
  - `applyIntegrateResult(store, at, epicId, result) → { runDone: boolean }` opens its own transaction. `result` is `{ ok: true, tipSha, runSha }` or `{ ok: false, output }`.
  - `retryEntity(store, at, id) → { kind: 'task' | 'epic', n? }`. It opens its own transaction and throws unless `id` is an escalated task or epic.
  - Integrator queries: `nextMergeCandidate(store) → task row | undefined` (the oldest `QUEUED` task of a run that is executing or paused) and `nextIntegration(store) → epic row | undefined` (an `INTEGRATING` epic).

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/transitions.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../../swarm/store.js';
import { createScheduler } from '../../swarm/scheduler.js';
import {
  applyJobResult,
  applyMergeResult,
  applyIntegrateResult,
  retryEntity,
  nextMergeCandidate,
  nextIntegration,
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

const setup = (tasks) => {
  const clock = { t: 1_000 };
  const store = openStore(':memory:');
  const s = createScheduler({
    store,
    now: () => clock.t,
    leaseMs: 90_000,
    deadlinesMin: {},
    applyResult: applyJobResult,
  });
  s.createRun({ runId: 'r1', planPath: 'p.md', plan: { title: 'P', tasks }, baseSha: SHA('0') });
  const taskRow = (n) => store.get('SELECT * FROM tasks WHERE n = ?', n);
  // Leased jobs wait in a pool until a test step asks for their kind.
  const pool = [];
  const leaseOne = (kind) => {
    pool.push(...s.lease('local', 10));
    const i = pool.findIndex((j) => !kind || j.kind === kind);
    assert.ok(i >= 0, `expected a ${kind ?? 'any'} job`);
    return pool.splice(i, 1)[0];
  };
  const finish = (job, result) => s.complete('local', job.id, job.epoch, result);
  return { store, s, clock, taskRow, leaseOne, finish };
};

test('implement → review → approve → queued → merged unblocks dependents', () => {
  const { store, taskRow, leaseOne, finish } = setup([task(1, ['a.js']), task(2, ['b.js'], [1])]);
  finish(leaseOne('IMPLEMENT'), {
    outcome: 'done',
    headSha: SHA('1'),
    sessionID: 'ses_1',
    report: 'r',
  });
  assert.equal(taskRow(1).status, 'IN_REVIEW');
  const review = leaseOne('REVIEW');
  assert.equal(review.agent, 'task-reviewer');
  assert.equal(review.input.base, SHA('0'));
  assert.equal(review.input.head, SHA('1'));
  finish(review, { outcome: 'approve', findings: 'ok' });
  assert.equal(taskRow(1).status, 'QUEUED');
  assert.equal(nextMergeCandidate(store).n, 1);
  applyMergeResult(store, 2_000, taskRow(1).id, { ok: true, mergeSha: SHA('m') });
  assert.equal(taskRow(1).status, 'MERGED');
  assert.equal(taskRow(2).status, 'READY');
  const t2 = leaseOne('IMPLEMENT');
  assert.equal(t2.input.forkSha, SHA('m'), 'dependents fork from the new epic tip');
});

test('fix rounds resume the implementer, then go deep, then escalate', () => {
  const { store, taskRow, leaseOne, finish, clock } = setup([task(1, ['a.js'])]);
  finish(leaseOne('IMPLEMENT'), { outcome: 'done', headSha: SHA('1'), sessionID: 'ses_1' });
  finish(leaseOne('REVIEW'), { outcome: 'changes', findings: 'F1' });
  for (let round = 1; round <= 5; round += 1) {
    clock.t += 120_000; // past the affinity window
    const fix = leaseOne('FIX');
    assert.equal(fix.input.round, round);
    if (round <= 3) {
      assert.equal(fix.agent, 'implementer');
      assert.equal(fix.input.resumeSession, 'ses_1');
    } else {
      assert.equal(fix.agent, 'implementer-deep');
      assert.equal(fix.input.resumeSession, null);
    }
    assert.equal(fix.input.forkSha, SHA('0'));
    finish(fix, { outcome: 'done', headSha: SHA(String(round + 1)), sessionID: 'ses_1' });
    const re = leaseOne('RE_REVIEW');
    assert.equal(re.input.fixBase, fix.input.startSha);
    finish(re, { outcome: 'changes', findings: `F${round + 1}` });
  }
  assert.equal(taskRow(1).status, 'ESCALATED');
  assert.match(taskRow(1).reason, /5 fix rounds/);
  const run = store.get('SELECT status, reason FROM runs');
  assert.equal(run.status, 'PAUSED');
  assert.match(run.reason, /waiting on a human: task 1/);
});

test('gate failures and timeouts become fix rounds; blocked escalates', () => {
  const { taskRow, leaseOne, finish } = setup([task(1, ['a.js']), task(2, ['b.js'])]);
  const jobs = [leaseOne('IMPLEMENT'), leaseOne('IMPLEMENT')];
  const [j1, j2] = jobs.sort((a, b) => a.input.n - b.input.n);
  finish(j1, { outcome: 'gate_failed', headSha: SHA('1'), findings: 'Scope check failed' });
  assert.equal(taskRow(1).status, 'FIXING');
  assert.equal(taskRow(1).findings, 'Scope check failed');
  finish(j2, { outcome: 'blocked', headSha: SHA('0'), report: 'Need the API key format\nmore' });
  assert.equal(taskRow(2).status, 'ESCALATED');
  assert.match(taskRow(2).reason, /Need the API key format/);
});

test('merge conflicts escalate; failed merged checks go back to fixing', () => {
  const { store, taskRow, leaseOne, finish } = setup([task(1, ['a.js']), task(2, ['b.js'])]);
  for (const job of [leaseOne('IMPLEMENT'), leaseOne('IMPLEMENT')]) {
    finish(job, { outcome: 'done', headSha: SHA('1'), sessionID: 's' });
  }
  for (const job of [leaseOne('REVIEW'), leaseOne('REVIEW')]) finish(job, { outcome: 'approve' });
  applyMergeResult(store, 3_000, taskRow(1).id, { ok: false, conflict: true, files: ['a.js'] });
  assert.equal(taskRow(1).status, 'ESCALATED');
  assert.match(taskRow(1).reason, /merge conflict in a.js/);
  applyMergeResult(store, 3_000, taskRow(2).id, { ok: false, verifyFailed: true, output: 'boom' });
  assert.equal(taskRow(2).status, 'FIXING');
  assert.match(taskRow(2).findings, /merged tree failed its check:\nboom/);
});

test('final review, one final fix, re-review, integration, done', () => {
  const { store, taskRow, leaseOne, finish } = setup([task(1, ['a.js']), task(2, ['src/**'])]);
  for (const job of [leaseOne('IMPLEMENT'), leaseOne('IMPLEMENT')]) {
    finish(job, { outcome: 'done', headSha: SHA('1') });
  }
  for (const job of [leaseOne('REVIEW'), leaseOne('REVIEW')]) finish(job, { outcome: 'approve' });
  applyMergeResult(store, 4_000, taskRow(1).id, { ok: true, mergeSha: SHA('a') });
  applyMergeResult(store, 4_000, taskRow(2).id, { ok: true, mergeSha: SHA('b') });
  const epic = () => store.get('SELECT * FROM epics');
  assert.equal(epic().status, 'FINAL_REVIEW');
  const final = leaseOne('FINAL_REVIEW');
  assert.equal(final.agent, 'code-reviewer');
  assert.deepEqual([final.input.base, final.input.head], [SHA('0'), SHA('b')]);
  finish(final, { outcome: 'changes', findings: 'naming' });
  const fix = leaseOne('FINAL_FIX');
  assert.deepEqual(fix.input.writeGlobs.sort(), ['a.js', 'src/**']);
  assert.equal(fix.input.startSha, SHA('b'));
  finish(fix, { outcome: 'done', headSha: SHA('c') });
  assert.equal(epic().status, 'FINAL_RE_REVIEW');
  const re = leaseOne('FINAL_REVIEW');
  assert.equal(re.agent, 're-reviewer');
  finish(re, { outcome: 'changes', findings: 'still naming' });
  assert.equal(epic().status, 'INTEGRATING');
  assert.equal(epic().final_head, SHA('c'));
  assert.ok(
    store.get("SELECT 1 AS x FROM events WHERE type = 'RULING'"),
    'residual findings ruled on',
  );
  assert.equal(nextIntegration(store).id, epic().id);
  assert.deepEqual(
    applyIntegrateResult(store, 5_000, epic().id, { ok: true, tipSha: SHA('c'), runSha: SHA('d') }),
    {
      runDone: true,
    },
  );
  assert.equal(store.get('SELECT status FROM runs').status, 'DONE');
});

test('an escalated task can be retried from scratch', () => {
  const { store, taskRow, leaseOne, finish } = setup([task(1, ['a.js'])]);
  finish(leaseOne('IMPLEMENT'), { outcome: 'blocked', report: 'stuck' });
  assert.equal(store.get('SELECT status FROM runs').status, 'PAUSED');
  assert.throws(() => retryEntity(store, 6_000, 'nope'), /no task or epic/);
  assert.deepEqual(retryEntity(store, 6_000, taskRow(1).id), { kind: 'task', n: 1 });
  assert.equal(taskRow(1).status, 'READY');
  assert.equal(taskRow(1).fork_sha, null);
  assert.equal(store.get('SELECT status FROM runs').status, 'EXECUTING');
  assert.equal(leaseOne('IMPLEMENT').input.n, 1);
  assert.throws(() => retryEntity(store, 6_000, taskRow(1).id), /only an escalated task/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --disable-warning=ExperimentalWarning --test tests/swarm/transitions.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `swarm/transitions.js`.

- [ ] **Step 3: Implement**

Create `swarm/transitions.js`:

```js
// @ts-check
/**
 * The task and epic state machine: what a finished job, a merge or an
 * integration means. Superagent's policy lives here: review after every
 * task, fix rounds 1–3 resume the implementer, 4–5 go to implementer-deep,
 * then escalate; one final review with one final fix round per epic.
 */
import {
  AGENT_FOR,
  REVIEW_BOOST,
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
      ...implementInput(task),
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
        .all('SELECT write_globs FROM tasks WHERE epic_id = ?', epic.id)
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
      verify: null,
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

const HANDLERS =
  /** @type {Record<string, (store: Store, at: number, job: any, r: any) => void>} */ ({
    IMPLEMENT: onWrite,
    FIX: onWrite,
    REVIEW: onReview,
    RE_REVIEW: onReview,
    FINAL_REVIEW: onFinalReview,
    FINAL_FIX: onFinalFix,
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

/** @param {Store} store @param {number} at @param {any} task */
const unblockDependents = (store, at, task) => {
  for (const { task_id: id } of store.all(
    'SELECT task_id FROM task_deps WHERE depends_on_task_id = ?',
    task.id,
  )) {
    const pending = store.get(
      `SELECT COUNT(*) AS c FROM task_deps d JOIN tasks t ON t.id = d.depends_on_task_id
       WHERE d.task_id = ? AND t.status != 'MERGED'`,
      id,
    ).c;
    const dependent = getTask(store, id);
    if (pending > 0 || dependent.status !== 'BLOCKED') continue;
    setTask(store, at, id, { status: 'READY' });
    insertJob(store, at, {
      runId: dependent.run_id,
      epicId: dependent.epic_id,
      taskId: id,
      kind: 'IMPLEMENT',
      agent: AGENT_FOR.IMPLEMENT,
      priority: dependent.priority,
      input: implementInput(dependent),
    });
  }
};

/** @param {Store} store @param {number} at @param {string} epicId */
const maybeFinishEpic = (store, at, epicId) => {
  const epic = getEpic(store, epicId);
  if (epic.status !== 'EXECUTING') return;
  const counts = store.get(
    "SELECT SUM(status = 'MERGED') AS merged, COUNT(*) AS total FROM tasks WHERE epic_id = ?",
    epicId,
  );
  if (counts.merged !== counts.total) return;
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
        .all('SELECT n, title FROM tasks WHERE epic_id = ? ORDER BY n', epicId)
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
      unblockDependents(store, at, task);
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
    setEpic(store, at, epicId, { status: 'INTEGRATED', tip_sha: result.tipSha ?? epic.tip_sha });
    emit(store, at, epic.run_id, 'EPIC', epicId, 'INTEGRATED', { runSha: result.runSha });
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
      setTask(store, at, id, {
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
      });
      insertJob(store, at, {
        runId: task.run_id,
        epicId: task.epic_id,
        taskId: id,
        kind: 'IMPLEMENT',
        agent: AGENT_FOR.IMPLEMENT,
        priority: task.priority,
        input: implementInput(task),
      });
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
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --disable-warning=ExperimentalWarning --test tests/swarm/transitions.test.mjs tests/swarm/scheduler.test.mjs`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npx prettier --write swarm tests/swarm && npm run format:check
git add swarm/transitions.js tests/swarm/transitions.test.mjs
git commit -m "feat(swarm): add the task and epic state machine"
```

---

### Task 8: Node workspace

**Files:**
- Create: `swarm/node/workspace.js`
- Test: `tests/swarm/workspace.test.mjs`

**Interfaces:**
- Consumes:
  - `git` and `gitOut` (Task 4).
  - `ensureExchange`, `fetchBase`, `createRunRefs` and `jobRef` (Task 4), in tests.
  - The git fixture helpers (Task 4).
- Produces (from `swarm/node/workspace.js`):
  - `repoKeyFor(originUrl): string`: 16 hex characters.
  - `createWorkspace({ home, originUrl, repoKey })`, which returns:
    - `prepare(jobId, sha): Promise<{ dir, scratch }>`. It creates a detached worktree at `sha` in `<home>/worktrees/<jobId>`. `scratch` is `<dir>/.superagent/swarm/<jobId>`, which the cache's `info/exclude` keeps out of git.
    - `head(dir): Promise<string>`.
    - `push(dir, ref): Promise<void>`, which pushes `HEAD:<ref>` to the origin.
    - `remove(jobId): Promise<void>`.
    - `cachePath: string`: `<home>/cache/<repoKey>.git`, a `--filter=blob:none` bare clone of `originUrl`.
  - Cache operations (clone, fetch, worktree add and remove) are serialized through one mutex per workspace.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/workspace.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { git, gitOut } from '../../swarm/git.js';
import { ensureExchange, fetchBase, createRunRefs, jobRef } from '../../swarm/exchange.js';
import { createWorkspace, repoKeyFor } from '../../swarm/node/workspace.js';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

const fixture = async () => {
  const repo = await makeRepo();
  const swarmDir = path.join(repo, '.swarm');
  const exchange = await ensureExchange({ repoRoot: repo, swarmDir });
  const base = await fetchBase({ exchange, repoRoot: repo, runId: 'r1' });
  await createRunRefs({ exchange, runId: 'r1', baseSha: base, epicSlug: 'main' });
  const originUrl = pathToFileURL(exchange).href;
  const ws = createWorkspace({
    home: tmpDir('swarm-home'),
    originUrl,
    repoKey: repoKeyFor(originUrl),
  });
  return { exchange, base, ws };
};

test('prepare checks out the sha with an ignored scratch directory', async () => {
  const { base, ws } = await fixture();
  const { dir, scratch } = await ws.prepare('job_1', base);
  assert.equal(await ws.head(dir), base);
  assert.equal(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), 'hello\n');
  assert.equal(scratch, path.join(dir, '.superagent', 'swarm', 'job_1'));
  fs.writeFileSync(path.join(scratch, 'brief.md'), 'brief');
  assert.equal(await gitOut(dir, ['status', '--porcelain']), '', 'scratch is ignored');
  assert.ok(fs.existsSync(path.join(ws.cachePath, 'HEAD')));
});

test('commits pushed from a worktree land on the job ref', async () => {
  const { exchange, base, ws } = await fixture();
  const { dir } = await ws.prepare('job_2', base);
  writeFile(dir, 'src/a.js', 'a\n');
  const head = await commitAll(dir, 'task');
  await ws.push(dir, jobRef('r1', 'job_2', 1));
  assert.equal(await gitOut(exchange, ['rev-parse', jobRef('r1', 'job_2', 1)]), head);
  await ws.remove('job_2');
  assert.equal(fs.existsSync(dir), false);
  const list = await gitOut(ws.cachePath, ['worktree', 'list']);
  assert.ok(!list.includes('job_2'));
});

test('concurrent prepares on one cache do not collide', async () => {
  const { base, ws } = await fixture();
  const dirs = await Promise.all(['a', 'b', 'c', 'd'].map((id) => ws.prepare(`job_${id}`, base)));
  assert.equal(new Set(dirs.map((d) => d.dir)).size, 4);
  for (const { dir } of dirs) assert.equal(await ws.head(dir), base);
});

test('prepare can check out a commit pushed by another job', async () => {
  const { base, ws } = await fixture();
  const one = await ws.prepare('job_x', base);
  writeFile(one.dir, 'x.txt', 'x\n');
  const head = await commitAll(one.dir, 'x');
  await ws.push(one.dir, jobRef('r1', 'job_x', 1));
  await ws.remove('job_x');
  const two = await ws.prepare('job_y', head);
  assert.equal(fs.readFileSync(path.join(two.dir, 'x.txt'), 'utf8'), 'x\n');
  await git(two.dir, ['status']);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/workspace.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `swarm/node/workspace.js`.

- [ ] **Step 3: Implement**

Create `swarm/node/workspace.js`:

```js
// @ts-check
/**
 * A node's view of a repository: one partial-clone cache of the exchange
 * repo, and one worktree per job. The local node reaches the exchange over
 * file://; a remote node (phase 3) uses the same code over HTTPS.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { git, gitOut } from '../git.js';

export const repoKeyFor = (/** @type {string} */ originUrl) =>
  crypto.createHash('sha256').update(originUrl).digest('hex').slice(0, 16);

const EXCLUDE_LINE = '/.superagent/swarm/';

/** @param {{ home: string, originUrl: string, repoKey: string }} o */
export const createWorkspace = ({ home, originUrl, repoKey }) => {
  const cachePath = path.join(home, 'cache', `${repoKey}.git`);
  const worktrees = path.join(home, 'worktrees');

  /** @type {Promise<unknown>} */
  let chain = Promise.resolve();
  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  const serial = (fn) => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  };

  /** @type {Promise<void> | null} */
  let ready = null;
  const ensureCache = () =>
    (ready ??= (async () => {
      if (!fs.existsSync(path.join(cachePath, 'HEAD'))) {
        fs.mkdirSync(path.dirname(cachePath), { recursive: true });
        await git(path.dirname(cachePath), [
          'clone',
          '-q',
          '--bare',
          '--filter=blob:none',
          '--no-tags',
          originUrl,
          cachePath,
        ]);
      }
      const email = (
        await git(cachePath, ['config', 'user.email'], { allowFail: true })
      ).stdout.trim();
      if (!email) {
        await git(cachePath, ['config', 'user.name', 'superswarm']);
        await git(cachePath, ['config', 'user.email', 'superswarm@localhost']);
      }
      const exclude = path.join(cachePath, 'info', 'exclude');
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      const text = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
      if (!text.split('\n').includes(EXCLUDE_LINE))
        fs.appendFileSync(exclude, `\n${EXCLUDE_LINE}\n`);
    })().catch((error) => {
      ready = null;
      throw error;
    }));

  const dirFor = (/** @type {string} */ jobId) => path.join(worktrees, jobId);

  const removeUnlocked = async (/** @type {string} */ jobId) => {
    const dir = dirFor(jobId);
    await git(cachePath, ['worktree', 'remove', '--force', dir], { allowFail: true });
    fs.rmSync(dir, { recursive: true, force: true });
    await git(cachePath, ['worktree', 'prune'], { allowFail: true });
  };

  return {
    cachePath,
    /** @param {string} jobId @param {string} sha */
    prepare: (jobId, sha) =>
      serial(async () => {
        await ensureCache();
        await git(cachePath, ['fetch', '-q', '--no-tags', 'origin', sha]);
        const dir = dirFor(jobId);
        if (fs.existsSync(dir)) await removeUnlocked(jobId);
        fs.mkdirSync(worktrees, { recursive: true });
        await git(cachePath, ['worktree', 'add', '-q', '--detach', dir, sha]);
        const scratch = path.join(dir, '.superagent', 'swarm', jobId);
        fs.mkdirSync(scratch, { recursive: true });
        return { dir, scratch };
      }),
    head: (/** @type {string} */ dir) => gitOut(dir, ['rev-parse', 'HEAD']),
    push: async (/** @type {string} */ dir, /** @type {string} */ ref) => {
      await git(dir, ['push', '-q', '--no-verify', 'origin', `HEAD:${ref}`]);
    },
    remove: (/** @type {string} */ jobId) => serial(() => removeUnlocked(jobId)),
  };
};
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/workspace.test.mjs`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npx prettier --write swarm tests/swarm && npm run format:check
git add swarm/node/workspace.js tests/swarm/workspace.test.mjs
git commit -m "feat(swarm): add the node workspace (partial-clone cache, worktree per job)"
```

---

### Task 9: OpenCode runner

**Files:**
- Create: `swarm/node/runner-opencode.js`
- Test: `tests/swarm/runner-opencode.test.mjs`

**Interfaces:**
- Consumes: nothing from earlier tasks. The OpenCode 2 HTTP API: `POST /api/session`, `GET /api/session/{id}`, `POST /api/session/{id}/agent`, `POST /api/session/{id}/prompt`, `POST /api/experimental/session/{id}/wait` (204 once idle), `GET /api/session/{id}/message?order=desc&limit=N` (messages of type `assistant` with `content[]` parts and `model {providerID, id}`, and type `idle` with `outcome`), `POST /api/session/{id}/interrupt`, `GET /api/agent?location[directory]=…`.
- Produces (from `swarm/node/runner-opencode.js`):
  - `createOpenCodeRunner({ url, headers?, fetchImpl?, pollMs?, sleep? })` → `{ run, interrupt, listAgents }`. Throws at once if `url` is empty.
  - `run({ agent, directory, prompt, sessionID?, title?, signal? }): Promise<TurnResult>`, where `TurnResult = { sessionID, text, outcome: 'succeeded'|'failed'|'interrupted', costUsd, inputTokens, outputTokens, model: string|null }`. With `sessionID` it switches that session's agent and continues it; without, it creates a session at `location.directory = directory`. `text` is the turn's assistant text, oldest first. Cost and tokens are this turn's deltas. Aborting `signal` interrupts the session and rejects.
  - `listAgents(directory): Promise<string[]>`.
  - `createRunner(swarmSettings)`: the factory the broker uses (`swarm.opencode.url`, `swarm.opencode.headers`).
  - `HEADLESS_PERMISSIONS`, `OpenCodeError` (has `status`).

A turn is finished when an `idle` message newer than the newest message
before the prompt appears. That needs no clock agreement with the server.
`wait` can return before the prompt starts running, so the loop re-waits
until the idle message is there.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/runner-opencode.test.mjs`. It runs a fake OpenCode server on `node:http`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createOpenCodeRunner, HEADLESS_PERMISSIONS } from '../../swarm/node/runner-opencode.js';

/**
 * A fake OpenCode server: one turn per prompt, answered by `reply(text)`.
 * The turn finishes on the first /wait after the prompt.
 */
const fakeServer = async ({
  reply = () => 'done',
  outcome = 'succeeded',
  hangWait = false,
} = {}) => {
  const state = { sessions: new Map(), requests: [], seq: 0 };
  const nextId = (p) => `${p}_${String(++state.seq).padStart(4, '0')}`;
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const json = body ? JSON.parse(body) : undefined;
    state.requests.push({
      method: req.method,
      url: req.url,
      body: json,
      auth: req.headers.authorization,
    });
    const send = (code, data) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(data === undefined ? '' : JSON.stringify(data));
    };
    const u = new URL(req.url, 'http://x');
    const m = u.pathname.match(/^\/api(?:\/experimental)?\/session(?:\/([^/]+))?(?:\/(\w+))?$/);
    if (u.pathname === '/api/agent') {
      return send(200, {
        location: { directory: u.searchParams.get('location[directory]') },
        data: [{ id: 'implementer' }, { id: 'task-reviewer' }],
      });
    }
    if (!m) return send(404, { error: 'nope' });
    const [, id, action] = m;
    if (!id && req.method === 'POST') {
      const s = {
        id: nextId('ses'),
        agent: json.agent,
        location: json.location,
        permissions: json.permissions,
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        messages: [],
        pending: null,
      };
      state.sessions.set(s.id, s);
      return send(200, { data: s });
    }
    const s = state.sessions.get(id);
    if (!s) return send(404, { error: 'SessionNotFound' });
    if (!action && req.method === 'GET')
      return send(200, { data: { id: s.id, cost: s.cost, tokens: s.tokens } });
    if (action === 'agent') {
      s.agent = json.agent;
      return send(204);
    }
    if (action === 'prompt') {
      s.messages.push({
        id: nextId('msg'),
        type: 'user',
        text: json.text,
        time: { created: Date.now() },
      });
      s.pending = json.text;
      return send(200, { data: { id: 'inbox' } });
    }
    if (action === 'wait') {
      if (hangWait) return; // never answers; the client must abort
      if (s.pending !== null) {
        const text = reply(s.pending, s);
        s.pending = null;
        s.cost += 0.25;
        s.tokens = { ...s.tokens, input: s.tokens.input + 100, output: s.tokens.output + 20 };
        s.messages.push({
          id: nextId('msg'),
          type: 'assistant',
          agent: s.agent,
          model: { providerID: 'prov', id: 'model-1' },
          content: [
            { type: 'reasoning', text: 'hmm' },
            { type: 'text', text },
          ],
          time: { created: Date.now() },
        });
        s.messages.push({
          id: nextId('msg'),
          type: 'idle',
          outcome,
          time: { created: Date.now() },
        });
      }
      return send(204);
    }
    if (action === 'message') {
      const limit = Number(u.searchParams.get('limit') ?? 50);
      const list = [...s.messages].reverse().slice(0, limit);
      return send(200, { data: list, cursor: {} });
    }
    if (action === 'interrupt') {
      s.interrupted = true;
      return send(200, { data: {} });
    }
    return send(404, { error: 'nope' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, state, close: () => new Promise((resolve) => server.close(resolve)) };
};

test('a fresh turn creates a session in the worktree and returns its reply and usage', async () => {
  const srv = await fakeServer({ reply: () => 'all good\nSWARM-VERDICT: approve' });
  const runner = createOpenCodeRunner({
    url: srv.url,
    headers: { authorization: 'Basic abc' },
    pollMs: 1,
  });
  const r = await runner.run({
    agent: 'task-reviewer',
    directory: '/tmp/wt',
    prompt: 'review it',
    title: 't',
  });
  assert.equal(r.outcome, 'succeeded');
  assert.equal(r.text, 'all good\nSWARM-VERDICT: approve');
  assert.equal(r.costUsd, 0.25);
  assert.equal(r.inputTokens, 100);
  assert.equal(r.outputTokens, 20);
  assert.equal(r.model, 'prov/model-1');
  const s = srv.state.sessions.get(r.sessionID);
  assert.equal(s.agent, 'task-reviewer');
  assert.deepEqual(s.location, { directory: '/tmp/wt' });
  assert.deepEqual(s.permissions, HEADLESS_PERMISSIONS);
  assert.ok(srv.state.requests.every((q) => q.auth === 'Basic abc'));
  await srv.close();
});

test('resuming a session switches its agent and reports only the new turn', async () => {
  let turn = 0;
  const srv = await fakeServer({ reply: () => `turn ${++turn}` });
  const runner = createOpenCodeRunner({ url: srv.url, pollMs: 1 });
  const first = await runner.run({ agent: 'implementer', directory: '/tmp/wt', prompt: 'build' });
  const second = await runner.run({
    agent: 'implementer-deep',
    directory: '/tmp/wt',
    prompt: 'fix',
    sessionID: first.sessionID,
  });
  assert.equal(second.sessionID, first.sessionID);
  assert.equal(second.text, 'turn 2');
  assert.equal(second.costUsd, 0.25, 'cost is the delta for this turn');
  assert.equal(srv.state.sessions.get(first.sessionID).agent, 'implementer-deep');
  assert.equal(srv.state.sessions.size, 1);
  await srv.close();
});

test('a failed turn reports its outcome', async () => {
  const srv = await fakeServer({ outcome: 'failed' });
  const runner = createOpenCodeRunner({ url: srv.url, pollMs: 1 });
  const r = await runner.run({ agent: 'implementer', directory: '/tmp/wt', prompt: 'x' });
  assert.equal(r.outcome, 'failed');
  await srv.close();
});

test('aborting a turn interrupts the session and rejects', async () => {
  const srv = await fakeServer({ hangWait: true });
  const runner = createOpenCodeRunner({ url: srv.url, pollMs: 1 });
  const controller = new AbortController();
  const pending = runner.run({
    agent: 'implementer',
    directory: '/tmp/wt',
    prompt: 'x',
    signal: controller.signal,
  });
  setTimeout(() => controller.abort('deadline'), 50);
  await assert.rejects(pending);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok([...srv.state.sessions.values()][0].interrupted);
  await srv.close();
});

test('HTTP errors surface with their status', async () => {
  const srv = await fakeServer();
  const runner = createOpenCodeRunner({ url: srv.url, pollMs: 1 });
  await assert.rejects(
    runner.run({
      agent: 'implementer',
      directory: '/tmp/wt',
      prompt: 'x',
      sessionID: 'ses_missing',
    }),
    (e) => e.status === 404,
  );
  await srv.close();
});

test('listAgents reads the agent ids for a directory', async () => {
  const srv = await fakeServer();
  const runner = createOpenCodeRunner({ url: srv.url });
  assert.deepEqual(await runner.listAgents('/tmp/wt'), ['implementer', 'task-reviewer']);
  assert.match(srv.state.requests.at(-1).url, /location%5Bdirectory%5D=%2Ftmp%2Fwt/);
  await srv.close();
});

test('a missing url is a configuration error', () => {
  assert.throws(() => createOpenCodeRunner({ url: null }), /swarm\.opencode\.url is not set/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/runner-opencode.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `swarm/node/runner-opencode.js`.

- [ ] **Step 3: Implement**

Create `swarm/node/runner-opencode.js`:

```js
// @ts-check
/**
 * Drive one agent turn on an OpenCode 2 server over its HTTP API. The node
 * calls `run` once per job (or per in-job gate retry). The API surface used
 * is small and listed in docs/swarm.md ("Verified against").
 */

/**
 * Headless sessions have no one to answer a permission prompt, so an `ask`
 * rule would stall the job until its deadline. Applied on top of the
 * agent's own rules. The worktree is disposable; the scope guard and the
 * review decide what survives.
 */
export const HEADLESS_PERMISSIONS = [{ action: '*', resource: '*', effect: 'allow' }];

export class OpenCodeError extends Error {
  /** @param {string} method @param {string} path @param {number} status @param {string} body */
  constructor(method, path, status, body) {
    super(`OpenCode ${method} ${path} answered ${status}: ${body.slice(0, 300)}`);
    this.status = status;
  }
}

/**
 * @typedef {{ sessionID: string, text: string, outcome: string, costUsd: number, inputTokens: number, outputTokens: number, model: string | null }} TurnResult
 * @typedef {{ agent: string, directory: string, prompt: string, sessionID?: string | null, title?: string, signal?: AbortSignal }} TurnRequest
 */

/**
 * @param {{ url: string | null, headers?: Record<string, string>, fetchImpl?: typeof fetch, pollMs?: number, sleep?: (ms: number) => Promise<void> }} o
 */
export const createOpenCodeRunner = ({
  url,
  headers = {},
  fetchImpl = fetch,
  pollMs = 1000,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) => {
  if (!url) {
    throw new Error(
      'swarm.opencode.url is not set: start `opencode serve` and put its URL in superagent.json (see docs/swarm.md)',
    );
  }
  const base = url.replace(/\/+$/, '');

  /** @param {string} method @param {string} path @param {unknown} [body] @param {AbortSignal} [signal] */
  const call = async (method, path, body, signal) => {
    const response = await fetchImpl(`${base}${path}`, {
      method,
      headers: {
        ...headers,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    const text = await response.text();
    if (!response.ok) throw new OpenCodeError(method, path, response.status, text);
    return text ? JSON.parse(text) : null;
  };

  const session = (/** @type {string} */ id) => `/api/session/${encodeURIComponent(id)}`;

  /** Newest first. @param {string} id */
  const recentMessages = async (id) =>
    /** @type {any[]} */ (
      (await call('GET', `${session(id)}/message?order=desc&limit=100`)).data ?? []
    );

  /**
   * Messages newer than `markerId`, oldest first. With no marker, all of them.
   * @param {any[]} desc @param {string | null} markerId
   */
  const newerThan = (desc, markerId) => {
    const out = [];
    for (const m of desc) {
      if (markerId && m.id === markerId) break;
      out.push(m);
    }
    return out.reverse();
  };

  /** @param {string} id */
  const interrupt = async (id) => {
    await call('POST', `${session(id)}/interrupt`).catch(() => {});
  };

  /**
   * Run one turn and wait for the session to go idle.
   * @param {TurnRequest} req
   * @returns {Promise<TurnResult>}
   */
  const run = async ({ agent, directory, prompt, sessionID = null, title, signal }) => {
    let id = sessionID;
    if (id) {
      await call('POST', `${session(id)}/agent`, { agent });
    } else {
      const created = await call('POST', '/api/session', {
        agent,
        title: title ?? `superswarm: ${agent}`,
        location: { directory },
        permissions: HEADLESS_PERMISSIONS,
      });
      id = /** @type {string} */ (created.data.id);
    }
    const sid = id;
    const before = (await call('GET', session(sid))).data;
    const marker = (await recentMessages(sid))[0]?.id ?? null;

    const onAbort = () => void interrupt(sid);
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      await call('POST', `${session(sid)}/prompt`, { text: prompt });
      /** @type {any} */
      let idle = null;
      /** @type {any[]} */
      let fresh = [];
      while (!idle) {
        if (signal?.aborted) throw signal.reason ?? new Error('aborted');
        await call(
          'POST',
          `/api/experimental/session/${encodeURIComponent(sid)}/wait`,
          undefined,
          signal,
        );
        fresh = newerThan(await recentMessages(sid), marker);
        idle = fresh.find((m) => m.type === 'idle');
        if (!idle) await sleep(pollMs);
      }
      const after = (await call('GET', session(sid))).data;
      const replies = fresh.filter((m) => m.type === 'assistant');
      const text = replies
        .flatMap((m) => (m.content ?? []).filter((c) => c.type === 'text').map((c) => c.text))
        .join('\n');
      const lastModel = replies.at(-1)?.model;
      return {
        sessionID: sid,
        text,
        outcome: idle.outcome,
        costUsd: Math.max(0, (after.cost ?? 0) - (before.cost ?? 0)),
        inputTokens: Math.max(0, (after.tokens?.input ?? 0) - (before.tokens?.input ?? 0)),
        outputTokens: Math.max(0, (after.tokens?.output ?? 0) - (before.tokens?.output ?? 0)),
        model: lastModel ? `${lastModel.providerID}/${lastModel.id}` : null,
      };
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  };

  /** Agent ids the server offers in `directory`. @param {string} directory */
  const listAgents = async (directory) => {
    const r = await call(
      'GET',
      `/api/agent?location%5Bdirectory%5D=${encodeURIComponent(directory)}`,
    );
    return /** @type {string[]} */ ((r.data ?? []).map((/** @type {any} */ a) => a.id));
  };

  return { run, interrupt, listAgents };
};

/** The runner the node uses, from `swarm` settings. @param {any} swarm */
export const createRunner = (swarm) =>
  createOpenCodeRunner({
    url: swarm.opencode?.url ?? null,
    headers: swarm.opencode?.headers ?? {},
  });
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/runner-opencode.test.mjs`
Expected: PASS (7 tests).

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npx prettier --write swarm tests/swarm && npm run format:check
git add swarm/node/runner-opencode.js tests/swarm/runner-opencode.test.mjs
git commit -m "feat(swarm): add the OpenCode runner"
```

---

### Task 10: Job handlers and prompts

**Files:**
- Create: `swarm/node/prompts.js`
- Create: `swarm/node/jobs.js`
- Create: `tests/swarm/helpers/fake-runner.mjs`
- Test: `tests/swarm/jobs.test.mjs`

**Interfaces:**
- Consumes: `git`, `gitOut` (Task 4), `jobRef` (Task 4), `scopeGuard`, `runCheckTwice` (Task 5), `runSetup` (Task 5), `createSemaphore` (Task 5), `createWorkspace` (Task 8), and the job inputs the scheduler and transitions produce (Tasks 6–7): IMPLEMENT/FIX `{ n, title, brief, writeGlobs, verify, startSha, forkSha, round?, findings?, resumeSession? }`, FINAL_FIX `{ title, findings, startSha, forkSha, writeGlobs, verify }`, REVIEW/RE_REVIEW `{ n, title, brief, base, head, report, findings, fixBase }`, FINAL_REVIEW `{ title, base, head, stage, tasks?, findings?, report? }`.
- Produces:
  - From `swarm/node/jobs.js`: `runJob(job: LeasedJob, ctx: JobContext, signal?: AbortSignal): Promise<result>` and `buildReviewPackage(cwd, base, head): Promise<string>`. `JobContext = { runner, workspace, settings (the swarm section), verifySem, agentName(key) => string, setupCacheRoot }`.
  - Write-job results: `{ outcome: 'done'|'gate_failed'|'blocked'|'no_commits'|'timeout', sessionID, headSha (null when nothing was pushed), ref, report, findings?, usage: { costUsd, inputTokens, outputTokens, model } }`. These are exactly what `applyJobResult`'s write handler reads.
  - Review results: `{ outcome: 'approve'|'changes', findings (the reviewer's reply, or null), sessionID, usage }`.
  - A thrown error means the node could not run the job: setup failed, the agent session failed, or a reviewer gave no verdict. The daemon (Task 11) reports it as an infrastructure failure.
  - From `swarm/node/prompts.js`: `implementPrompt`, `fixPrompt`, `finalFixPrompt`, `gateRetryPrompt`, `reviewPrompt`, `finalReviewPrompt`, `parseStatus(text)` (the last `**Status:**` line, or `'unclear'`) and `parseVerdict(text)` (the last `SWARM-VERDICT:` line, or `'unclear'`).
  - From `tests/swarm/helpers/fake-runner.mjs`: `createFakeRunner(behaviour)` → `{ calls, interrupted, run, interrupt }`.

Write jobs use one worktree per task (`task-<taskId>`, or `epic-<epicId>`
for a final fix), recreated at `startSha` for each job. A resumed OpenCode
session keeps its `location.directory`, so the directory must be the same
path every round. Review jobs use one worktree per job. Every job removes
its worktree when it ends.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/helpers/fake-runner.mjs`:

```js
/**
 * A stand-in for the OpenCode runner. `behaviour(req, n)` acts in
 * `req.directory` (write files, commit) and returns the reply text, or an
 * object `{ text, outcome }`. `n` counts calls from 0.
 */
export const createFakeRunner = (behaviour) => {
  const calls = [];
  const interrupted = [];
  let sessions = 0;
  return {
    calls,
    interrupted,
    run: async (req) => {
      const n = calls.length;
      calls.push(req);
      if (req.signal?.aborted) throw req.signal.reason;
      const out = await behaviour(req, n);
      const { text, outcome = 'succeeded' } = typeof out === 'string' ? { text: out } : out;
      return {
        sessionID: req.sessionID ?? `ses_fake_${++sessions}`,
        text,
        outcome,
        costUsd: 0.01,
        inputTokens: 10,
        outputTokens: 5,
        model: 'fake/model',
      };
    },
    interrupt: async (id) => {
      interrupted.push(id);
    },
  };
};
```

Create `tests/swarm/jobs.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, gitOut } from '../../swarm/git.js';
import { ensureExchange, fetchBase } from '../../swarm/exchange.js';
import { createWorkspace } from '../../swarm/node/workspace.js';
import { createSemaphore } from '../../swarm/semaphore.js';
import { runJob, buildReviewPackage } from '../../swarm/node/jobs.js';
import { parseStatus, parseVerdict } from '../../swarm/node/prompts.js';
import { createFakeRunner } from './helpers/fake-runner.mjs';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

const SETTINGS = {
  verify: null,
  setup: null,
  setupCache: [],
  setupKeyFiles: [],
  protected: ['.github/**'],
  maxChangedFiles: 100,
  gateRetries: 2,
};

const setup = async (settings = {}) => {
  const repo = await makeRepo();
  writeFile(repo, 'src/a.js', 'export const a = 1;\n');
  await commitAll(repo, 'base');
  const swarmDir = path.join(tmpDir('swarm-dir'), '.swarm');
  const exchange = await ensureExchange({ repoRoot: repo, swarmDir });
  const base = await fetchBase({ exchange, repoRoot: repo, runId: 'r1' });
  const workspace = createWorkspace({
    home: tmpDir('swarm-home'),
    originUrl: `file://${exchange}`,
    repoKey: 'k',
  });
  const ctx = (runner) => ({
    runner,
    workspace,
    settings: { ...SETTINGS, ...settings },
    verifySem: createSemaphore(2),
    agentName: (a) => `pre-${a}`,
    setupCacheRoot: tmpDir('swarm-setup'),
  });
  return { repo, exchange, base, ctx };
};

const implementJob = (base, extra = {}) => ({
  id: 'job_1',
  epoch: 1,
  kind: 'IMPLEMENT',
  agent: 'implementer',
  runId: 'r1',
  epicId: 'epic_1',
  taskId: 'task_1',
  input: {
    n: 1,
    title: 'Add b',
    brief: '### Task 1: Add b\n',
    writeGlobs: ['src/**'],
    verify: null,
    startSha: base,
    forkSha: base,
    ...extra,
  },
});

/** Write files and commit them in the agent's worktree, then write a report. */
const commitAndReport = async (dir, files, status = 'DONE') => {
  for (const [rel, text] of Object.entries(files)) writeFile(dir, rel, text);
  await commitAll(dir, 'work');
  const scratch = fs.readdirSync(path.join(dir, '.superagent', 'swarm'))[0];
  fs.writeFileSync(
    path.join(dir, '.superagent', 'swarm', scratch, 'report.md'),
    `**Status:** ${status}\nDid it.\n`,
  );
  return `**Status:** ${status}`;
};

test('an implement job commits, passes its gates and pushes to the job ref', async () => {
  const { exchange, base, ctx } = await setup({ verify: 'test -f src/b.js' });
  const runner = createFakeRunner((req) => commitAndReport(req.directory, { 'src/b.js': 'b\n' }));
  const r = await runJob(implementJob(base), ctx(runner));
  assert.equal(r.outcome, 'done');
  assert.equal(r.ref, 'refs/swarm/r1/j/job_1/1');
  assert.equal(await gitOut(exchange, ['rev-parse', r.ref]), r.headSha);
  assert.match(r.report, /Did it/);
  assert.equal(r.usage.costUsd, 0.01);
  assert.equal(runner.calls[0].agent, 'pre-implementer');
  assert.match(runner.calls[0].prompt, /Read your task brief first: .*brief\.md/);
  assert.match(runner.calls[0].prompt, /- src\/\*\*/);
  const brief = runner.calls[0].prompt.match(/first: (\S+)/)[1];
  assert.ok(!fs.existsSync(brief), 'the worktree is removed after the job');
});

test('a scope violation gets an in-session retry, then passes', async () => {
  const { base, ctx } = await setup();
  const runner = createFakeRunner(async (req, n) => {
    if (n === 0) return commitAndReport(req.directory, { 'src/b.js': 'b\n', 'stray.txt': 'x\n' });
    await git(req.directory, ['rm', '-q', 'stray.txt']);
    await commitAll(req.directory, 'remove stray');
    return '**Status:** DONE';
  });
  const r = await runJob(implementJob(base), ctx(runner));
  assert.equal(r.outcome, 'done');
  assert.equal(runner.calls.length, 2);
  assert.equal(runner.calls[1].sessionID, 'ses_fake_1', 'the retry resumes the session');
  assert.match(runner.calls[1].prompt, /outside this task's Files: stray\.txt/);
});

test('gates still failing after the retries end the job as gate_failed with the commits pushed', async () => {
  const { base, ctx } = await setup({ verify: 'false', gateRetries: 1 });
  const runner = createFakeRunner((req, n) =>
    commitAndReport(req.directory, { [`src/b${n}.js`]: 'b\n' }),
  );
  const r = await runJob(implementJob(base), ctx(runner));
  assert.equal(r.outcome, 'gate_failed');
  assert.equal(runner.calls.length, 2);
  assert.match(r.findings, /`false` exited 1/);
  assert.ok(r.headSha, 'work is kept for the fix round');
});

test('a blocked report and a job without commits are not done', async () => {
  const a = await setup();
  const blocked = createFakeRunner((req) =>
    commitAndReport(req.directory, { 'src/b.js': 'b\n' }, 'BLOCKED'),
  );
  assert.equal((await runJob(implementJob(a.base), a.ctx(blocked))).outcome, 'blocked');
  const b = await setup();
  const idle = createFakeRunner(() => '**Status:** DONE');
  const r = await runJob(implementJob(b.base), b.ctx(idle));
  assert.equal(r.outcome, 'no_commits');
  assert.equal(r.headSha, null);
});

test('a fix job resumes the implementer session in the same worktree path', async () => {
  const { base, ctx } = await setup();
  const first = createFakeRunner((req) => commitAndReport(req.directory, { 'src/b.js': 'b\n' }));
  const done = await runJob(implementJob(base), ctx(first));
  const fixer = createFakeRunner((req) => commitAndReport(req.directory, { 'src/b.js': 'b2\n' }));
  const fix = {
    ...implementJob(base),
    id: 'job_2',
    kind: 'FIX',
    input: {
      ...implementJob(base).input,
      startSha: done.headSha,
      round: 1,
      findings: 'b is wrong',
      resumeSession: done.sessionID,
    },
  };
  const r = await runJob(fix, ctx(fixer));
  assert.equal(r.outcome, 'done');
  assert.equal(fixer.calls[0].sessionID, done.sessionID);
  assert.equal(fixer.calls[0].directory, first.calls[0].directory);
  assert.match(fixer.calls[0].prompt, /Fix round 1 for task 1/);
  assert.match(fixer.calls[0].prompt, /b is wrong/);
});

test('a deadline abort returns timeout and keeps the commits', async () => {
  const { base, ctx } = await setup();
  const controller = new AbortController();
  const runner = createFakeRunner(async (req) => {
    await commitAndReport(req.directory, { 'src/b.js': 'b\n' });
    controller.abort('deadline');
    throw new Error('interrupted');
  });
  const r = await runJob(implementJob(base), ctx(runner), controller.signal);
  assert.equal(r.outcome, 'timeout');
  assert.ok(r.headSha);
});

test('an infrastructure failure throws', async () => {
  const { base, ctx } = await setup({ setup: 'exit 3' });
  const runner = createFakeRunner(() => 'unused');
  await assert.rejects(runJob(implementJob(base), ctx(runner)), /setup failed/);
  const b = await setup();
  const failing = createFakeRunner(() => ({ text: '', outcome: 'failed' }));
  await assert.rejects(runJob(implementJob(b.base), b.ctx(failing)), /session failed/);
});

test('a review job reads the package and returns the verdict', async () => {
  const { base, ctx } = await setup();
  const impl = createFakeRunner((req) => commitAndReport(req.directory, { 'src/b.js': 'b\n' }));
  const done = await runJob(implementJob(base), ctx(impl));
  const review = (text) => ({
    id: 'job_r',
    epoch: 1,
    kind: 'REVIEW',
    agent: 'task-reviewer',
    runId: 'r1',
    epicId: 'epic_1',
    taskId: 'task_1',
    input: {
      n: 1,
      title: 'Add b',
      brief: 'brief',
      base,
      head: done.headSha,
      report: 'rep',
      findings: null,
      fixBase: null,
      text,
    },
  });
  let seenDiff = '';
  const approve = createFakeRunner((req) => {
    seenDiff = fs.readFileSync(
      req.prompt.match(/package \(commits, stat and diff\): (\S+)/)[1],
      'utf8',
    );
    return 'Looks right.\nSWARM-VERDICT: approve';
  });
  const r = await runJob(review(), ctx(approve));
  assert.deepEqual([r.outcome, r.findings], ['approve', null]);
  assert.match(seenDiff, /\+\+\+ b\/src\/b\.js/);
  assert.equal(approve.calls[0].agent, 'pre-task-reviewer');
  const changes = createFakeRunner(() => 'Important: b is wrong\nSWARM-VERDICT: changes');
  const c = await runJob(review(), ctx(changes));
  assert.equal(c.outcome, 'changes');
  assert.match(c.findings, /b is wrong/);
  const mute = createFakeRunner(() => 'no verdict here');
  await assert.rejects(runJob(review(), ctx(mute)), /SWARM-VERDICT/);
});

test('parsers take the last status and verdict lines', () => {
  assert.equal(
    parseStatus('**Status:** BLOCKED\n...\n**Status:** DONE_WITH_CONCERNS'),
    'DONE_WITH_CONCERNS',
  );
  assert.equal(parseStatus('nothing'), 'unclear');
  assert.equal(parseVerdict('SWARM-VERDICT: changes\nlater\nSWARM-VERDICT: approve'), 'approve');
  assert.equal(parseVerdict('say SWARM-VERDICT: approve inline'), 'unclear');
});

test('buildReviewPackage lists commits, stat and diff', async () => {
  const repo = await makeRepo();
  const base = await gitOut(repo, ['rev-parse', 'HEAD']);
  writeFile(repo, 'x.js', 'x\n');
  const head = await commitAll(repo, 'add x');
  const text = await buildReviewPackage(repo, base, head);
  assert.match(text, /## Commits\n[0-9a-f]+ add x/);
  assert.match(text, /x\.js \| 1 \+/);
  assert.match(text, /\+x/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/jobs.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `swarm/node/jobs.js`.

- [ ] **Step 3: Implement**

Create `swarm/node/prompts.js`:

```js
// @ts-check
/**
 * The prompts a node sends to worker agents, and the parsers for what they
 * answer. The roster agents (implementer, task-reviewer, ...) bring their
 * own system prompts; these add the swarm's contract: where the brief is,
 * what to commit, and the one line the node parses.
 */

const HEADLESS =
  'You run headless inside superswarm. No one can answer a question: if you cannot ' +
  'go on, report BLOCKED or NEEDS_CONTEXT with what is missing.';

/** @param {string[]} globs */
const globList = (globs) => globs.map((g) => `- ${g}`).join('\n');

/** @param {string} reportPath */
const reportContract = (reportPath) =>
  [
    `Write your full report to ${reportPath}. Its first line is exactly one of:`,
    '**Status:** DONE',
    '**Status:** DONE_WITH_CONCERNS',
    '**Status:** BLOCKED',
    '**Status:** NEEDS_CONTEXT',
    'Then reply with that status line and a one-line summary.',
  ].join('\n');

const commitRules = (/** @type {string[]} */ writeGlobs) =>
  [
    'You are on a detached HEAD in a worktree made for this job. Commit your work',
    '(as many commits as you like, no merge commits). Do not push, switch branches or',
    'rewrite commits that were there when you started.',
    '',
    'You may change only files matching:',
    globList(writeGlobs),
    'A check rejects any other change.',
  ].join('\n');

/** @param {{ n: number, title: string, briefPath: string, writeGlobs: string[], reportPath: string, verify: string[] }} o */
export const implementPrompt = ({ n, title, briefPath, writeGlobs, reportPath, verify }) =>
  [
    `Implement task ${n}: ${title}.`,
    '',
    `Read your task brief first: ${briefPath}`,
    '',
    commitRules(writeGlobs),
    '',
    verify.length
      ? `When you finish, these must pass:\n${verify.map((v) => `- \`${v}\``).join('\n')}`
      : '',
    '',
    HEADLESS,
    '',
    reportContract(reportPath),
  ].join('\n');

/** @param {{ n: number, title: string, briefPath: string, writeGlobs: string[], reportPath: string, findings: string, round: number, fresh: boolean, verify: string[] }} o */
export const fixPrompt = ({
  n,
  title,
  briefPath,
  writeGlobs,
  reportPath,
  findings,
  round,
  fresh,
  verify,
}) =>
  [
    `Fix round ${round} for task ${n}: ${title}.`,
    '',
    fresh
      ? `You are new to this task. Read the task brief: ${briefPath}. The commits since the task's fork are an earlier attempt; build on them.`
      : 'Your earlier work on this task is already committed in this worktree.',
    '',
    'Fix these findings:',
    '',
    findings,
    '',
    commitRules(writeGlobs),
    '',
    verify.length
      ? `When you finish, these must pass:\n${verify.map((v) => `- \`${v}\``).join('\n')}`
      : '',
    '',
    HEADLESS,
    '',
    reportContract(reportPath),
  ].join('\n');

/** @param {{ title: string, findingsPath: string, writeGlobs: string[], reportPath: string, verify: string[] }} o */
export const finalFixPrompt = ({ title, findingsPath, writeGlobs, reportPath, verify }) =>
  [
    `Every task of "${title}" is merged, and the final review found problems.`,
    `Read the findings: ${findingsPath}. Fix each one, and note any you disagree with.`,
    '',
    commitRules(writeGlobs),
    '',
    verify.length
      ? `When you finish, these must pass:\n${verify.map((v) => `- \`${v}\``).join('\n')}`
      : '',
    '',
    HEADLESS,
    '',
    reportContract(reportPath),
  ].join('\n');

/** @param {{ failures: string, attempt: number, max: number }} o */
export const gateRetryPrompt = ({ failures, attempt, max }) =>
  [
    `superswarm's checks failed on your commits (retry ${attempt} of ${max}):`,
    '',
    failures,
    '',
    'Fix this with new commits, update your report, and reply with your status line again.',
  ].join('\n');

const VERDICT_RULE = [
  'End your reply with exactly one line:',
  'SWARM-VERDICT: approve',
  'or',
  'SWARM-VERDICT: changes',
  'Use "changes" for any Critical or Important finding.',
].join('\n');

/** @param {{ n: number, title: string, briefPath: string, diffPath: string, reportPath: string | null, findingsPath: string | null }} o */
export const reviewPrompt = ({ n, title, briefPath, diffPath, reportPath, findingsPath }) =>
  [
    findingsPath ? `Re-review the fixes for task ${n}: ${title}.` : `Review task ${n}: ${title}.`,
    '',
    `The task brief: ${briefPath}`,
    `The review package (commits, stat and diff): ${diffPath}`,
    reportPath ? `The implementer's report: ${reportPath}` : 'The implementer wrote no report.',
    findingsPath ? `The findings the fixes answer: ${findingsPath}` : '',
    '',
    'The worktree is checked out at the task head. Do not change or commit anything.',
    '',
    VERDICT_RULE,
  ].join('\n');

/** @param {{ title: string, diffPath: string, findingsPath: string | null, reportPath: string | null, tasks: string[] }} o */
export const finalReviewPrompt = ({ title, diffPath, findingsPath, reportPath, tasks }) =>
  [
    findingsPath
      ? `Re-review the final fix for "${title}".`
      : `Final review of "${title}": every task is merged. Review the whole change for integration problems, gaps against the plan and cross-task inconsistencies.`,
    '',
    tasks.length ? `Tasks:\n${tasks.map((t) => `- ${t}`).join('\n')}` : '',
    `The review package: ${diffPath}`,
    findingsPath ? `The findings the fix answers: ${findingsPath}` : '',
    reportPath ? `The fixer's report: ${reportPath}` : '',
    '',
    'The worktree is checked out at the head under review. Do not change or commit anything.',
    '',
    VERDICT_RULE,
  ].join('\n');

/** The last `**Status:**` line. @param {string} text */
export const parseStatus = (text) => {
  const all = [
    ...String(text).matchAll(
      /\*\*Status:\*\*\s*(DONE_WITH_CONCERNS|DONE|BLOCKED|NEEDS_CONTEXT)\b/g,
    ),
  ];
  return all.length
    ? /** @type {'DONE' | 'DONE_WITH_CONCERNS' | 'BLOCKED' | 'NEEDS_CONTEXT'} */ (all.at(-1)?.[1])
    : 'unclear';
};

/** The last `SWARM-VERDICT:` line. @param {string} text */
export const parseVerdict = (text) => {
  const all = [...String(text).matchAll(/^\s*SWARM-VERDICT:\s*(approve|changes)\b/gim)];
  return all.length
    ? /** @type {'approve' | 'changes'} */ (all.at(-1)?.[1].toLowerCase())
    : 'unclear';
};
```

Create `swarm/node/jobs.js`:

```js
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
import {
  implementPrompt,
  fixPrompt,
  finalFixPrompt,
  gateRetryPrompt,
  reviewPrompt,
  finalReviewPrompt,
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
    protectedGlobs: ctx.settings.protected,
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
  ...new Set([input.verify, ctx.settings.verify].filter(Boolean)),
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
 * Run a leased job.
 * @param {any} job a LeasedJob from the scheduler
 * @param {JobContext} ctx
 * @param {AbortSignal} [signal] aborted with reason 'deadline', 'lost' or 'stopped'
 */
export const runJob = (job, ctx, signal) =>
  WRITE.has(job.kind) ? runWriteJob(job, ctx, signal) : runReviewJob(job, ctx, signal);
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/jobs.test.mjs`
Expected: PASS (10 tests).

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npx prettier --write swarm tests/swarm && npm run format:check
git add swarm/node/prompts.js swarm/node/jobs.js tests/swarm/helpers/fake-runner.mjs tests/swarm/jobs.test.mjs
git commit -m "feat(swarm): add job handlers and worker prompts"
```

---

### Task 11: Node daemon and local client

**Files:**
- Create: `swarm/client-local.js`
- Create: `swarm/node/daemon.js`
- Test: `tests/swarm/daemon.test.mjs`

**Interfaces:**
- Consumes: `createScheduler` (Task 6): `registerNode`, `lease`, `heartbeat` (returns `{ renewed, lost }`), `complete`, `failJob`. `openStore` (Task 2).
- Produces:
  - From `swarm/client-local.js`: `createLocalClient({ scheduler, onChange? })` → `{ register, lease, heartbeat, complete, fail }`, all async. `complete` and `fail` call `onChange()` afterwards. A phase-3 HTTP client will have the same shape.
  - From `swarm/node/daemon.js`: `createNodeDaemon({ client, info, maxAgentJobs, heartbeatMs, pollMs?, execute, log?, now? })` → `{ start(): Promise<nodeId>, wake(), stop(): Promise<void>, activeCount() }`. `execute(job, signal)` runs a job. The daemon aborts `signal` with reason `'deadline'` at `job.deadlineAt`, `'lost'` when a heartbeat reports the lease lost, and `'stopped'` on `stop()`. Results and errors of `'lost'` and `'stopped'` jobs are dropped, never reported. A deadline result is reported normally.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/daemon.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../../swarm/store.js';
import { createScheduler } from '../../swarm/scheduler.js';
import { createLocalClient } from '../../swarm/client-local.js';
import { createNodeDaemon } from '../../swarm/node/daemon.js';

const task = (n) => ({
  n,
  title: `T${n}`,
  brief: `b${n}`,
  writeGlobs: [`f${n}.js`],
  readGlobs: [],
  verify: null,
  deps: [],
});
const until = async (cond, ms = 2000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};

const setup = (n, { deadlineMin = 45 } = {}) => {
  const store = openStore(':memory:');
  const results = [];
  const scheduler = createScheduler({
    store,
    leaseMs: 90_000,
    deadlinesMin: { IMPLEMENT: deadlineMin },
    applyResult: ({ job, result }) => results.push({ id: job.id, result }),
  });
  scheduler.createRun({
    runId: 'r1',
    planPath: 'p.md',
    plan: { title: 'P', tasks: Array.from({ length: n }, (_, i) => task(i + 1)) },
    baseSha: 'a'.repeat(40),
  });
  const client = createLocalClient({ scheduler });
  const jobStatus = () => store.all('SELECT status, infra_retries FROM jobs ORDER BY created_at');
  return { store, scheduler, client, results, jobStatus };
};

const daemonFor = (client, execute, extra = {}) =>
  createNodeDaemon({
    client,
    info: { id: 'local', name: 'test', isLocal: true, maxAgentJobs: 2, maxVerify: 1, versions: {} },
    maxAgentJobs: 2,
    heartbeatMs: 10,
    pollMs: 10,
    execute,
    ...extra,
  });

test('runs jobs up to its capacity and reports their results', async () => {
  const { client, results } = setup(5);
  let live = 0;
  let peak = 0;
  const daemon = daemonFor(client, async (job) => {
    live += 1;
    peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 20));
    live -= 1;
    return { outcome: 'done', n: job.input.n };
  });
  assert.equal(await daemon.start(), 'local');
  await until(() => results.length === 5);
  assert.equal(peak, 2);
  assert.deepEqual(results.map((r) => r.result.n).sort(), [1, 2, 3, 4, 5]);
  await daemon.stop();
});

test('a lost lease aborts the job and drops its result', async () => {
  const { client, store, results } = setup(1);
  let reason = null;
  const daemon = daemonFor(
    client,
    (job, signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          reason = signal.reason;
          resolve({ outcome: 'done' });
        });
      }),
  );
  await daemon.start();
  await until(() => daemon.activeCount() === 1);
  store.run('UPDATE jobs SET lease_epoch = lease_epoch + 1'); // someone else holds it now
  await until(() => reason !== null);
  assert.equal(reason, 'lost');
  await until(() => daemon.activeCount() === 0);
  assert.equal(results.length, 0);
  await daemon.stop();
});

test('a deadline aborts the job, whose result is still reported', async () => {
  const { client, results } = setup(1, { deadlineMin: 0.0005 }); // 30 ms
  const daemon = daemonFor(
    client,
    (job, signal) =>
      new Promise((resolve) =>
        signal.addEventListener('abort', () =>
          resolve({ outcome: signal.reason === 'deadline' ? 'timeout' : 'x' }),
        ),
      ),
  );
  await daemon.start();
  await until(() => results.length === 1);
  assert.equal(results[0].result.outcome, 'timeout');
  await daemon.stop();
});

test('a thrown error is reported as a node failure and the job is requeued', async () => {
  const { client, jobStatus } = setup(1);
  let calls = 0;
  const daemon = daemonFor(client, async () => {
    calls += 1;
    if (calls === 1) throw new Error('runner crashed');
    return { outcome: 'done' };
  });
  await daemon.start();
  await until(() => jobStatus()[0].status === 'DONE');
  assert.equal(jobStatus()[0].infra_retries, 1);
  await daemon.stop();
});

test('stop aborts running jobs without reporting them', async () => {
  const { client, results, jobStatus } = setup(1);
  const daemon = daemonFor(
    client,
    (job, signal) =>
      new Promise((resolve) =>
        signal.addEventListener('abort', () => resolve({ outcome: 'done' })),
      ),
  );
  await daemon.start();
  await until(() => daemon.activeCount() === 1);
  await daemon.stop();
  assert.equal(results.length, 0);
  assert.equal(jobStatus()[0].status, 'LEASED', 'left for the reaper or restart recovery');
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/daemon.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `swarm/client-local.js`.

- [ ] **Step 3: Implement**

Create `swarm/client-local.js`:

```js
// @ts-check
/**
 * The local node's connection to the scheduler: direct calls in the
 * broker's process, with the same async shape the phase-3 HTTP client will
 * have. `onChange` lets the broker wake the integrator after a result.
 */

/** @param {{ scheduler: ReturnType<typeof import('./scheduler.js').createScheduler>, onChange?: () => void }} o */
export const createLocalClient = ({ scheduler, onChange = () => {} }) => ({
  /** @param {any} info */
  register: async (info) => scheduler.registerNode(info),
  /** @param {string} nodeId @param {number} capacity */
  lease: async (nodeId, capacity) => scheduler.lease(nodeId, capacity),
  /** @param {string} nodeId @param {{ id: string, epoch: number }[]} leases */
  heartbeat: async (nodeId, leases) => scheduler.heartbeat(nodeId, leases),
  /** @param {string} nodeId @param {string} jobId @param {number} epoch @param {any} result */
  complete: async (nodeId, jobId, epoch, result) => {
    scheduler.complete(nodeId, jobId, epoch, result);
    onChange();
  },
  /** @param {string} nodeId @param {string} jobId @param {number} epoch @param {string} error */
  fail: async (nodeId, jobId, epoch, error) => {
    scheduler.failJob(nodeId, jobId, epoch, error);
    onChange();
  },
});
```

Create `swarm/node/daemon.js`:

```js
// @ts-check
/**
 * A node's main loop: lease jobs up to its capacity, run each with a
 * deadline, renew leases on a heartbeat, and report results. A job whose
 * lease the broker no longer recognises is aborted and its result dropped.
 */

/**
 * @typedef {{ id: string, epoch: number, kind: string, deadlineAt: number }} Lease
 * @param {{
 *   client: { register: (info: any) => Promise<string>, lease: (nodeId: string, capacity: number) => Promise<any[]>, heartbeat: (nodeId: string, leases: { id: string, epoch: number }[]) => Promise<{ renewed: string[], lost: string[] }>, complete: (nodeId: string, jobId: string, epoch: number, result: any) => Promise<void>, fail: (nodeId: string, jobId: string, epoch: number, error: string) => Promise<void> },
 *   info: any,
 *   maxAgentJobs: number,
 *   heartbeatMs: number,
 *   pollMs?: number,
 *   execute: (job: any, signal: AbortSignal) => Promise<any>,
 *   log?: (msg: string) => void,
 *   now?: () => number,
 * }} o
 */
export const createNodeDaemon = ({
  client,
  info,
  maxAgentJobs,
  heartbeatMs,
  pollMs = 2000,
  execute,
  log = () => {},
  now = Date.now,
}) => {
  /** @type {Map<string, { job: Lease, controller: AbortController, timer: ReturnType<typeof setTimeout> }>} */
  const active = new Map();
  /** @type {string | null} */
  let nodeId = null;
  let stopped = false;
  let polling = false;
  let again = false;
  /** @type {ReturnType<typeof setInterval> | null} */
  let pollTimer = null;
  /** @type {ReturnType<typeof setInterval> | null} */
  let beatTimer = null;
  /** @type {Set<Promise<void>>} */
  const running = new Set();

  /** @param {any} job */
  const launch = (job) => {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort('deadline'),
      Math.max(0, job.deadlineAt - now()),
    );
    active.set(job.id, { job, controller, timer });
    const id = /** @type {string} */ (nodeId);
    const task = (async () => {
      try {
        const result = await execute(job, controller.signal);
        if (controller.signal.aborted && controller.signal.reason !== 'deadline') return;
        await client.complete(id, job.id, job.epoch, result);
      } catch (error) {
        if (controller.signal.aborted && controller.signal.reason !== 'deadline') return;
        const message = error instanceof Error ? error.message : String(error);
        log(`job ${job.id} (${job.kind}) failed on this node: ${message}`);
        await client
          .fail(id, job.id, job.epoch, message)
          .catch((e) => log(`could not report: ${e.message}`));
      } finally {
        clearTimeout(timer);
        active.delete(job.id);
      }
    })()
      .catch((error) => log(`job ${job.id}: ${error.message}`))
      .finally(() => {
        running.delete(task);
        if (!stopped) void poll();
      });
    running.add(task);
  };

  const poll = async () => {
    if (stopped || !nodeId) return;
    if (polling) {
      again = true;
      return;
    }
    polling = true;
    try {
      do {
        again = false;
        const free = maxAgentJobs - active.size;
        if (free <= 0) break;
        const jobs = await client.lease(nodeId, free);
        for (const job of jobs) launch(job);
      } while (again && !stopped);
    } catch (error) {
      log(`lease failed: ${/** @type {Error} */ (error).message}`);
    } finally {
      polling = false;
    }
  };

  const beat = async () => {
    if (stopped || !nodeId || active.size === 0) return;
    try {
      const leases = [...active.values()].map(({ job }) => ({ id: job.id, epoch: job.epoch }));
      const { lost } = await client.heartbeat(nodeId, leases);
      for (const id of lost) {
        const entry = active.get(id);
        if (entry) {
          log(`lost the lease on job ${id}; abandoning it`);
          entry.controller.abort('lost');
        }
      }
    } catch (error) {
      log(`heartbeat failed: ${/** @type {Error} */ (error).message}`);
    }
  };

  return {
    start: async () => {
      nodeId = await client.register(info);
      pollTimer = setInterval(() => void poll(), pollMs);
      beatTimer = setInterval(() => void beat(), heartbeatMs);
      // The process stays up for its server or CLI, not for these timers.
      pollTimer.unref?.();
      beatTimer.unref?.();
      await poll();
      return nodeId;
    },
    /** Lease now instead of at the next poll, e.g. after new work was queued. */
    wake: () => void poll(),
    /** Stop leasing, abort running jobs without reporting them, and wait for them to unwind. */
    stop: async () => {
      stopped = true;
      if (pollTimer) clearInterval(pollTimer);
      if (beatTimer) clearInterval(beatTimer);
      for (const { controller } of active.values()) controller.abort('stopped');
      await Promise.allSettled([...running]);
    },
    activeCount: () => active.size,
  };
};
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/daemon.test.mjs`
Expected: PASS (5 tests).

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npx prettier --write swarm tests/swarm && npm run format:check
git add swarm/client-local.js swarm/node/daemon.js tests/swarm/daemon.test.mjs
git commit -m "feat(swarm): add the node daemon and the local scheduler client"
```

---

### Task 12: Integrator (merge queue)

**Files:**
- Create: `swarm/broker/integrator.js`
- Test: `tests/swarm/integrator.test.mjs`

**Interfaces:**
- Consumes: `git`, `gitOut`, `isAncestor`, `casRef`, `epicBranch`, `runBranch` (Task 4); `scopeGuard`, `runCheckTwice`, `runSetup`, `createSemaphore` (Task 5); `getEpic` (Task 6); `applyMergeResult`, `applyIntegrateResult`, `nextMergeCandidate`, `nextIntegration`, `applyJobResult` (Task 7).
- Produces (from `swarm/broker/integrator.js`): `createIntegrator({ store, exchange, swarmDir, settings, verifySem, setupCacheRoot, now?, log?, onRunBranch?, onRunDone? })` → `{ kick(): Promise<void>, idle(): Promise<void> }`. `kick` drains the queue: every `QUEUED` task, oldest first, then every `INTEGRATING` epic. A second `kick` during a drain makes the drain loop once more. `onRunBranch(runId)` runs after the run branch moves and **before** the database records it, so a run is never `DONE` before its branch is published. `onRunDone(runId)` runs after.

Merge results it passes to `applyMergeResult`: `{ ok: true, mergeSha }`,
`{ conflict: true, files }`, `{ verifyFailed: true, output }` or `{ error }`.
A setup failure on the merged tree is `{ error }`: the task's code isn't to
blame. If the task's head is already an ancestor of the epic tip, the
broker crashed after the compare-and-swap. The merge is recorded, not
repeated.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/integrator.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { git, gitOut } from '../../swarm/git.js';
import { openStore } from '../../swarm/store.js';
import { createScheduler } from '../../swarm/scheduler.js';
import { applyJobResult } from '../../swarm/transitions.js';
import {
  ensureExchange,
  fetchBase,
  createRunRefs,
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
const task = (n, writeGlobs, deps = [], verify = null) => ({
  n,
  title: `T${n}`,
  brief: `b${n}`,
  writeGlobs,
  readGlobs: [],
  verify,
  deps,
});

const setup = async (tasks, settings = {}) => {
  const repo = await makeRepo();
  writeFile(repo, 'shared.txt', 'one\ntwo\nthree\n');
  await commitAll(repo, 'base');
  const swarmDir = path.join(tmpDir('swarm-int'), '.swarm');
  const exchange = await ensureExchange({ repoRoot: repo, swarmDir });
  const baseSha = await fetchBase({ exchange, repoRoot: repo, runId: 'r1' });
  await createRunRefs({ exchange, runId: 'r1', baseSha, epicSlug: 'main' });
  const store = openStore(':memory:');
  const scheduler = createScheduler({
    store,
    leaseMs: 90_000,
    deadlinesMin: {},
    applyResult: applyJobResult,
  });
  scheduler.createRun({ runId: 'r1', planPath: 'p.md', plan: { title: 'P', tasks }, baseSha });
  const done = [];
  const integrator = createIntegrator({
    store,
    exchange,
    swarmDir,
    settings: { ...SETTINGS, ...settings },
    verifySem: createSemaphore(1),
    setupCacheRoot: tmpDir('swarm-setup'),
    onRunDone: (runId) => done.push(runId),
  });
  const clone = tmpDir('swarm-clone');
  await git(clone, ['clone', '-q', exchange, '.']);

  /** Commit `files` on top of `sha` and push the result to the exchange. */
  const commitOn = async (sha, files) => {
    await git(clone, ['fetch', '-q', 'origin', '+refs/*:refs/remotes/all/*']);
    await git(clone, ['checkout', '-q', '--detach', sha]);
    for (const [rel, text] of Object.entries(files)) writeFile(clone, rel, text);
    const head = await commitAll(clone, `edit ${Object.keys(files).join(' ')}`);
    await git(clone, ['push', '-q', 'origin', `HEAD:refs/test/${head}`]);
    return head;
  };
  const leased = [];
  /** Lease task n's implement job, commit `files`, and get it approved: QUEUED. */
  const approve = async (n, files) => {
    leased.push(...scheduler.lease('local', 10));
    const i = leased.findIndex((j) => j.kind === 'IMPLEMENT' && j.input.n === n);
    const [job] = leased.splice(i, 1);
    const head = await commitOn(job.input.forkSha, files);
    scheduler.complete('local', job.id, job.epoch, {
      outcome: 'done',
      headSha: head,
      sessionID: 's',
    });
    leased.push(...scheduler.lease('local', 10));
    const r = leased.findIndex((j) => j.kind === 'REVIEW' && j.input.n === n);
    const [review] = leased.splice(r, 1);
    scheduler.complete('local', review.id, review.epoch, { outcome: 'approve' });
    return head;
  };
  const taskRow = (n) => store.get('SELECT * FROM tasks WHERE n = ?', n);
  const epicRow = () => store.get('SELECT * FROM epics');
  const epicTip = () => gitOut(exchange, ['rev-parse', `refs/heads/${epicBranch('r1', 'main')}`]);
  return {
    store,
    scheduler,
    exchange,
    integrator,
    approve,
    commitOn,
    taskRow,
    epicRow,
    epicTip,
    done,
    leased,
    baseSha,
  };
};

test('approved tasks merge one at a time and unblock their dependents', async () => {
  const s = await setup([task(1, ['a.txt']), task(2, ['b.txt']), task(3, ['c.txt'], [1])]);
  const h1 = await s.approve(1, { 'a.txt': 'a\n' });
  const h2 = await s.approve(2, { 'b.txt': 'b\n' });
  await s.integrator.kick();
  assert.equal(s.taskRow(1).status, 'MERGED');
  assert.equal(s.taskRow(2).status, 'MERGED');
  const tip = await s.epicTip();
  assert.equal(s.epicRow().tip_sha, tip);
  for (const h of [h1, h2])
    assert.equal(
      (await git(s.exchange, ['merge-base', '--is-ancestor', h, tip], { allowFail: true })).code,
      0,
    );
  assert.equal(
    await gitOut(s.exchange, ['rev-list', '--merges', '--count', tip]),
    '2',
    'one --no-ff merge per task',
  );
  assert.equal(s.taskRow(3).status, 'READY', 'task 3 was unblocked');
  const [next] = s.scheduler.lease('local', 1);
  assert.equal(next.input.forkSha, tip, 'task 3 forks from the merged tip');
});

test('a conflicting merge escalates the task and leaves the branch alone', async () => {
  // The scheduler never runs overlapping tasks side by side, so a conflict
  // means the plan's file lists were wrong. Stage one by hand: task 2 forks
  // from the old tip after task 1 changed the same lines.
  const s = await setup([task(1, ['shared.txt']), task(2, ['other.txt'])]);
  const tipBefore = await s.epicTip();
  await s.approve(1, { 'shared.txt': 'ONE\ntwo\nthree\n' });
  await s.integrator.kick();
  assert.equal(s.taskRow(1).status, 'MERGED');
  const head2 = await s.commitOn(tipBefore, { 'shared.txt': 'uno\ntwo\nthree\n' });
  s.store.run(
    "UPDATE tasks SET status = 'QUEUED', write_globs = '[\"shared.txt\"]', fork_sha = ?, head_sha = ?, queued_at = 1 WHERE n = 2",
    tipBefore,
    head2,
  );
  const tip = await s.epicTip();
  await s.integrator.kick();
  assert.equal(s.taskRow(2).status, 'ESCALATED');
  assert.match(s.taskRow(2).reason, /merge conflict in shared\.txt/);
  assert.equal(await s.epicTip(), tip);
});

test('a merged tree that fails its check sends the task to a fix round', async () => {
  const s = await setup([task(1, ['a.txt'], [], 'grep -q good a.txt')]);
  await s.approve(1, { 'a.txt': 'bad\n' });
  const tip = await s.epicTip();
  await s.integrator.kick();
  assert.equal(s.taskRow(1).status, 'FIXING');
  assert.match(s.taskRow(1).findings, /The merged tree failed its check/);
  assert.equal(await s.epicTip(), tip);
});

test('a merge that happened before a crash is recorded, not repeated', async () => {
  const s = await setup([task(1, ['a.txt'])]);
  const head = await s.approve(1, { 'a.txt': 'a\n' });
  // Simulate a crash after the ref moved but before the DB heard of it.
  await git(s.exchange, ['update-ref', `refs/heads/${epicBranch('r1', 'main')}`, head]);
  await s.integrator.kick();
  assert.equal(s.taskRow(1).status, 'MERGED');
  assert.equal(s.epicRow().tip_sha, head);
});

test('after the final review the epic merges into the run branch and the run is done', async () => {
  const s = await setup([task(1, ['a.txt'])], { verify: 'test -f a.txt' });
  await s.approve(1, { 'a.txt': 'a\n' });
  await s.integrator.kick();
  assert.equal(s.epicRow().status, 'FINAL_REVIEW');
  const [final] = s.scheduler.lease('local', 1);
  assert.equal(final.kind, 'FINAL_REVIEW');
  s.scheduler.complete('local', final.id, final.epoch, { outcome: 'approve' });
  await s.integrator.kick();
  assert.equal(s.epicRow().status, 'INTEGRATED');
  assert.equal(s.store.get('SELECT status FROM runs').status, 'DONE');
  const runTip = await gitOut(s.exchange, ['rev-parse', `refs/heads/${runBranch('r1')}`]);
  assert.equal(await gitOut(s.exchange, ['rev-parse', `${runTip}^2`]), await s.epicTip());
  assert.deepEqual(s.done, ['r1']);
});

test('an approved final fix moves the epic branch before integration', async () => {
  const s = await setup([task(1, ['a.txt'])]);
  await s.approve(1, { 'a.txt': 'a\n' });
  await s.integrator.kick();
  const [final] = s.scheduler.lease('local', 1);
  s.scheduler.complete('local', final.id, final.epoch, {
    outcome: 'changes',
    findings: 'a is thin',
  });
  const [fix] = s.scheduler.lease('local', 1);
  assert.equal(fix.kind, 'FINAL_FIX');
  const fixed = await s.commitOn(fix.input.startSha, { 'a.txt': 'a, better\n' });
  s.scheduler.complete('local', fix.id, fix.epoch, { outcome: 'done', headSha: fixed });
  const [again] = s.scheduler.lease('local', 1);
  s.scheduler.complete('local', again.id, again.epoch, { outcome: 'approve' });
  await s.integrator.kick();
  assert.equal(await s.epicTip(), fixed);
  assert.equal(s.store.get('SELECT status FROM runs').status, 'DONE');
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/integrator.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `swarm/broker/integrator.js`.

- [ ] **Step 3: Implement**

Create `swarm/broker/integrator.js`:

```js
// @ts-check
/**
 * The merge queue. One approved task at a time: merge its commits into the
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
 * @param {{
 *   store: import('../store.js').Store,
 *   exchange: string,
 *   swarmDir: string,
 *   settings: any,
 *   verifySem: { run: <T>(fn: () => Promise<T>) => Promise<T> },
 *   setupCacheRoot: string,
 *   now?: () => number,
 *   log?: (msg: string) => void,
 *   onRunBranch?: (runId: string) => Promise<void> | void,
 *   onRunDone?: (runId: string) => Promise<void> | void,
 * }} o
 */
export const createIntegrator = ({
  store,
  exchange,
  swarmDir,
  settings,
  verifySem,
  setupCacheRoot,
  now = Date.now,
  log = () => {},
  onRunBranch = () => {},
  onRunDone = () => {},
}) => {
  /** A clean worktree of the exchange repo at `sha`. @param {string} name @param {string} sha */
  const worktreeAt = async (name, sha) => {
    const dir = path.join(swarmDir, 'integration', name);
    if (fs.existsSync(path.join(dir, '.git'))) {
      await git(dir, ['merge', '--abort'], { allowFail: true });
      await git(dir, ['checkout', '-q', '--detach', '--force', sha]);
      await git(dir, ['clean', '-q', '-fd']);
    } else {
      fs.rmSync(dir, { recursive: true, force: true });
      await git(exchange, ['worktree', 'prune']);
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      await git(exchange, ['worktree', 'add', '-q', '--detach', dir, sha]);
    }
    return dir;
  };

  /**
   * Setup, then each check command, on the tree in `dir`.
   * @param {string} dir @param {(string | null)[]} commands
   * @returns {Promise<{ ok: true } | { ok: false, setupFailed?: boolean, output: string }>}
   */
  const check = async (dir, commands) => {
    const unique = [...new Set(commands.filter(Boolean))];
    if (!unique.length) return { ok: true };
    const setup = await runSetup({
      dir,
      setup: settings.setup,
      setupCache: settings.setupCache,
      keyFiles: settings.setupKeyFiles,
      cacheRoot: setupCacheRoot,
    });
    if (!setup.ok)
      return { ok: false, setupFailed: true, output: `setup failed:\n${setup.output ?? ''}` };
    for (const command of unique) {
      const r = await verifySem.run(() =>
        runCheckTwice(/** @type {string} */ (command), { cwd: dir }),
      );
      if (r.flaky) log(`check "${command}" failed once and then passed: flaky`);
      if (!r.ok)
        return {
          ok: false,
          output: `\`${command}\` ${r.timedOut ? 'timed out' : `exited ${r.code}`}:\n\n${r.output}`,
        };
    }
    return { ok: true };
  };

  /** @param {string} dir */
  const conflictedFiles = async (dir) =>
    (await gitOut(dir, ['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean);

  /** @param {any} task */
  const mergeTask = async (task) => {
    const epic = getEpic(store, task.epic_id);
    const ref = `refs/heads/${epic.branch}`;
    const tip = await gitOut(exchange, ['rev-parse', ref]);
    if (await isAncestor(exchange, task.head_sha, tip)) {
      // Merged before a crash, but not recorded.
      applyMergeResult(store, now(), task.id, { ok: true, mergeSha: tip });
      return;
    }
    const scope = await scopeGuard({
      cwd: exchange,
      base: task.fork_sha,
      head: task.head_sha,
      writeGlobs: JSON.parse(task.write_globs),
      protectedGlobs: settings.protected,
      maxChangedFiles: settings.maxChangedFiles,
    });
    if (!scope.ok) {
      applyMergeResult(store, now(), task.id, { error: `scope: ${scope.violations.join('; ')}` });
      return;
    }
    const dir = await worktreeAt(epic.id, tip);
    const merge = await git(
      dir,
      [
        'merge',
        '-q',
        '--no-ff',
        '--no-edit',
        '-m',
        `superswarm: merge task ${task.n}: ${task.title}`,
        task.head_sha,
      ],
      { allowFail: true },
    );
    if (merge.code !== 0) {
      const files = await conflictedFiles(dir);
      await git(dir, ['merge', '--abort'], { allowFail: true });
      if (files.length) applyMergeResult(store, now(), task.id, { conflict: true, files });
      else applyMergeResult(store, now(), task.id, { error: merge.stderr });
      return;
    }
    const verdict = await check(dir, [task.verify_cmd, settings.verify]);
    if (!verdict.ok) {
      applyMergeResult(
        store,
        now(),
        task.id,
        'setupFailed' in verdict && verdict.setupFailed
          ? { error: verdict.output }
          : { verifyFailed: true, output: verdict.output },
      );
      return;
    }
    const mergeSha = await gitOut(dir, ['rev-parse', 'HEAD']);
    if (!(await casRef(exchange, ref, mergeSha, tip))) {
      applyMergeResult(store, now(), task.id, { error: `${epic.branch} moved during the merge` });
      return;
    }
    applyMergeResult(store, now(), task.id, { ok: true, mergeSha });
    log(`merged task ${task.n} into ${epic.branch} at ${mergeSha.slice(0, 10)}`);
  };

  /** @param {any} epic */
  const integrateEpic = async (epic) => {
    const run = store.get('SELECT * FROM runs WHERE id = ?', epic.run_id);
    const epicRef = `refs/heads/${epic.branch}`;
    const runRef = `refs/heads/${run.run_branch}`;
    let tip = await gitOut(exchange, ['rev-parse', epicRef]);

    if (epic.final_head && epic.final_head !== tip) {
      if (!(await isAncestor(exchange, tip, epic.final_head))) {
        applyIntegrateResult(store, now(), epic.id, {
          ok: false,
          output: 'the final fix does not build on the epic branch',
        });
        return;
      }
      const dir = await worktreeAt(epic.id, epic.final_head);
      const verdict = await check(dir, [settings.verify]);
      if (!verdict.ok) {
        applyIntegrateResult(store, now(), epic.id, { ok: false, output: verdict.output });
        return;
      }
      if (!(await casRef(exchange, epicRef, epic.final_head, tip))) {
        applyIntegrateResult(store, now(), epic.id, { ok: false, output: `${epic.branch} moved` });
        return;
      }
      tip = epic.final_head;
    }

    const runTip = await gitOut(exchange, ['rev-parse', runRef]);
    let runSha = runTip;
    if (!(await isAncestor(exchange, tip, runTip))) {
      const dir = await worktreeAt(`run-${run.id}`, runTip);
      const merge = await git(
        dir,
        [
          'merge',
          '-q',
          '--no-ff',
          '--no-edit',
          '-m',
          `superswarm: merge ${epic.slug} (${epic.title})`,
          tip,
        ],
        { allowFail: true },
      );
      if (merge.code !== 0) {
        const files = await conflictedFiles(dir);
        await git(dir, ['merge', '--abort'], { allowFail: true });
        applyIntegrateResult(store, now(), epic.id, {
          ok: false,
          output: files.length ? `merge conflict in ${files.join(', ')}` : merge.stderr,
        });
        return;
      }
      // The run branch had nothing else: the merged tree is the epic's verified tree.
      if (runTip !== epic.fork_sha) {
        const verdict = await check(dir, [settings.verify]);
        if (!verdict.ok) {
          applyIntegrateResult(store, now(), epic.id, { ok: false, output: verdict.output });
          return;
        }
      }
      runSha = await gitOut(dir, ['rev-parse', 'HEAD']);
      if (!(await casRef(exchange, runRef, runSha, runTip))) {
        applyIntegrateResult(store, now(), epic.id, {
          ok: false,
          output: `${run.run_branch} moved`,
        });
        return;
      }
    }
    // Publish first, so a run is never DONE before its branch is in the repository.
    await onRunBranch(run.id);
    const { runDone } = applyIntegrateResult(store, now(), epic.id, {
      ok: true,
      tipSha: tip,
      runSha,
    });
    log(`integrated ${epic.branch} into ${run.run_branch} at ${runSha.slice(0, 10)}`);
    if (runDone) await onRunDone(run.id);
  };

  /** One unit of work; false when there was none. */
  const step = async () => {
    const task = nextMergeCandidate(store);
    if (task) {
      try {
        await mergeTask(task);
      } catch (error) {
        log(`merge of task ${task.n} failed: ${/** @type {Error} */ (error).message}`);
        applyMergeResult(store, now(), task.id, { error: /** @type {Error} */ (error).message });
      }
      return true;
    }
    const epic = nextIntegration(store);
    if (epic) {
      try {
        await integrateEpic(epic);
      } catch (error) {
        log(`integration of ${epic.slug} failed: ${/** @type {Error} */ (error).message}`);
        applyIntegrateResult(store, now(), epic.id, {
          ok: false,
          output: /** @type {Error} */ (error).message,
        });
      }
      return true;
    }
    return false;
  };

  /** @type {Promise<void> | null} */
  let loop = null;
  let again = false;
  const kick = () => {
    if (loop) {
      again = true;
      return loop;
    }
    loop = (async () => {
      try {
        do {
          again = false;
          while (await step()) {
            /* keep merging */
          }
        } while (again);
      } finally {
        loop = null;
      }
    })();
    return loop;
  };

  return {
    /** Start (or continue) draining the queue. Resolves when it is empty. */
    kick,
    /** Resolves when no merge is in progress. */
    idle: () => loop ?? Promise.resolve(),
  };
};
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/integrator.test.mjs`
Expected: PASS (6 tests).

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npx prettier --write swarm tests/swarm && npm run format:check
git add swarm/broker/integrator.js tests/swarm/integrator.test.mjs
git commit -m "feat(swarm): add the integrator (serialized merge queue)"
```

---

### Task 13: Broker and HTTP API

**Files:**
- Create: `swarm/paths.js`
- Create: `swarm/broker/broker.js`
- Create: `swarm/broker/http.js`
- Create: `swarm/render.js`
- Create: `tests/swarm/helpers/fake-runner-module.mjs`
- Test: `tests/swarm/broker.test.mjs`

**Interfaces:**
- Consumes: everything from Tasks 2–12. `resolveSettings` (Task 1).
- Produces:
  - From `swarm/paths.js`: `packageRoot`, `packageVersion()`, `swarmDirFor(repoRoot)`, `ensureSwarmDir(repoRoot)` (creates `.swarm/` with a `.gitignore` of `*`), `homeDir(swarm, env?)` (`swarm.home`, else `$SUPERSWARM_HOME`, else `~/.superswarm`).
  - From `swarm/broker/broker.js`: `createBroker({ repoRoot, settings, runnerFactory, log?, now?, tickMs?, onIdle? })` → `Promise<{ startRun({ planPath }), status(), pause(run), resume(run), cancel(run), retry(id), sync(run), settle(), stop() }>`. `run` may be `'latest'`. `startRun` returns `{ runId, branch, tasks, warnings }`. `status()` returns `{ runs (scheduler.status()), nodes, activeJobs }`. Also `clearStaleGitLocks(gitDir)`.
  - From `swarm/broker/http.js`: `startHttp({ broker, token, onShutdown, version })` → `Promise<{ server, port }>`, bound to 127.0.0.1 on an ephemeral port. Routes: `GET /api/health`, `GET /api/status`, `POST /api/runs {planPath}`, `POST /api/runs/:run/(pause|resume|cancel|sync)`, `POST /api/retry/:id`, `POST /api/shutdown`. Every request needs `Authorization: Bearer <token>`. Errors are `{ error }` with status 400, or the error's own `status` (409 for a stale lease).
  - From `swarm/render.js`: `renderStatus(status, { now?, all? })` → text.
  - From `tests/swarm/helpers/fake-runner-module.mjs`: `createRunner()`, a runner module for broker, CLI and end-to-end tests (`swarm.runner` can point at it).

On start, the broker requeues jobs the last broker left leased on the local
node (`recoverAfterRestart`) and removes stale `*.lock` files from the
exchange repo and the node cache. The broker lock (Task 14) guarantees no
other broker is using them. The local node starts lazily: on the first
`startRun`, `resume` or `retry`, or at once if a run is executing or paused.
A missing `swarm.opencode.url` therefore fails `start` with a clear message
instead of failing the broker. A 5 s tick reaps expired leases, kicks the
merge queue, and calls `onIdle` after `swarm.idleExitMinutes` with no run
executing.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/helpers/fake-runner-module.mjs`:

```js
/**
 * A runner module for end-to-end tests (`swarm.runner` points here).
 * Implementers create each `- Create: \`path\`` file from their brief and
 * commit; a brief line `FAKE: stray-once` makes the first attempt also
 * write `stray.txt`, which the gate retry then removes. Reviewers approve.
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
      if (agent.includes('implementer')) {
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

Create `tests/swarm/broker.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolveSettings } from '../../core/config.js';
import { gitOut } from '../../swarm/git.js';
import { createBroker } from '../../swarm/broker/broker.js';
import { startHttp } from '../../swarm/broker/http.js';
import { renderStatus } from '../../swarm/render.js';
import { createRunner } from './helpers/fake-runner-module.mjs';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

const PLAN = `# Tiny Plan

## Task Order & Dependencies

| Task | Agent | Depends on | Parallel with | Shared-file note |
|---|---|---|---|---|
| 1 — One | implementer | — | 2 | — |
| 2 — Two | implementer | — | 1 | — |
| 3 — Three | implementer | 1 | — | — |

### Task 1: One

**Files:**
- Create: \`src/one.js\`

### Task 2: Two

**Files:**
- Create: \`src/two.js\`

### Task 3: Three

**Files:**
- Create: \`src/three.js\`
`;

const until = async (cond, ms = 20000) => {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
};

const setup = async (t) => {
  const repo = await makeRepo();
  writeFile(repo, 'docs/plan.md', PLAN);
  await commitAll(repo, 'plan');
  const settings = resolveSettings({
    projectFile: { swarm: { verify: 'node -e "process.exit(0)"', home: tmpDir('swarm-home') } },
  });
  const broker = await createBroker({
    repoRoot: repo,
    settings,
    runnerFactory: createRunner,
    tickMs: 50,
  });
  t.after(() => broker.stop());
  return { repo, broker };
};

test('a run executes every task, integrates, and lands its branch in the repository', async (t) => {
  const { repo, broker } = await setup(t);
  const started = await broker.startRun({ planPath: 'docs/plan.md' });
  assert.equal(started.tasks, 3);
  assert.deepEqual(started.warnings, []);
  await until(() => broker.status().runs[0].status === 'DONE');
  const run = broker.status().runs[0];
  assert.deepEqual(
    run.tasks.map((t) => t.status),
    ['MERGED', 'MERGED', 'MERGED'],
  );
  const files = await gitOut(repo, ['ls-tree', '-r', '--name-only', started.branch]);
  for (const f of ['src/one.js', 'src/two.js', 'src/three.js']) assert.ok(files.includes(f), f);
  assert.equal(
    await gitOut(repo, ['rev-parse', '--abbrev-ref', 'HEAD']),
    'main',
    'your checkout is untouched',
  );
  assert.match(renderStatus(broker.status()), /DONE — 3\/3 merged/);
});

test('uncommitted changes produce a warning', async (t) => {
  const { repo, broker } = await setup(t);
  fs.appendFileSync(path.join(repo, 'README.md'), 'dirty\n');
  const started = await broker.startRun({ planPath: 'docs/plan.md' });
  assert.match(started.warnings[0], /uncommitted changes/);
});

test('the HTTP API needs the token and serves status', async (t) => {
  const { broker } = await setup(t);
  const { server, port } = await startHttp({
    broker,
    token: 'sekret',
    onShutdown: () => {},
    version: 'test',
  });
  const call = (p, init = {}) => fetch(`http://127.0.0.1:${port}${p}`, init);
  assert.equal((await call('/api/status')).status, 401);
  assert.equal(
    (await call('/api/status', { headers: { authorization: 'Bearer wrong!' } })).status,
    401,
  );
  const ok = await call('/api/health', { headers: { authorization: 'Bearer sekret' } });
  assert.equal((await ok.json()).version, 'test');
  const bad = await call('/api/runs', {
    method: 'POST',
    headers: { authorization: 'Bearer sekret', 'content-type': 'application/json' },
    body: JSON.stringify({ planPath: 'docs/missing.md' }),
  });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /ENOENT/);
  server.closeAllConnections();
  server.close();
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/broker.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `swarm/broker/broker.js`.

- [ ] **Step 3: Implement**

Create `swarm/paths.js`:

```js
// @ts-check
/** Where swarm state lives. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The package root (the directory holding package.json). */
export const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** This superswarm's version, from package.json. */
export const packageVersion = () =>
  JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version;

/** The per-repository state directory. @param {string} repoRoot */
export const swarmDirFor = (repoRoot) => path.join(repoRoot, '.swarm');

/** Create `.swarm/`, ignored by git as a whole. @param {string} repoRoot */
export const ensureSwarmDir = (repoRoot) => {
  const dir = swarmDirFor(repoRoot);
  fs.mkdirSync(dir, { recursive: true });
  const ignore = path.join(dir, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
  return dir;
};

/**
 * Where node caches and worktrees live: `swarm.home`, else
 * $SUPERSWARM_HOME, else ~/.superswarm.
 * @param {{ home?: string | null }} swarm @param {Record<string, string | undefined>} [env]
 */
export const homeDir = (swarm, env = process.env) =>
  swarm.home || env.SUPERSWARM_HOME || path.join(os.homedir(), '.superswarm');
```

Create `swarm/broker/broker.js`:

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
import { gitOut } from '../git.js';
import { openStore } from '../store.js';
import { parsePlan } from '../plan.js';
import { createScheduler, newRunId, LOCAL_NODE_ID } from '../scheduler.js';
import { applyJobResult, retryEntity } from '../transitions.js';
import { ensureExchange, fetchBase, createRunRefs, syncBack, runBranch } from '../exchange.js';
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

  const onChange = () => {
    daemon?.wake();
    void integrator
      .kick()
      .then(() => daemon?.wake())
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
      if (executing()) idleSince = now();
      else if (now() - idleSince > swarm.idleExitMinutes * 60_000) onIdle();
    } catch (error) {
      log(`tick: ${/** @type {Error} */ (error).message}`);
    }
  }, tickMs);
  timer.unref?.();

  /** @param {{ planPath: string }} o */
  const startRun = async ({ planPath }) => {
    const abs = path.resolve(repoRoot, planPath);
    const plan = parsePlan(fs.readFileSync(abs, 'utf8'));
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
    await createRunRefs({ exchange, runId, baseSha, epicSlug: 'main' });
    scheduler.createRun({ runId, planPath: rel, plan, baseSha });
    idleSince = now();
    onChange();
    log(`run ${runId} started from ${baseSha.slice(0, 10)}: ${plan.tasks.length} tasks`);
    return { runId, branch: runBranch(runId), tasks: plan.tasks.length, warnings };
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
    /** @param {string} runId */
    resume: async (runId) => {
      await ensureNode();
      const ok = scheduler.resumeRun(latest(runId));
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

Create `swarm/broker/http.js`:

```js
// @ts-check
/**
 * The broker's loopback HTTP API. Every request needs the bearer token
 * from `.swarm/broker.json`; the server binds 127.0.0.1 only.
 */
import http from 'node:http';
import crypto from 'node:crypto';

/** @param {string} a @param {string} b */
const sameToken = (a, b) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/**
 * @param {{ broker: Awaited<ReturnType<typeof import('./broker.js').createBroker>>, token: string, onShutdown: () => void, version: string }} o
 * @returns {Promise<{ server: http.Server, port: number }>}
 */
export const startHttp = ({ broker, token, onShutdown, version }) => {
  /** @type {[string, RegExp, (m: RegExpMatchArray, body: any) => Promise<unknown> | unknown][]} */
  const routes = [
    ['GET', /^\/api\/health$/, () => ({ ok: true, version, pid: process.pid })],
    ['GET', /^\/api\/status$/, () => broker.status()],
    [
      'POST',
      /^\/api\/runs$/,
      (_m, body) => broker.startRun({ planPath: String(body.planPath ?? '') }),
    ],
    ['POST', /^\/api\/runs\/([\w.-]+)\/pause$/, (m) => ({ ok: broker.pause(m[1]) })],
    ['POST', /^\/api\/runs\/([\w.-]+)\/resume$/, async (m) => ({ ok: await broker.resume(m[1]) })],
    ['POST', /^\/api\/runs\/([\w.-]+)\/cancel$/, (m) => ({ ok: broker.cancel(m[1]) })],
    ['POST', /^\/api\/runs\/([\w.-]+)\/sync$/, (m) => broker.sync(m[1])],
    ['POST', /^\/api\/retry\/([\w-]+)$/, (m) => broker.retry(m[1])],
    [
      'POST',
      /^\/api\/shutdown$/,
      () => {
        setImmediate(onShutdown);
        return { ok: true };
      },
    ],
  ];

  const server = http.createServer(async (req, res) => {
    /** @param {number} code @param {unknown} data */
    const send = (code, data) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (!sameToken(req.headers.authorization ?? '', `Bearer ${token}`))
      return send(401, { error: 'bad token' });
    const url = new URL(req.url ?? '/', 'http://localhost');
    for (const [method, pattern, handler] of routes) {
      const m = url.pathname.match(pattern);
      if (!m || req.method !== method) continue;
      try {
        let text = '';
        for await (const chunk of req) text += chunk;
        return send(200, await handler(m, text ? JSON.parse(text) : {}));
      } catch (error) {
        const e = /** @type {any} */ (error);
        return send(e.status ?? 400, { error: e.message });
      }
    }
    return send(404, { error: `no route ${req.method} ${url.pathname}` });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = /** @type {import('node:net').AddressInfo} */ (server.address());
      resolve({ server, port: address.port });
    });
  });
};
```

Create `swarm/render.js`:

```js
// @ts-check
/** Plain-text rendering of the broker's status, for the CLI and `/swarm`. */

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

/**
 * @param {{ runs: any[], nodes: any[], activeJobs: number }} status
 * @param {{ now?: number, all?: boolean }} [o]
 */
export const renderStatus = (status, { now = Date.now(), all = false } = {}) => {
  if (!status.runs.length) return 'No swarm runs yet. Start one with: superswarm start <plan.md>';
  const runs = all ? status.runs : status.runs.slice(0, 1);
  const lines = [];
  for (const run of runs) {
    const merged = run.tasks.filter((/** @type {any} */ t) => t.status === 'MERGED').length;
    const cost = run.spent_micros ? ` · $${(run.spent_micros / 1e6).toFixed(2)}` : '';
    lines.push(
      `${run.id} — ${run.status} — ${merged}/${run.tasks.length} merged${cost} — ${run.plan_path}`,
    );
    if (run.reason) lines.push(`  ${run.reason}`);
    for (const epic of run.epics) {
      if (!['EXECUTING', 'INTEGRATED'].includes(epic.status)) {
        lines.push(`  epic ${epic.slug}: ${epic.status}${epic.reason ? ` — ${epic.reason}` : ''}`);
      }
    }
    for (const t of run.tasks) {
      const round = t.fix_round ? ` (fix ${t.fix_round})` : '';
      const why =
        t.status === 'ESCALATED' && t.reason
          ? ` — ${t.reason} [retry: superswarm retry ${t.id}]`
          : '';
      lines.push(
        `  ${ICON[t.status] ?? '?'} ${String(t.n).padStart(2)} ${t.title} — ${t.status}${round}${why}`,
      );
    }
    if (run.leased.length) {
      lines.push('  running:');
      for (const j of run.leased) {
        lines.push(
          `    ${j.kind}${j.n ? ` task ${j.n}` : ''} on ${j.lease_node} (${ago(now - j.updated_at)})`,
        );
      }
    }
    if (run.status === 'DONE') lines.push(`  result: branch ${run.run_branch}`);
  }
  return lines.join('\n');
};
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/broker.test.mjs`, then run it four more times.
Expected: PASS (3 tests) every time. A run must never read `DONE` before
its branch is in the repository. If the first test fails intermittently
with `Not a valid object name swarm/…`, the integrator records the
integration before `onRunBranch` has finished.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npx prettier --write swarm tests/swarm && npm run format:check
git add swarm/paths.js swarm/broker/broker.js swarm/broker/http.js swarm/render.js tests/swarm/helpers/fake-runner-module.mjs tests/swarm/broker.test.mjs
git commit -m "feat(swarm): add the broker and its loopback HTTP API"
```

---

### Task 14: Broker process, CLI and doctor

**Files:**
- Create: `swarm/broker/process.js`
- Create: `swarm/doctor.js`
- Create: `swarm/cli-main.js`
- Create: `swarm/cli.js` (executable)
- Create: `tests/swarm/helpers/cli-env.mjs`
- Modify: `package.json` (add `bin`)
- Test: `tests/swarm/cli.test.mjs`

**Interfaces:**
- Consumes: `createBroker`, `startHttp`, `renderStatus`, `packageVersion`, `swarmDirFor` (Task 13); `createRunner` and `createOpenCodeRunner` (Task 9); `loadConfig` from `.opencode/lib/config-schema.js` and `resolveConfigDir` from `.opencode/lib/paths.js` (existing).
- Produces:
  - From `swarm/broker/process.js`: `brokerInfoPath(repoRoot)`, `brokerLogPath(repoRoot)`, `readBrokerInfo(repoRoot)`, `writeBrokerInfo(repoRoot, info)` (mode 0600, atomic rename), `alive(pid)` (a zombie counts as dead), `acquireLock(repoRoot)` → release function (throws if a live broker holds `.swarm/broker.lock`), `callBroker(info, method, route, body?)`, `runningBroker(repoRoot)` and `ensureBroker(repoRoot, { cliPath, timeoutMs?, env? })` → `BrokerInfo { pid, port, token, version, startedAt }`.
  - From `swarm/doctor.js`: `runDoctor({ repoRoot, settings })` → `[{ name, ok, detail }]`.
  - From `swarm/cli-main.js`: `main(argv): Promise<number | null>` (`null` means "keep running": the foreground broker).
  - `swarm/cli.js`: the `superswarm` executable. It hides node:sqlite's experimental warning, then loads `cli-main.js`.
  - From `tests/swarm/helpers/cli-env.mjs`: `cliRepo({ plan, swarm?, env? })` → `{ repo, cli(args), env }`, plus `CLI` and `FAKE_RUNNER`.

`ensureBroker` spawns `node --disable-warning=ExperimentalWarning swarm/cli.js broker --repo <root>`,
detached, with output appended to `.swarm/broker.log`, and waits until
`broker.json` names the new pid and `/api/health` answers. A broker killed
with `kill -9` leaves `broker.json` and `broker.lock` behind. Both are
detected as stale through the pid. A zombie is not alive: containers often
run a PID 1 that never reaps orphans, and signal 0 still reaches a zombie.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/helpers/cli-env.mjs`:

```js
/** A throwaway repository wired to the fake runner, and a way to run the CLI in it. */
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, writeFile, commitAll, tmpDir } from './git-fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const CLI = path.resolve(here, '../../../swarm/cli.js');
export const FAKE_RUNNER = path.join(here, 'fake-runner-module.mjs');

/** @param {{ plan: string, swarm?: object, env?: object }} o */
export const cliRepo = async ({ plan, swarm = {}, env = {} }) => {
  const repo = await makeRepo();
  writeFile(repo, 'docs/plan.md', plan);
  writeFile(
    repo,
    '.opencode/superagent.json',
    JSON.stringify({ swarm: { runner: FAKE_RUNNER, maxAgentJobs: 4, ...swarm } }, null, 2),
  );
  await commitAll(repo, 'plan and config');
  const fullEnv = {
    ...process.env,
    OPENCODE_CONFIG_DIR: tmpDir('swarm-occfg'),
    SUPERSWARM_HOME: tmpDir('swarm-home'),
    ...env,
  };
  /** @param {string[]} args @returns {Promise<{ code: number, stdout: string, stderr: string }>} */
  const cli = (args) =>
    new Promise((resolve) => {
      execFile(
        process.execPath,
        [CLI, ...args],
        { cwd: repo, env: fullEnv },
        (error, stdout, stderr) =>
          resolve({
            code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
            stdout,
            stderr,
          }),
      );
    });
  return { repo, cli, env: fullEnv };
};
```

Create `tests/swarm/cli.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gitOut } from '../../swarm/git.js';
import { cliRepo } from './helpers/cli-env.mjs';

const PLAN = `# CLI Plan

### Task 1: One

**Files:**
- Create: \`one.txt\`

### Task 2: Two

**Files:**
- Create: \`two.txt\`
`;

test('start, wait, status and stop drive a run through a background broker', async (t) => {
  const { repo, cli } = await cliRepo({ plan: PLAN });
  t.after(() => cli(['stop']));
  const start = await cli(['start', 'docs/plan.md']);
  assert.equal(start.code, 0, start.stderr);
  const [, runId] = start.stdout.match(/started run (\S+): 2 tasks/);
  const info = JSON.parse(fs.readFileSync(path.join(repo, '.swarm', 'broker.json'), 'utf8'));
  assert.equal(
    (fs.statSync(path.join(repo, '.swarm', 'broker.json')).mode & 0o777).toString(8),
    '600',
  );
  const wait = await cli(['wait', '--timeout', '60']);
  assert.equal(wait.code, 0, wait.stdout + wait.stderr);
  assert.match(wait.stdout, /DONE — 2\/2 merged/);
  const status = JSON.parse((await cli(['status', '--json'])).stdout);
  assert.equal(status.runs[0].id, runId);
  assert.equal(await gitOut(repo, ['show', `swarm/${runId}:one.txt`]), '// written for task 1');
  assert.equal(fs.readFileSync(path.join(repo, '.swarm', '.gitignore'), 'utf8'), '*\n');
  const stop = await cli(['stop']);
  assert.match(stop.stdout, new RegExp(`broker ${info.pid} is stopping`));
  for (let i = 0; i < 50 && fs.existsSync(path.join(repo, '.swarm', 'broker.json')); i += 1) {
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(!fs.existsSync(path.join(repo, '.swarm', 'broker.json')), 'the broker cleaned up');
});

test('a bad plan path is reported, and the broker keeps running', async (t) => {
  const { cli } = await cliRepo({ plan: PLAN });
  t.after(() => cli(['stop']));
  const r = await cli(['start', 'docs/nope.md']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /superswarm: .*nope\.md/);
  assert.equal((await cli(['status'])).code, 0);
});

test('status in a repository without runs does not start a broker', async () => {
  const { repo, cli } = await cliRepo({ plan: PLAN });
  const r = await cli(['status']);
  assert.match(r.stdout, /No swarm runs yet/);
  assert.ok(!fs.existsSync(path.join(repo, '.swarm')));
});

test('a disabled swarm refuses to start', async () => {
  const { cli } = await cliRepo({ plan: PLAN, swarm: { enabled: false } });
  const r = await cli(['start', 'docs/plan.md']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /the swarm is disabled/);
});

test('doctor passes with a runner module and fails without an OpenCode URL', async () => {
  const fake = await cliRepo({ plan: PLAN });
  const ok = await fake.cli(['doctor']);
  assert.equal(ok.code, 0, ok.stdout);
  assert.match(ok.stdout, /^ok {3}runner: test runner module/m);
  const real = await cliRepo({ plan: PLAN, swarm: { runner: 'opencode' } });
  const bad = await real.cli(['doctor']);
  assert.equal(bad.code, 1);
  assert.match(bad.stdout, /^FAIL opencode: swarm\.opencode\.url is not set/m);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/cli.test.mjs`
Expected: FAIL. Every CLI call exits non-zero, because `swarm/cli.js` does not exist.

- [ ] **Step 3: Implement**

Create `swarm/broker/process.js`:

```js
// @ts-check
/**
 * Finding, starting and talking to the per-repository broker process.
 * `.swarm/broker.json` (mode 0600) holds its port and bearer token while it
 * runs; `.swarm/broker.lock` holds its pid so two can never run at once.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { swarmDirFor } from '../paths.js';

/** @typedef {{ pid: number, port: number, token: string, version: string, startedAt: number }} BrokerInfo */

export const brokerInfoPath = (/** @type {string} */ repoRoot) =>
  path.join(swarmDirFor(repoRoot), 'broker.json');
const lockPath = (/** @type {string} */ repoRoot) =>
  path.join(swarmDirFor(repoRoot), 'broker.lock');
export const brokerLogPath = (/** @type {string} */ repoRoot) =>
  path.join(swarmDirFor(repoRoot), 'broker.log');

/** @param {string} repoRoot @returns {BrokerInfo | null} */
export const readBrokerInfo = (repoRoot) => {
  try {
    return JSON.parse(fs.readFileSync(brokerInfoPath(repoRoot), 'utf8'));
  } catch {
    return null;
  }
};

/** @param {string} repoRoot @param {BrokerInfo} info */
export const writeBrokerInfo = (repoRoot, info) => {
  const file = brokerInfoPath(repoRoot);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(info), { mode: 0o600 });
  fs.renameSync(tmp, file);
};

/**
 * Whether `pid` is a running process. A killed broker whose parent never
 * reaps it stays a zombie (common in containers, where PID 1 may not reap
 * orphans), and signal 0 still reaches a zombie; on Linux /proc tells.
 * @param {number} pid
 */
export const alive = (pid) => {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return /** @type {any} */ (error).code === 'EPERM';
  }
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z';
  } catch {
    return true;
  }
};

/**
 * Take the broker lock, or throw if a live broker holds it.
 * @param {string} repoRoot @returns {() => void} release
 */
export const acquireLock = (repoRoot) => {
  const file = lockPath(repoRoot);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
      return () => {
        try {
          if (fs.readFileSync(file, 'utf8') === String(process.pid)) fs.rmSync(file);
        } catch {
          /* already gone */
        }
      };
    } catch (error) {
      if (/** @type {any} */ (error).code !== 'EEXIST') throw error;
      const pid = Number(fs.readFileSync(file, 'utf8'));
      if (pid && alive(pid)) {
        throw new Error(`a superswarm broker is already running for this repository (pid ${pid})`, {
          cause: error,
        });
      }
      fs.rmSync(file, { force: true });
    }
  }
  throw new Error('could not take the broker lock');
};

/**
 * Call the broker's API.
 * @param {BrokerInfo} info @param {string} method @param {string} route @param {unknown} [body]
 */
export const callBroker = async (info, method, route, body) => {
  const response = await fetch(`http://127.0.0.1:${info.port}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${info.token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `broker answered ${response.status}`);
  return data;
};

/** @param {BrokerInfo | null} info */
const healthy = async (info) => {
  if (!info || !alive(info.pid)) return false;
  try {
    await callBroker(info, 'GET', '/api/health');
    return true;
  } catch {
    return false;
  }
};

/** The running broker's info, or null. @param {string} repoRoot */
export const runningBroker = async (repoRoot) => {
  const info = readBrokerInfo(repoRoot);
  return (await healthy(info)) ? info : null;
};

/**
 * Return the running broker, starting one (detached) if needed.
 * @param {string} repoRoot @param {{ cliPath: string, timeoutMs?: number, env?: NodeJS.ProcessEnv }} o
 * @returns {Promise<BrokerInfo>}
 */
export const ensureBroker = async (repoRoot, { cliPath, timeoutMs = 20000, env = process.env }) => {
  const existing = await runningBroker(repoRoot);
  if (existing) return existing;
  fs.mkdirSync(swarmDirFor(repoRoot), { recursive: true });
  const log = fs.openSync(brokerLogPath(repoRoot), 'a');
  const child = spawn(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', cliPath, 'broker', '--repo', repoRoot],
    { cwd: repoRoot, detached: true, stdio: ['ignore', log, log], env },
  );
  fs.closeSync(log);
  let exited = false;
  child.once('exit', () => {
    exited = true;
  });
  child.unref();
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const info = readBrokerInfo(repoRoot);
    if (info && info.pid === child.pid && (await healthy(info))) return info;
    if (exited) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const tail = fs
    .readFileSync(brokerLogPath(repoRoot), 'utf8')
    .trim()
    .split('\n')
    .slice(-15)
    .join('\n');
  throw new Error(`the superswarm broker did not start. From ${brokerLogPath(repoRoot)}:\n${tail}`);
};
```

Create `swarm/doctor.js`:

```js
// @ts-check
/** `superswarm doctor`: check what a swarm run needs, one line per check. */
import { execFileSync } from 'node:child_process';
import { createOpenCodeRunner } from './node/runner-opencode.js';
import { runningBroker } from './broker/process.js';

const ROSTER = ['implementer', 'implementer-deep', 'task-reviewer', 're-reviewer', 'code-reviewer'];

/** @param {string} v @returns {number[]} */
const parts = (v) => v.replace(/^v/, '').split('.').map(Number);
/** @param {number[]} a @param {number[]} b */
const atLeast = (a, b) => {
  for (let i = 0; i < b.length; i += 1) {
    if ((a[i] ?? 0) !== b[i]) return (a[i] ?? 0) > b[i];
  }
  return true;
};

/**
 * @param {{ repoRoot: string | null, settings: any }} o
 * @returns {Promise<{ name: string, ok: boolean, detail: string }[]>}
 */
export const runDoctor = async ({ repoRoot, settings }) => {
  const checks = [];
  /** @param {string} name @param {boolean} ok @param {string} detail */
  const add = (name, ok, detail) => checks.push({ name, ok, detail });

  add(
    'node',
    atLeast(parts(process.version), [22, 13]),
    `${process.version} (needs 22.13 or later)`,
  );
  try {
    const v = execFileSync('git', ['--version'], { encoding: 'utf8' }).trim();
    add('git', atLeast(parts(v.split(' ')[2] ?? '0'), [2, 38]), `${v} (needs 2.38 or later)`);
  } catch {
    add('git', false, 'git is not on PATH');
  }
  add('repository', Boolean(repoRoot), repoRoot ?? 'not inside a git repository');
  const swarm = settings.swarm;
  add(
    'swarm.enabled',
    swarm.enabled,
    swarm.enabled ? 'on' : 'off (superagent.json, or the solo preset)',
  );
  add(
    'swarm.verify',
    true,
    swarm.verify ? `"${swarm.verify}"` : 'not set: only per-task **Verify:** lines run',
  );

  if (swarm.runner !== 'opencode') {
    add('runner', true, `test runner module ${swarm.runner}`);
  } else if (!swarm.opencode.url) {
    add(
      'opencode',
      false,
      'swarm.opencode.url is not set: run `opencode serve` and set it (docs/swarm.md)',
    );
  } else {
    try {
      const runner = createOpenCodeRunner({
        url: swarm.opencode.url,
        headers: swarm.opencode.headers,
      });
      const agents = await runner.listAgents(repoRoot ?? process.cwd());
      const prefix = settings.agents?.prefix ?? '';
      const missing = ROSTER.map((a) => `${prefix}${a}`).filter((a) => !agents.includes(a));
      add(
        'opencode',
        missing.length === 0,
        missing.length
          ? `reachable, but missing agents: ${missing.join(', ')}`
          : `${swarm.opencode.url}: roster present`,
      );
    } catch (error) {
      add('opencode', false, `${swarm.opencode.url}: ${/** @type {Error} */ (error).message}`);
    }
  }
  if (repoRoot) {
    const info = await runningBroker(repoRoot);
    add(
      'broker',
      true,
      info ? `running (pid ${info.pid}, port ${info.port})` : 'not running; starts on demand',
    );
  }
  return checks;
};
```

Create `swarm/cli-main.js`:

```js
// @ts-check
/**
 * The superswarm commands. `swarm/cli.js` is the executable; it loads this
 * module after hiding node:sqlite's experimental-feature warning.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { loadConfig } from '../.opencode/lib/config-schema.js';
import { resolveConfigDir } from '../.opencode/lib/paths.js';
import { createBroker } from './broker/broker.js';
import { startHttp } from './broker/http.js';
import {
  acquireLock,
  ensureBroker,
  runningBroker,
  callBroker,
  writeBrokerInfo,
  brokerInfoPath,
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
  superswarm doctor             check what a run needs
  superswarm broker [--repo D]  run the broker in the foreground (internal)`;

/** @param {string[]} argv */
const parseArgs = (argv) => {
  /** @type {string[]} */
  const positional = [];
  /** @type {Record<string, string | boolean>} */
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (['repo', 'timeout'].includes(key) && next !== undefined) {
        flags[key] = next;
        i += 1;
      } else flags[key] = true;
    } else positional.push(a);
  }
  return { positional, flags };
};

/** @param {string} dir */
const repoRootFrom = (dir) => {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
};

/** @param {string} repoRoot */
const settingsFor = (repoRoot) =>
  loadConfig({ configDir: resolveConfigDir(), projectDir: repoRoot });

/** @param {any} swarm @param {string} repoRoot */
const loadRunnerFactory = async (swarm, repoRoot) => {
  if (swarm.runner === 'opencode') return createOpenCodeRunner;
  const mod = await import(pathToFileURL(path.resolve(repoRoot, swarm.runner)).href);
  if (typeof mod.createRunner !== 'function')
    throw new Error(`${swarm.runner} does not export createRunner`);
  return mod.createRunner;
};

/** The broker, in this process, until it is told to stop or goes idle. @param {string} repoRoot */
const runBrokerForeground = async (repoRoot) => {
  const release = acquireLock(repoRoot);
  const log = (/** @type {string} */ msg) => console.log(`${new Date().toISOString()} ${msg}`);
  const settings = settingsFor(repoRoot);
  const runnerFactory = await loadRunnerFactory(settings.swarm, repoRoot);
  /** @type {() => Promise<void>} */
  let shutdown = async () => {};
  const broker = await createBroker({
    repoRoot,
    settings,
    runnerFactory,
    log,
    onIdle: () => void shutdown(),
  });
  const token = crypto.randomBytes(24).toString('hex');
  const version = packageVersion();
  const { server, port } = await startHttp({
    broker,
    token,
    onShutdown: () => void shutdown(),
    version,
  });
  writeBrokerInfo(repoRoot, { pid: process.pid, port, token, version, startedAt: Date.now() });
  log(`broker ${version} listening on 127.0.0.1:${port} for ${repoRoot}`);
  let stopping = false;
  shutdown = async () => {
    if (stopping) return;
    stopping = true;
    log('broker stopping');
    server.close();
    await broker.stop();
    fs.rmSync(brokerInfoPath(repoRoot), { force: true });
    release();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
};

/** @param {string[]} argv */
export const main = async (argv) => {
  const { positional, flags } = parseArgs(argv);
  const [command, ...rest] = positional;
  const repoRoot = repoRootFrom(typeof flags.repo === 'string' ? flags.repo : process.cwd());

  if (!command || flags.help || command === 'help') {
    console.log(`usage:\n${USAGE}`);
    return command ? 0 : 2;
  }
  if (command === 'doctor') {
    const settings = repoRoot ? settingsFor(repoRoot) : settingsFor(process.cwd());
    const checks = await runDoctor({ repoRoot, settings });
    for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}: ${c.detail}`);
    return checks.every((c) => c.ok) ? 0 : 1;
  }
  if (!repoRoot) throw new Error('not inside a git repository');
  const settings = settingsFor(repoRoot);
  if (!settings.swarm.enabled && command !== 'stop') {
    throw new Error(
      'the swarm is disabled (swarm.enabled is false in superagent.json, or the solo preset is on)',
    );
  }

  const broker = () => ensureBroker(repoRoot, { cliPath: CLI_PATH });
  const run = rest[0] ?? 'latest';

  switch (command) {
    case 'broker':
      await runBrokerForeground(repoRoot);
      return null;
    case 'start': {
      if (!rest[0]) throw new Error('usage: superswarm start <plan.md>');
      const planPath = path.relative(repoRoot, path.resolve(process.cwd(), rest[0]));
      const r = await callBroker(await broker(), 'POST', '/api/runs', { planPath });
      for (const w of r.warnings) console.log(`warning: ${w}`);
      console.log(
        `started run ${r.runId}: ${r.tasks} tasks. The result lands on branch ${r.branch}.`,
      );
      console.log('Follow it with: superswarm status');
      return 0;
    }
    case 'status': {
      const info = await runningBroker(repoRoot);
      if (!info && !fs.existsSync(path.join(repoRoot, '.swarm', 'swarm.db'))) {
        console.log(
          flags.json
            ? JSON.stringify({ runs: [], nodes: [], activeJobs: 0 })
            : 'No swarm runs yet.',
        );
        return 0;
      }
      const status = await callBroker(info ?? (await broker()), 'GET', '/api/status');
      console.log(
        flags.json
          ? JSON.stringify(status, null, 2)
          : renderStatus(status, { all: Boolean(flags.all) }),
      );
      return 0;
    }
    case 'wait': {
      const timeoutMs = Number(flags.timeout ?? 0) * 1000;
      const end = timeoutMs ? Date.now() + timeoutMs : Infinity;
      for (;;) {
        const status = await callBroker(await broker(), 'GET', '/api/status');
        const r =
          run === 'latest'
            ? status.runs[0]
            : status.runs.find((/** @type {any} */ x) => x.id === run);
        if (!r) throw new Error(`no run ${run}`);
        if (['DONE', 'FAILED', 'CANCELLED', 'PAUSED'].includes(r.status)) {
          console.log(renderStatus({ ...status, runs: [r] }));
          return r.status === 'DONE' ? 0 : 1;
        }
        if (Date.now() > end) {
          console.log(`still ${r.status} after ${flags.timeout}s`);
          return 1;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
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
        command === 'sync'
          ? `branch ${r.branch} updated in your repository`
          : r.ok
            ? `${command}d`
            : `nothing to ${command}`,
      );
      return 0;
    }
    case 'retry': {
      if (!rest[0]) throw new Error('usage: superswarm retry <task-or-epic-id>');
      const r = await callBroker(
        await broker(),
        'POST',
        `/api/retry/${encodeURIComponent(rest[0])}`,
      );
      console.log(
        r.kind === 'task'
          ? `task ${r.n} queued again from scratch`
          : 'epic queued for its final review again',
      );
      return 0;
    }
    case 'stop': {
      const info = await runningBroker(repoRoot);
      if (!info) {
        console.log('no broker is running for this repository');
        return 0;
      }
      await callBroker(info, 'POST', '/api/shutdown');
      console.log(`broker ${info.pid} is stopping; unfinished runs resume when it next starts`);
      return 0;
    }
    default:
      console.error(`unknown command: ${command}\nusage:\n${USAGE}`);
      return 2;
  }
};
```

Create `swarm/cli.js`, then `chmod +x swarm/cli.js`:

```js
#!/usr/bin/env node
// @ts-check
/**
 * superswarm: run an approved superagent plan as a durable swarm run.
 * Commands are in cli-main.js; `superswarm help` lists them.
 */

// node:sqlite is stable in use but still flagged experimental; its warning
// would print on every command. Hide that one warning and nothing else.
const emitWarning = process.emitWarning;
process.emitWarning = /** @type {typeof process.emitWarning} */ (
  (warning, ...rest) => {
    if (String(warning).includes('SQLite is an experimental feature')) return;
    return emitWarning.call(process, warning, .../** @type {any[]} */ (rest));
  }
);

const { main } = await import('./cli-main.js');
main(process.argv.slice(2)).then(
  (code) => {
    if (code !== null) process.exitCode = code;
  },
  (error) => {
    console.error(`superswarm: ${error.message}`);
    process.exitCode = 1;
  },
);
```

In `package.json`, add after `"main"`:

```json
  "bin": {
    "superswarm": "swarm/cli.js"
  },
```

Don't add an `engines` field: the OpenCode plugin itself still runs
wherever superagent ran. Only the swarm needs Node 22.13, and `doctor`,
`run-tests.sh` and `/swarm` say so.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/cli.test.mjs && ./swarm/cli.js help`
Expected: PASS (5 tests). `help` prints the command list with no SQLite warning.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npx prettier --write swarm tests/swarm && npm run format:check
git add swarm/broker/process.js swarm/doctor.js swarm/cli-main.js swarm/cli.js tests/swarm/helpers/cli-env.mjs tests/swarm/cli.test.mjs package.json
git commit -m "feat(swarm): add the superswarm CLI, broker process management and doctor"
```

---

### Task 15: End-to-end and crash tests

**Files:**
- Test: `tests/swarm/e2e.test.mjs`

**Interfaces:**
- Consumes: `cliRepo` (Task 14), the fake runner module (Task 13), `openStore` (Task 2).
- Produces: the phase 1 exit criteria as tests:
  1. A 10-task plan runs to `DONE` with at most 4 concurrent agent turns (and at least 2).
  2. Every task merges exactly once.
  3. Tasks 5 and 6 share `src/shared.js`. The second is leased only after the first has merged.
  4. Task 3's first attempt writes `stray.txt`, outside its `Files:`. The gate catches it, the same session removes it, and it never reaches the run branch.
  5. `kill -9` on the broker after two tasks merge, then the next CLI command restarts it. The run finishes, no merged task gets a new implement job, and the broker log shows the requeue.

This task adds no production code. If a test fails, the bug is in an
earlier task's module. Find it with `superagent:systematic-debugging`,
fix it there with a regression test in that module's test file, and say
so in your report.

- [ ] **Step 1: Write the test**

Create `tests/swarm/e2e.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openStore } from '../../swarm/store.js';
import { gitOut } from '../../swarm/git.js';
import { cliRepo } from './helpers/cli-env.mjs';
import { tmpDir } from './helpers/git-fixture.mjs';

/** A plan of `count` tasks; `deps` maps a task to the tasks it waits for. */
const planText = ({ count, deps = {}, files = {}, extra = {} }) => {
  const rows = Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    return `| ${n} — Task ${n} | implementer | ${(deps[n] ?? []).join(', ') || '—'} | — | — |`;
  });
  const tasks = Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    return `### Task ${n}: Task ${n}\n\n**Files:**\n- Create: \`${files[n] ?? `src/t${n}.js`}\`\n${extra[n] ? `\n${extra[n]}\n` : ''}`;
  });
  return `# E2E Plan\n\n## Task Order & Dependencies\n\n| Task | Agent | Depends on | Parallel with | Shared-file note |\n|---|---|---|---|---|\n${rows.join('\n')}\n\n---\n\n${tasks.join('\n')}`;
};

/** Per-task facts from the blackboard: merges, first lease and merge times. */
const facts = (repo) => {
  const store = openStore(path.join(repo, '.swarm', 'swarm.db'));
  try {
    const tasks = store.all('SELECT id, n, status, fix_round FROM tasks ORDER BY n');
    const merges = store.all(
      "SELECT entity_id, at FROM events WHERE type = 'MERGED' AND entity = 'TASK'",
    );
    const leases = store.all(
      `SELECT j.task_id, MIN(e.at) AS at FROM events e JOIN jobs j ON j.id = e.entity_id
       WHERE e.type = 'LEASED' AND j.kind = 'IMPLEMENT' GROUP BY j.task_id`,
    );
    const implementJobs = store.all(
      "SELECT task_id, created_at FROM jobs WHERE kind = 'IMPLEMENT'",
    );
    return { tasks, merges, leases, implementJobs, run: store.get('SELECT * FROM runs') };
  } finally {
    store.close();
  }
};

const turnsFrom = (logFile) =>
  fs
    .readFileSync(logFile, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));

const peakConcurrency = (turns) => {
  let live = 0;
  let peak = 0;
  for (const t of [...turns].sort((a, b) => a.t - b.t || (a.event === 'end' ? -1 : 1))) {
    live += t.event === 'start' ? 1 : -1;
    peak = Math.max(peak, live);
  }
  return peak;
};

test('a ten-task plan runs to completion on four workers', async (t) => {
  const logFile = path.join(tmpDir('swarm-e2e-log'), 'turns.jsonl');
  const plan = planText({
    count: 10,
    deps: { 7: [1, 2], 8: [3], 9: [7], 10: [8, 9] },
    files: { 5: 'src/shared.js', 6: 'src/shared.js' },
    extra: { 3: 'FAKE: stray-once' },
  });
  const { repo, cli } = await cliRepo({
    plan,
    swarm: { verify: 'node -e "process.exit(0)"' },
    env: { FAKE_RUNNER_DELAY_MS: '150', FAKE_RUNNER_LOG: logFile },
  });
  t.after(() => cli(['stop']));
  assert.equal((await cli(['start', 'docs/plan.md'])).code, 0);
  const wait = await cli(['wait', '--timeout', '120']);
  assert.equal(wait.code, 0, wait.stdout + wait.stderr);

  const f = facts(repo);
  assert.equal(f.run.status, 'DONE');
  assert.ok(f.tasks.every((x) => x.status === 'MERGED'));
  for (const task of f.tasks) {
    assert.equal(
      f.merges.filter((m) => m.entity_id === task.id).length,
      1,
      `task ${task.n} merged once`,
    );
  }
  const peak = peakConcurrency(turnsFrom(logFile));
  assert.ok(peak >= 2 && peak <= 4, `peak concurrency ${peak}`);

  // Tasks 5 and 6 share a file: one starts only after the other merged.
  const span = (n) => {
    const id = f.tasks.find((x) => x.n === n).id;
    return [f.leases.find((l) => l.task_id === id).at, f.merges.find((m) => m.entity_id === id).at];
  };
  const [a, b] = [span(5), span(6)].sort((x, y) => x[0] - y[0]);
  assert.ok(b[0] >= a[1], 'the second shared-file task leased after the first merged');

  const branch = `swarm/${f.run.id}`;
  const tree = await gitOut(repo, ['ls-tree', '-r', '--name-only', branch]);
  assert.ok(!tree.split('\n').includes('stray.txt'), 'the stray write was caught and removed');
  const shared = await gitOut(repo, ['show', `${branch}:src/shared.js`]);
  assert.deepEqual(shared.split('\n').sort(), ['// written for task 5', '// written for task 6']);
});

test('killing the broker mid-run redoes no merged task', async (t) => {
  const plan = planText({ count: 6, deps: { 6: [1, 2, 3, 4, 5] } });
  const { repo, cli } = await cliRepo({
    plan,
    swarm: { maxAgentJobs: 2 },
    env: { FAKE_RUNNER_DELAY_MS: '300' },
  });
  t.after(() => cli(['stop']));
  assert.equal((await cli(['start', 'docs/plan.md'])).code, 0);

  let before;
  for (let i = 0; i < 300; i += 1) {
    const status = JSON.parse((await cli(['status', '--json'])).stdout);
    const merged = status.runs[0].tasks.filter((x) => x.status === 'MERGED');
    if (merged.length >= 2) {
      before = merged.map((x) => x.id);
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(before, 'two tasks merged before the kill');
  const { pid } = JSON.parse(fs.readFileSync(path.join(repo, '.swarm', 'broker.json'), 'utf8'));
  process.kill(pid, 'SIGKILL');
  const killedAt = Date.now();

  const wait = await cli(['wait', '--timeout', '120']); // starts a fresh broker
  assert.equal(wait.code, 0, wait.stdout + wait.stderr);
  const f = facts(repo);
  assert.equal(f.run.status, 'DONE');
  for (const task of f.tasks) {
    assert.equal(
      f.merges.filter((m) => m.entity_id === task.id).length,
      1,
      `task ${task.n} merged once`,
    );
  }
  for (const id of before) {
    const redone = f.implementJobs.filter((j) => j.task_id === id && j.created_at > killedAt);
    assert.equal(redone.length, 0, `merged task ${id} got no new implement job`);
  }
  assert.match(
    fs.readFileSync(path.join(repo, '.swarm', 'broker.log'), 'utf8'),
    /requeued \d+ job\(s\)/,
  );
});
```

- [ ] **Step 2: Run it**

Run: `node --test tests/swarm/e2e.test.mjs`, three times.
Expected: PASS (2 tests) every time, each run in under a minute.

- [ ] **Step 3: Run the whole swarm suite and commit**

Run: `bash tests/swarm/run-tests.sh`
Expected: PASS.

```bash
npm run lint && npx prettier --write tests/swarm && npm run format:check
git add tests/swarm/e2e.test.mjs
git commit -m "test(swarm): add end-to-end and broker crash tests"
```

---

### Task 16: OpenCode integration

**Files:**
- Create: `.opencode/lib/swarm-command.js`
- Create: `skills/swarm-execution/SKILL.md`
- Create: `skills/swarm-execution/scripts/swarm` (executable)
- Modify: `.opencode/lib/commands.js`
- Modify: `tests/opencode/test-superagent.mjs` (command count 4 → 5; solo preset has no `/swarm`)
- Modify: `skills/writing-plans/SKILL.md` (`**Verify:**` line, swarm execution option)
- Modify: `README.md` (skills library list only)
- Test: `tests/swarm/opencode-command.test.mjs`

**Interfaces:**
- Consumes: `swarm/cli.js` (Task 14); `packageRoot` from `.opencode/lib/paths.js`; `COMMANDS`, `commandsToRegister` from `core/commands.js`.
- Produces:
  - From `.opencode/lib/swarm-command.js`: `SWARM_CLI`, `runSwarmCli(args, { cwd, node?, timeoutMs? })` → `{ code, output }` (`code` 127 when `node` is not on PATH), and `swarmReport(args, { projectDir, run? })` → the text `/swarm` expands to.
  - `.opencode/lib/commands.js` now defines its own `COMMANDS` (the core ones plus `swarm`) and `commandsToRegister`, which adds `swarm` while `settings.swarm.enabled` is not false and reports a user command named `swarm` as a conflict. `expandCommand('swarm', args, { projectDir })` returns a promise of the text. `core/commands.js` is unchanged, so the Claude Code plugin never offers `/swarm`.
  - The `superagent:swarm-execution` skill and its `scripts/swarm` wrapper.

`/swarm` runs the CLI with `node` from PATH, never `process.execPath`:
OpenCode may load the plugin under another runtime. Only the commands that
return promptly are allowed (`wait` is not).

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/opencode-command.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveSettings } from '../../core/config.js';
import { commandsToRegister as coreCommandsToRegister } from '../../core/commands.js';
import { commandsToRegister, expandCommand } from '../../.opencode/lib/commands.js';
import { swarmReport, runSwarmCli } from '../../.opencode/lib/swarm-command.js';
import { cliRepo } from './helpers/cli-env.mjs';

test('/swarm registers in OpenCode only, and only while the swarm is enabled', () => {
  const names = (s, existing) => commandsToRegister(s, existing).commands.map((c) => c.name);
  assert.ok(names(resolveSettings({})).includes('swarm'));
  assert.ok(
    !names(resolveSettings({ projectFile: { swarm: { enabled: false } } })).includes('swarm'),
  );
  assert.ok(
    !coreCommandsToRegister(resolveSettings({})).commands.some((c) => c.name === 'swarm'),
    'not in Claude Code',
  );
  const { conflicts } = commandsToRegister(resolveSettings({}), new Set(['swarm']));
  assert.deepEqual(conflicts, [{ kind: 'command', name: 'swarm' }]);
});

test('/swarm runs the CLI and wraps its output', async () => {
  const calls = [];
  const run = async (args, opts) => {
    calls.push({ args, opts });
    return { code: 0, output: 'No swarm runs yet.' };
  };
  const text = await swarmReport('', { projectDir: '/p', run });
  assert.deepEqual(calls, [{ args: ['status'], opts: { cwd: '/p' } }]);
  assert.match(text, /No swarm runs yet\./);
  assert.match(text, /stop\. Do not take any other action/);
  await swarmReport('start docs/plan.md', { projectDir: '/p', run });
  assert.deepEqual(calls[1].args, ['start', 'docs/plan.md']);
  const refused = await swarmReport('rm -rf', { projectDir: '/p', run });
  assert.match(refused, /not a swarm command/);
  assert.equal(calls.length, 2);
});

test('expandCommand routes /swarm and a real CLI call works', async () => {
  const { repo } = await cliRepo({
    plan: '# P\n\n### Task 1: One\n\n**Files:**\n- Create: `a.txt`\n',
  });
  const text = await expandCommand('swarm', 'status', {
    settings: resolveSettings({}),
    projectDir: repo,
  });
  assert.match(text, /No swarm runs yet/);
  const missing = await runSwarmCli(['status'], { cwd: repo, node: 'no-such-node-binary' });
  assert.equal(missing.code, 127);
});
```

In `tests/opencode/test-superagent.mjs`, in the test "commands register without clobbering existing ones", change

```js
  assert.equal(Object.keys(COMMANDS).length, 4);
```

to

```js
  assert.equal(Object.keys(COMMANDS).length, 5);
```

and at the end of the test "feature commands are not offered when their feature is off", add

```js
  assert.ok(!names.includes('swarm'), 'the solo preset turns the swarm off');
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test tests/swarm/opencode-command.test.mjs; bash tests/opencode/run-tests.sh`
Expected: FAIL. `swarm-command.js` is missing, and the command count is still 4.

- [ ] **Step 3: Implement**

Create `.opencode/lib/swarm-command.js`:

````js
/**
 * `/swarm`: run the superswarm CLI for this project and hand its output to
 * the session. The CLI needs Node 22.13 or later on PATH; OpenCode itself
 * may run the plugin under another runtime, so this never uses
 * process.execPath.
 *
 *   /swarm                 status of the latest run
 *   /swarm start <plan>    start a run
 *   /swarm pause|resume|cancel|sync|retry|stop|doctor ...
 */
import { execFile } from 'child_process';
import path from 'path';
import { packageRoot } from './paths.js';

export const SWARM_CLI = path.join(packageRoot, 'swarm', 'cli.js');
const ALLOWED = new Set([
  'status',
  'start',
  'pause',
  'resume',
  'cancel',
  'sync',
  'retry',
  'stop',
  'doctor',
]);

/** @returns {Promise<{ code: number, output: string }>} */
export const runSwarmCli = (args, { cwd, node = 'node', timeoutMs = 60000 } = {}) =>
  new Promise((resolve) => {
    execFile(
      node,
      ['--disable-warning=ExperimentalWarning', SWARM_CLI, ...args],
      { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const output = `${stdout}${stderr}`.trim();
        if (error && error.code === 'ENOENT') {
          resolve({
            code: 127,
            output: 'superswarm needs Node 22.13 or later on PATH (`node` was not found).',
          });
        } else
          resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, output });
      },
    );
  });

/** The text `/swarm <args>` expands to. */
export const swarmReport = async (args, { projectDir, run = runSwarmCli }) => {
  const words = String(args ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const [command = 'status', ...rest] = words;
  if (!ALLOWED.has(command)) {
    return [
      `\`/swarm ${command}\` is not a swarm command. Use one of: ${[...ALLOWED].join(', ')}.`,
      '',
      'Tell your human partner this and stop. Do not take any other action.',
    ].join('\n');
  }
  const { code, output } = await run([command, ...rest], { cwd: projectDir });
  return [
    `\`superswarm ${[command, ...rest].join(' ')}\`${code === 0 ? '' : ` failed (exit ${code})`}:`,
    '',
    '```',
    output || '(no output)',
    '```',
    '',
    'Report this to your human partner and stop. Do not take any other action.',
  ].join('\n');
};
````

In `.opencode/lib/commands.js`, replace the line

```js
export { COMMANDS, commandsToRegister } from '../../core/commands.js';
```

with

```js
import { swarmReport } from './swarm-command.js';
import {
  COMMANDS as CORE_COMMANDS,
  commandsToRegister as coreCommandsToRegister,
} from '../../core/commands.js';

/**
 * The shared commands, plus `/swarm`, which is OpenCode-only for now: the
 * swarm's workers are OpenCode sessions, and Claude Code support is a later
 * phase (docs/swarm.md). Kept out of `core/commands.js` so the Claude Code
 * plugin does not offer it.
 */
export const COMMANDS = {
  ...CORE_COMMANDS,
  swarm: {
    description: 'Show the superswarm run, or start, pause, resume or cancel one',
  },
};

export const commandsToRegister = (settings, existing = new Set()) => {
  const result = coreCommandsToRegister(settings, existing);
  if (settings?.swarm?.enabled === false) return result;
  if (existing.has('swarm')) {
    return { ...result, conflicts: [...result.conflicts, { kind: 'command', name: 'swarm' }] };
  }
  return { ...result, commands: [...result.commands, { name: 'swarm', ...COMMANDS.swarm }] };
};
```

In `expandCommand`, add after the `update` branch:

```js
  if (command === 'swarm') {
    return swarmReport(args ?? '', { projectDir });
  }
```

and in its doc comment, change "`/update install` returns a promise of the text, since it runs the installer" to "`/update install` and `/swarm` return a promise of the text, since they run a process".

Create `skills/swarm-execution/scripts/swarm`, then `chmod +x` it:

```bash
#!/usr/bin/env bash
# Run the superswarm CLI that ships with this skill. Needs Node 22.13 or later.
# Usage: swarm <command> [args]   (swarm help lists the commands)
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node --disable-warning=ExperimentalWarning "$here/../../../swarm/cli.js" "$@"
```

Create `skills/swarm-execution/SKILL.md`:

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
````

In `skills/writing-plans/SKILL.md`:

1. In the Task Structure template, add a line between the `**Interfaces:**` block and `- [ ] **Step 1: Write the failing test**`:

   ```markdown
   **Verify:** `pytest tests/path/test.py -q`
   ```

2. Directly before `## Execution Handoff`, add:

   ```markdown
   The `**Verify:**` line is optional: one command that must pass once the
   task is done. A swarm run (`superagent:swarm-execution`) runs it on the
   task's commits and again on the merged tree; other executors may ignore it.
   Give it when the task has a fast, specific check.
   ```

3. In the handoff, change "Two execution options:" to "Execution options:", add after option 2:

   ```markdown
   **3. Swarm (OpenCode)** - superswarm runs the plan in the background on parallel workers, reviews and merges each task, and survives restarts; the result is a `swarm/<run>` branch
   ```

   and after the "If Inline Execution chosen" block:

   ```markdown
   **If Swarm chosen:**
   - **REQUIRED SUB-SKILL:** Use superagent:swarm-execution
   - Offer it only in OpenCode
   ```

In `README.md`'s skills library, add after the `executing-plans` line:

```markdown
- **swarm-execution**: Hand an approved plan to superswarm: durable, parallel, in the background (OpenCode)
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/opencode-command.test.mjs && bash tests/opencode/run-tests.sh && bash tests/claude-code/run-tests.sh && skills/swarm-execution/scripts/swarm help`
Expected: all PASS, and `help` prints the command list.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npx prettier --write .opencode tests/swarm && npm run format:check && bash scripts/lint-shell.sh --all
git add .opencode/lib/swarm-command.js .opencode/lib/commands.js skills/swarm-execution tests/swarm/opencode-command.test.mjs tests/opencode/test-superagent.mjs skills/writing-plans/SKILL.md README.md
git commit -m "feat(swarm): add /swarm and the swarm-execution skill for OpenCode"
```

---

### Task 17: Docs and spec corrections

**Files:**
- Create: `docs/swarm.md`
- Modify: `README.md` (the status block only)
- Modify: `docs/specs/2026-12-09-superswarm-design.md` (§6, §8.2, §8.4, §8.5, §12, §15)
- Modify: `docs/testing.md`

**Interfaces:**
- Consumes: the behaviour built in Tasks 1–16. Every claim in `docs/swarm.md` must match the code: setting names and defaults (Task 1), commands (Task 14), file locations (Tasks 2, 8, 13, 14), the fix policy (Task 7).
- Produces: user documentation, and a spec that matches what phase 1 built.

Writing this plan surfaced five places where the accepted spec is wrong or
out of date. The spec is corrected so later phases don't build on the wrong
version:

- §6 named a `GATED` task state. Gates run inside the write job, with the
  session still open for in-session retries, so there is no such state.
- §6 released write locks when a job ended. Locks must be held until the
  task merges, or two same-file tasks fork from the same tip and conflict
  in the queue.
- §6 gave every leased job a restart grace period. The local node's jobs
  died with the broker and are requeued at once.
- §8.2 named epic branches `swarm/<run>/epic/<slug>`. git can't hold that
  next to the branch `swarm/<run>`.
- §12 described plugin tools. Phase 1 uses the CLI, the skill and `/swarm`.

- [ ] **Step 1: Write `docs/swarm.md`**

Create `docs/swarm.md`:

````markdown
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
````

- [ ] **Step 2: Correct the spec**

Apply these replacements to `docs/specs/2026-12-09-superswarm-design.md`.
Each "old" text occurs exactly once.

1. Replace:

   ```markdown
   task:  BLOCKED → READY → IMPLEMENTING → GATED ─┬→ IN_REVIEW ─┬→ QUEUED → MERGED
                                   ▲              │ (gate fail)  │ (findings)
                                   └── FIXING ◄───┴──────────────┘
                        fix_round > 5 or infra_retries > 3  →  ESCALATED → (ADJUDICATE)
   ```

   with:

   ```markdown
   task:  BLOCKED → READY → IMPLEMENTING ──→ IN_REVIEW ──→ QUEUED ──→ MERGED
                                   ▲          │ (findings)    │ (merged tree fails)
                                   └─ FIXING ◄┴───────────────┘
          blocked, fix_round > 5 or infra_retries > 3  →  ESCALATED → (ADJUDICATE)
   ```

2. Replace:

   ```markdown
   2. Drop any job whose write globs overlap those of a `LEASED` job.
   ```

   with:

   ```markdown
   2. Drop any write job whose globs overlap those of a task that is not yet
      merged (`IMPLEMENTING`, `IN_REVIEW`, `FIXING`, `QUEUED`), or of a
      running final fix. A task's locks are held from lease until it merges:
      a task forked before its neighbour merged would otherwise conflict in
      the queue.
   ```

3. Replace:

   ```markdown
   example, `IMPLEMENT` 45 min, `REVIEW` 15 min) turn a hung agent into a fix
   round, not an infrastructure retry.
   ```

   with:

   ```markdown
   example, `IMPLEMENT` 45 min, `REVIEW` 15 min) turn a hung agent into a fix
   round, not an infrastructure retry. (A review past its cap has nothing to
   fix; it is retried.) The scope guard and checks run inside the write job,
   with the agent's session still open, so there is no separate gated state.
   ```

4. Replace:

   ```markdown
   **Broker restart:** every `LEASED` job gets `lease_expires_at = now + grace (120 s)`.
   Nodes that reconnect renew their leases, and everything else is reaped
   normally. Nothing is reaped just because the broker was down.
   ```

   with:

   ```markdown
   **Broker restart:** jobs leased by the built-in local node died with the
   broker, so they return to `READY` at once (`infra_retries += 1`). Every
   other `LEASED` job gets `lease_expires_at = now + grace (120 s)`. Remote
   nodes that reconnect renew their leases, and everything else is reaped
   normally. Nothing remote is reaped just because the broker was down.
   ```

5. Replace:

   ```markdown
   | `swarm/<run>/epic/<slug>` | scheduler (merge queue) | Forks from `swarm/<run>` once the epic's dependencies are integrated. |
   ```

   with:

   ```markdown
   | `swarm-epic/<run>/<slug>` | scheduler (merge queue) | Forks from `swarm/<run>` once the epic's dependencies are integrated. Not under `swarm/<run>/`: git can't hold a branch and a branch below it. |
   ```

6. Replace:

   ```markdown
   3. On success, `git update-ref swarm/<run>/epic/<slug> <merge> <old_tip>`
   ```

   with:

   ```markdown
   3. On success, `git update-ref refs/heads/swarm-epic/<run>/<slug> <merge> <old_tip>`
   ```

7. Replace:

   ```markdown
     `git fetch origin <fork_sha>` (allowed: `uploadpack.allowReachableSHA1InWant`
     on the exchange repo).
   - One worktree per job, created detached at `fork_sha`. The agent commits.
   ```

   with:

   ```markdown
     `git fetch origin <sha>` (allowed: `uploadpack.allowAnySHA1InWant` on the
     exchange repo).
   - One worktree per task for write jobs, at the same path every round, so a
     resumed OpenCode session finds its directory again; one per job for
     reviews. Each is created detached at the job's start commit and removed
     when the job ends. The agent commits.
   ```

8. Replace:

   ```markdown
     Node ≥ 22.13 (`node:sqlite`) or Bun (`bun:sqlite`), chosen at startup.
   ```

   with:

   ```markdown
     Node ≥ 22.13 (`node:sqlite`). Bun (`bun:sqlite`) is deferred until a
     user needs it.
   ```

9. Replace:

   ```markdown
   - **Coordinator interface: OpenCode only (decision 2).** The OpenCode plugin
     registers tools such as `swarm_start(plan)`, `swarm_status`,
     `swarm_approve`, `swarm_pause`, `swarm_invite` and
     `swarm_decide(job, decision)`, plus the `/swarm …` slash commands and
     panel rows. All of them are thin calls to the broker's HTTP API.
   ```

   with:

   ```markdown
   - **Coordinator interface: OpenCode only (decision 2).** Phase 1 ships the
     `superswarm` CLI, the `swarm-execution` skill (which runs the CLI through
     its `scripts/swarm` wrapper) and a `/swarm …` slash command. The plugin
     registers agents, skills and commands but no tools, so the agent drives
     the swarm through the skill's script; plugin tools can follow if
     OpenCode's tool API suits. Panel rows come in phase 2. All of these are
     thin calls to the broker's HTTP API.
   ```

10. Replace:

   ```markdown
   Phase 1 — Durable local substrate (one epic).** Broker process, store
   adapters, scheduler (leases, fencing, locks, critical-path priority),
   exchange repo, built-in local node, `runner-opencode`, gates, review jobs,
   merge queue, MCP tools, `/swarm status`.
   ```

   with:

   ```markdown
   Phase 1 — Durable local substrate (one epic).** Broker process, SQLite
   store, scheduler (leases, fencing, locks, critical-path priority),
   exchange repo, built-in local node, `runner-opencode`, gates, review jobs,
   merge queue, the `superswarm` CLI, the `swarm-execution` skill and
   `/swarm`. Plan: `docs/superagent/plans/2026-12-09-swarm-phase-1.md`.
   ```

- [ ] **Step 3: README status and testing doc**

In `README.md`, replace the status paragraph

```markdown
> **Status: phase 0, pre-alpha.** Today Superswarm is Superagent under a new
> name, plus a design. The swarm backend is not built yet. Its design is in
> [docs/specs/2026-12-09-superswarm-design.md](docs/specs/2026-12-09-superswarm-design.md).
```

with

```markdown
> **Status: phase 1, alpha.** Superswarm runs an approved plan as a durable
> swarm run on one machine: parallel OpenCode workers, a review of every
> task, a serialized merge queue, and restarts that redo no merged work. See
> [docs/swarm.md](docs/swarm.md). Remote nodes and epics are later phases of
> the [design](docs/specs/2026-12-09-superswarm-design.md).
```

Leave the two bullets under it (OpenCode only; replaces Superagent) as they are.

In `docs/testing.md`, add this bullet before the `tests/brainstorm-server/` bullet:

```markdown
- `tests/swarm/` — the swarm layer (`bash tests/swarm/run-tests.sh`, Node 22.13 or later): unit tests per module, the broker and CLI driven by a fake runner module (`helpers/fake-runner-module.mjs`), and end-to-end runs, including `kill -9` on the broker mid-run. No OpenCode or model needed. Checking against a real OpenCode server is a manual step, recorded in `docs/swarm.md`.
```

- [ ] **Step 4: Check the docs against the code**

Run:

```bash
node -e "import('./core/config.js').then(({DEFAULTS}) => console.log(Object.keys(DEFAULTS.swarm).join(' ')))"
./swarm/cli.js help
```

Expected: every key printed appears in the settings table of `docs/swarm.md`
except `setupKeyFiles` (described under `setupCache`) and `runner` (a test
hook), and every command in `help` appears in the commands table. Fix the
doc, not the code, where they differ.

- [ ] **Step 5: Commit**

```bash
git add docs/swarm.md README.md docs/specs/2026-12-09-superswarm-design.md docs/testing.md
git commit -m "docs(swarm): document phase 1 and correct the design spec"
```

---

### Task 18: Verification against a real OpenCode

**Files:**
- Modify: `docs/swarm.md` (the "Verified against" section)
- Modify: `swarm/node/runner-opencode.js` (only if the real API differs)
- Modify: `tests/swarm/runner-opencode.test.mjs` (only if the real API differs)

**Interfaces:**
- Consumes: the whole phase 1 build. A machine with OpenCode 2 installed and a working model provider (any provider, including a local OpenAI-compatible one).
- Produces: evidence that the runner works against the real server, recorded in `docs/swarm.md`.

The runner was written from OpenCode's OpenAPI document, not against a
running server. Five things only a real server can confirm:

1. Creating a session with `location.directory` set to a worktree, and with the `HEADLESS_PERMISSIONS` rule, is accepted, and the agent runs there with no permission prompt.
2. `POST /api/experimental/session/{id}/wait` returns once the turn ends, and an `idle` message with an `outcome` is listed afterwards.
3. `GET /api/session/{id}` reports `cost` and `tokens` that grow with each turn.
4. `POST /api/session/{id}/agent` switches a resumed session to `implementer-deep`.
5. The superagent roster is registered under the names the swarm uses (`superswarm doctor` checks this).

**If OpenCode or a model provider isn't available, stop here and report
it.** Don't mark the task done, and don't fake or simulate the
verification.

- [ ] **Step 1: Start OpenCode and check**

```bash
opencode serve --port 4096 &
mkdir -p /tmp/swarm-verify && cd /tmp/swarm-verify && git init -q -b main
mkdir -p .opencode docs
printf '{ "swarm": { "opencode": { "url": "http://127.0.0.1:4096" } } }\n' > .opencode/superagent.json
<repo>/swarm/cli.js doctor
```

Expected: every line `ok`. If `opencode` fails with missing agents, the
server is not loading this checkout as its plugin. Fix that first (see
`.opencode/INSTALL.md`).

- [ ] **Step 2: Run a two-task plan**

Write `docs/plan.md`:

```markdown
# Verify Plan

## Task Order & Dependencies

| Task | Agent | Depends on | Parallel with | Shared-file note |
|---|---|---|---|---|
| 1 — Greeting | implementer | — | 2 | — |
| 2 — Farewell | implementer | — | 1 | — |

### Task 1: Greeting

**Files:**
- Create: `greet.sh`

**Verify:** `sh greet.sh | grep -qx hello`

Create `greet.sh`, a POSIX shell script that prints `hello`.

### Task 2: Farewell

**Files:**
- Create: `bye.sh`

**Verify:** `sh bye.sh | grep -qx bye`

Create `bye.sh`, a POSIX shell script that prints `bye`.
```

Then:

```bash
git add -A && git commit -qm "verify plan"
<repo>/swarm/cli.js start docs/plan.md
<repo>/swarm/cli.js wait --timeout 1800
```

Expected: exit 0, both tasks `MERGED`, and `git show swarm/<run>:greet.sh`
prints the script. `superswarm status --json` shows a cost above zero. If
your provider reports costs, `usage` rows name the model.

- [ ] **Step 3: Exercise resume and abort**

Start the plan again. While a job is running, stop the broker with
`superswarm stop` and start it with `superswarm status`. Expected: the
interrupted job is requeued and the run still finishes.

Then edit the plan so task 1's **Verify:** line is
`sh greet.sh | grep -qx goodbye`, which can never pass, and start a third
run. Expected: gate retries in the same session, then fix rounds. Rounds 1–3
resume the same OpenCode session (check its id in the OpenCode session list),
round 4 runs `implementer-deep`. After round 5 the task escalates and the run
pauses. Cancel the run.

- [ ] **Step 4: Fix any mismatch**

Wherever the real server behaves differently from the fake in
`tests/swarm/runner-opencode.test.mjs`: first change the fake to match what
the real server did (that test is the contract), watch the runner test fail,
then fix `runner-opencode.js`, then rerun Steps 2–3.

- [ ] **Step 5: Record and commit**

Replace the body of the "Verified against" section of `docs/swarm.md` with
the OpenCode version (`opencode --version`), the date, the provider and
model used, and one line for each of checks 1–5 above: what was observed,
and any runner change it caused.

```bash
bash tests/swarm/run-tests.sh
git add docs/swarm.md swarm/node/runner-opencode.js tests/swarm/runner-opencode.test.mjs
git commit -m "docs(swarm): record verification against OpenCode <version>"
```

---

## Self-Review

**Spec coverage (phase 1 exit criteria, spec §15):**

| Criterion | Where |
|---|---|
| A 10-task plan runs end-to-end with 4 concurrent workers | Task 15, test 1 (peak concurrency 2–4, all `MERGED`) |
| `kill -9` on the broker mid-run, then restart, redoes no merged task | Task 15, test 2; recovery in Tasks 6 (`recoverAfterRestart`), 12 (merged-before-crash), 13 (stale git locks), 14 (stale broker lock, zombie pid) |
| A deliberate out-of-scope write is rejected | Task 15, test 1 (`stray.txt`); gate in Tasks 5 and 10; re-checked by the integrator in Task 12 |
| Two tasks with overlapping write globs never lease at the same time | Task 15, test 1 (tasks 5 and 6); locks held until `MERGED` in Task 6 |
| A flat superagent plan runs as one epic | Task 6 (`createRun`), Task 3 (parser) |
| Review after every task, superagent's fix policy, one final review | Task 7; prompts and verdicts in Task 10 |
| OpenCode-only coordinator interface | Tasks 14 (CLI) and 16 (`/swarm`, skill); Claude Code untouched (Task 16 keeps `core/commands.js` unchanged) |

Out of phase 1 by design (spec §15): remote nodes, TLS and join tokens
(phase 3), epics, contracts, budgets and the panel (phase 2), Bun.

**Placeholder scan:** no "TBD", "TODO", "similar to Task N" or "add error
handling" steps. Task 18 is a manual verification, and says to stop rather
than fake the result when OpenCode is unavailable.

**Type consistency:** checked across tasks:

- Job inputs written by `createRun`, `needsFix`, `queueReview`, `onFinalReview` and `onFinalFix` (Tasks 6–7) are the fields `runJob` reads (Task 10).
- `runJob` results are the fields `onWrite` and `onReview` read: `outcome`, `headSha`, `sessionID`, `report`, `findings`, `usage`, `ref`.
- Integrator results match `applyMergeResult` (`ok`/`mergeSha`, `conflict`/`files`, `verifyFailed`/`output`, `error`) and `applyIntegrateResult` (`ok`, `tipSha`, `runSha`, `output`).
- `createLocalClient` matches the daemon's client shape (Task 11).
- Ref names come only from `swarm/exchange.js` (Task 4).
- Setting names come only from `DEFAULTS.swarm` (Task 1).

All code in this plan was run before the plan was written: `bash tests/swarm/run-tests.sh` (88 tests),
`bash tests/opencode/run-tests.sh`, `bash tests/claude-code/run-tests.sh`,
`npm run lint`, `npm run format:check` and `bash scripts/lint-shell.sh --all`
all pass on the result of Tasks 1–17.
