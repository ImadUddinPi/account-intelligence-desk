// One SQLite connection per data file per process, shared by every module copy (hot reloads included).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { root } from './settings.js';
import { state } from './state.js';
import { checkSchema } from './logins.js';

mkdirSync(path.join(root, 'data'), { recursive: true });

/** the one connection to data/<file> in this process */
export function open(file) {
  let db = state.db.get(file);
  if (db) return db;
  checkSchema(); // exits when the data has not been migrated to what this code needs
  db = new DatabaseSync(path.join(root, 'data', file), { timeout: 5000 }); // wait up to 5 s for another process's lock
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA journal_size_limit = 4194304;');
  state.db.set(file, db);
  return db;
}

/** a prepared statement, compiled once per connection. Only for SQL text that does not change between calls. */
export function q(db, sql) {
  let m = state.stmts.get(db);
  if (!m) state.stmts.set(db, (m = new Map()));
  let s = m.get(sql);
  if (!s) m.set(sql, (s = db.prepare(sql)));
  return s;
}

/** changes whenever anything in the database changes, from this connection or any other, in any process */
export const version = (db) => `${q(db, 'PRAGMA data_version').get().data_version}.${q(db, 'SELECT total_changes() AS n').get().n}`;

/** run fn inside one transaction; a call made inside another joins it. fn must be synchronous: never await in it. */
export function tx(db, fn) {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
