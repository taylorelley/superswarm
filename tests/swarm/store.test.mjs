import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../../swarm/store.js';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_SQL, SCHEMA_VERSION, MIGRATIONS } from '../../swarm/schema.js';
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

test('a version 1 database is migrated in place and keeps its rows', () => {
  const file = tmpFile();
  const v1 = new DatabaseSync(file);
  v1.exec(SCHEMA_SQL);
  v1.exec("INSERT INTO meta (key, value) VALUES ('schema_version', '1')");
  v1.exec(
    `INSERT INTO runs (id, plan_path, base_sha, run_branch, status, created_at, updated_at)
     VALUES ('r1', 'p.md', 'abc', 'swarm/r1', 'DONE', 1, 1)`,
  );
  v1.exec(
    `INSERT INTO epics (id, run_id, slug, title, branch, fork_sha, tip_sha, status, updated_at)
     VALUES ('e1', 'r1', 'main', 'Main', 'swarm/r1/main', 'abc', 'def', 'INTEGRATED', 1)`,
  );
  v1.exec(
    `INSERT INTO events (run_id, entity, entity_id, type, payload, at)
     VALUES ('r1', 'EPIC', 'e1', 'INTEGRATED', '{"runSha":"fed"}', 7)`,
  );
  v1.close();
  const store = openStore(file);
  assert.equal(
    store.get("SELECT value FROM meta WHERE key = 'schema_version'").value,
    String(SCHEMA_VERSION),
  );
  const run = store.get("SELECT * FROM runs WHERE id = 'r1'");
  assert.equal(run.status, 'DONE');
  assert.equal(run.budget_warned, 0);
  assert.equal(run.base_ref, null);
  const epicColumns = store.all('PRAGMA table_info(epics)').map((c) => c.name);
  for (const c of ['goal', 'write_globs', 'plan_text', 'run_sha', 'integrated_at']) {
    assert.ok(epicColumns.includes(c), `missing epics.${c}`);
  }
  const e1 = store.get("SELECT run_sha, integrated_at FROM epics WHERE id = 'e1'");
  assert.deepEqual({ ...e1 }, { run_sha: 'fed', integrated_at: 7 }, 'backfilled from the event');
  const nodeColumns = store.all('PRAGMA table_info(nodes)').map((c) => c.name);
  assert.ok(nodeColumns.includes('joined_at'));
  assert.deepEqual(store.all('SELECT * FROM invites'), []);
  store.close();
  const again = openStore(file);
  assert.equal(
    again.get("SELECT value FROM meta WHERE key = 'schema_version'").value,
    String(SCHEMA_VERSION),
  );
  again.close();
});

test('newId has a prefix and 12 hex characters', () => {
  assert.match(newId('job'), /^job_[0-9a-f]{12}$/);
  assert.notEqual(newId('job'), newId('job'));
});

test("schema 4 keeps a version 3 database's rows and lets packs name their own states", () => {
  const file = tmpFile();
  const old = new DatabaseSync(file);
  old.exec(SCHEMA_SQL);
  for (const v of [2, 3]) for (const statement of MIGRATIONS[v]) old.exec(statement);
  old.exec("INSERT INTO meta VALUES ('schema_version', '3')");
  old.exec(`INSERT INTO runs (id, plan_path, base_sha, run_branch, status, created_at, updated_at)
            VALUES ('r1', 'p.md', 'abc', 'swarm/r1', 'EXECUTING', 1, 1)`);
  old.exec(`INSERT INTO epics (id, run_id, slug, title, branch, fork_sha, tip_sha, status, updated_at)
            VALUES ('e1', 'r1', 'main', 'Main', 'b', 'abc', 'abc', 'EXECUTING', 1)`);
  old.exec(`INSERT INTO tasks (id, run_id, epic_id, n, title, brief, write_globs, status, updated_at)
            VALUES ('t1', 'r1', 'e1', 1, 'T', 'B', '[]', 'MERGED', 1)`);
  old.exec(`INSERT INTO jobs (id, run_id, epic_id, task_id, kind, agent, status, input_json, created_at, updated_at)
            VALUES ('j1', 'r1', 'e1', 't1', 'IMPLEMENT', 'implementer', 'DONE', '{}', 1, 1)`);
  old.close();

  const store = openStore(file);
  assert.equal(store.get("SELECT value FROM meta WHERE key = 'schema_version'").value, '4');
  assert.equal(store.get('SELECT status FROM tasks WHERE id = ?', 't1').status, 'MERGED');
  assert.equal(store.get('SELECT kind FROM jobs WHERE id = ?', 'j1').kind, 'IMPLEMENT');
  assert.deepEqual(
    { ...store.get('SELECT workflow, workflow_version FROM runs WHERE id = ?', 'r1') },
    { workflow: 'superagent', workflow_version: null },
  );
  // A pack's own job kind and states are accepted now; run states are still checked.
  store.run(
    `INSERT INTO jobs (id, run_id, kind, agent, status, input_json, created_at, updated_at)
     VALUES ('j2', 'r1', 'DRAFT', 'analyst', 'READY', '{}', 1, 1)`,
  );
  store.run("UPDATE tasks SET status = 'REVISING' WHERE id = 't1'");
  assert.throws(() => store.run("UPDATE runs SET status = 'NAPPING' WHERE id = 'r1'"), /CHECK/);
  // References are still enforced after the rebuild.
  assert.throws(
    () =>
      store.run(
        `INSERT INTO tasks (id, run_id, epic_id, n, title, brief, write_globs, status, updated_at)
         VALUES ('t2', 'r1', 'nope', 2, 'T', 'B', '[]', 'READY', 1)`,
      ),
    /FOREIGN KEY/,
  );
  store.close();
});
