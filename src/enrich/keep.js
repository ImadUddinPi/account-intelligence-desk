// What the enrichment has asked before is not asked, or paid for, again: data/enrich.db.
//   once(kind, key, days, fn)   the kept answer when it is young enough, else fn()'s, kept. An answer of undefined is not kept
import { open } from '../db.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';

const db = open('enrich.db');
db.exec('CREATE TABLE IF NOT EXISTS kept (kind TEXT, k TEXT, at TEXT, v TEXT, PRIMARY KEY (kind, k)); CREATE TABLE IF NOT EXISTS spent (at TEXT, kind TEXT, n INTEGER, company_key TEXT);');
const hash = (x) => createHash('sha1').update(typeof x === 'string' ? x : JSON.stringify(x)).digest('hex');
export const known = (kind, key, days) => { const r = db.prepare('SELECT at, v FROM kept WHERE kind = ? AND k = ?').get(kind, hash(key)); return r && Date.now() - new Date(r.at).getTime() < days * 86400000 ? JSON.parse(r.v) : undefined; };
export const keep = (kind, key, v) => (db.prepare('INSERT INTO kept (kind, k, at, v) VALUES (?,?,?,?) ON CONFLICT(kind, k) DO UPDATE SET at = excluded.at, v = excluded.v').run(kind, hash(key), new Date().toISOString(), JSON.stringify(v)), v);
export async function once(kind, key, days, fn) {
  const have = known(kind, key, days);
  if (have !== undefined) return have;
  const v = await fn();
  return v === undefined ? v : keep(kind, key, v);
}
export const spend = (kind, n, company = null) => n && db.prepare('INSERT INTO spent (at, kind, n, company_key) VALUES (?,?,?,?)').run(new Date().toISOString(), kind, n, company);
/** this machine's settings, never in the repository: data/enrich.json { clay: { workspace } } */
export const settings = () => { try { return JSON.parse(readFileSync(path.join(root, 'data', 'enrich.json'), 'utf8')); } catch { return {}; } };
/** some at a time */
export async function inTurn(items, n, fn, stopped = () => false) {
  const todo = items.map((x, i) => [x, i]);
  const out = [];
  await Promise.all(Array.from({ length: Math.min(n, todo.length) }, async () => { while (todo.length && !stopped()) { const [x, i] = todo.shift(); out[i] = await fn(x, i); } }));
  return out;
}
export const parts = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
