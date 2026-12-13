// @ts-check
/**
 * The blackboard schema. One SQLite database per repository, at
 * `.superswarm/swarm.db`, written only by the broker process. Status lists
 * include the states later phases use (epic planning, approval), so adding
 * those phases needs no table rebuild. `SCHEMA_SQL` is version 1; each
 * later version is a list of `ALTER TABLE` statements in `MIGRATIONS`.
 */

export const SCHEMA_VERSION = 4;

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

/**
 * Rebuild `table` from its own definition minus its `CHECK (status IN …)`
 * and `CHECK (kind IN …)` lists, keeping every row. Runs with foreign keys
 * off (the store turns them off around migrations), as SQLite's documented
 * table rebuild requires.
 * @param {string} table @returns {(db: any) => void}
 */
const dropValueLists = (table) => (db) => {
  const { sql } = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table);
  const bare = sql
    .replace(/\s+CHECK \((?:status|kind) IN\s*\([^)]*\)\)/g, '')
    .replace(/^CREATE TABLE (?:IF NOT EXISTS )?"?\w+"?/, `CREATE TABLE ${table}_v4`);
  db.exec(bare);
  db.exec(`INSERT INTO ${table}_v4 SELECT * FROM ${table}`);
  db.exec(`DROP TABLE ${table}`);
  db.exec(`ALTER TABLE ${table}_v4 RENAME TO ${table}`);
};

/**
 * What takes the schema from version `n - 1` to `n`: SQL statements, or a
 * function given the database for a step SQL alone cannot say.
 */
export const MIGRATIONS = /** @type {Record<number, (string | ((db: any) => void))[]>} */ ({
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
    // Phase 1 recorded where each epic integrated only in its INTEGRATED event.
    `UPDATE epics SET
       run_sha = (SELECT json_extract(payload, '$.runSha') FROM events
                  WHERE entity = 'EPIC' AND entity_id = epics.id AND type = 'INTEGRATED'
                  ORDER BY seq DESC LIMIT 1),
       integrated_at = (SELECT at FROM events
                        WHERE entity = 'EPIC' AND entity_id = epics.id AND type = 'INTEGRATED'
                        ORDER BY seq DESC LIMIT 1)
     WHERE status = 'INTEGRATED' AND run_sha IS NULL`,
  ],
  3: [
    // Remote nodes: when each joined (nodes.credential_hash is in version 1),
    // and the invites join tokens are checked against.
    'ALTER TABLE nodes ADD COLUMN joined_at INTEGER',
    `CREATE TABLE IF NOT EXISTS invites (
         id TEXT PRIMARY KEY,
         expires_at INTEGER NOT NULL,
         max_uses INTEGER NOT NULL,
         used INTEGER NOT NULL DEFAULT 0,
         created_at INTEGER NOT NULL
       )`,
  ],
  4: [
    // Workflow packs: epic, task and job states and job kinds are the pack's
    // to define, so the engine stops listing them. Run states stay the
    // engine's. A run records the pack that runs it and its version.
    dropValueLists('epics'),
    dropValueLists('tasks'),
    dropValueLists('jobs'),
    'CREATE INDEX IF NOT EXISTS jobs_ready ON jobs (status, priority DESC, created_at)',
    "ALTER TABLE runs ADD COLUMN workflow TEXT NOT NULL DEFAULT 'superagent'",
    'ALTER TABLE runs ADD COLUMN workflow_version TEXT',
  ],
});
