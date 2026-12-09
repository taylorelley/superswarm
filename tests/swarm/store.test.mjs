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
