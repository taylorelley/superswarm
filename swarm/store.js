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
