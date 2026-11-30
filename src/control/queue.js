// The work queue (data/control.db): every piece of browser work, whoever asked for it
// (docs/design/control-plane.md §3.1). Only scripts/conductor.js starts the queued work in the bridge.
//   kind      invite · people · companies · posts · jobs · network · assets · adhoc
//   source    schedule · fill · invite · runner · now · dashboard · button
//   priority  lower = sooner: 10 now/your clicks · 20 invitations · 30 small scheduled jobs · 40 job sweeps · 50 batches · 90 posts
//   state     queued → running → done | failed | cancelled
// A running item can be asked to stop at its next safe step: preempt (something more urgent is due) or cancel
// (Stop button); tasks see it through control/policy.js check().
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';

mkdirSync(path.join(root, 'data'), { recursive: true });
export const db = new DatabaseSync(path.join(root, 'data', 'control.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 4000;
CREATE TABLE IF NOT EXISTS work (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL, task TEXT NOT NULL, args TEXT, priority INTEGER NOT NULL DEFAULT 50,
  source TEXT, dedupe TEXT, not_before TEXT,
  state TEXT NOT NULL DEFAULT 'queued',
  requested_at TEXT, started_at TEXT, finished_at TEXT,
  bridge_job INTEGER, summary TEXT, error TEXT,
  preempt TEXT, cancel TEXT,       -- reason, set while running: stop at the next safe step
  waiting TEXT                     -- why a queued item isn't starting (policy reason), for the dashboard
);
CREATE INDEX IF NOT EXISTS work_state ON work (state, priority, requested_at);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
`);

const now = () => new Date().toISOString();
export const logFile = path.join(root, 'data', 'control.log');
export const log = (s) => appendFileSync(logFile, `${new Date().toLocaleString('sv-SE')} ${s}\n`);

export const PRIORITY = { now: 10, button: 10, invite: 20, network: 30, schedule: 30, jobs: 40, batch: 50, posts: 90 };

const row = (r) => (r ? { ...r, args: r.args ? JSON.parse(r.args) : {} } : null);

/** add work; with `dedupe`, nothing is added while an item with the same key is queued or running */
export function enqueue({ kind, task, args = {}, priority = 50, source = 'dashboard', dedupe = null, notBefore = null }) {
  if (dedupe) {
    const dup = db.prepare(`SELECT id FROM work WHERE dedupe = ? AND state IN ('queued','running')`).get(dedupe);
    if (dup) return { id: dup.id, duplicate: true };
  }
  const r = db.prepare(`INSERT INTO work (kind, task, args, priority, source, dedupe, not_before, requested_at) VALUES (?,?,?,?,?,?,?,?)`).run(
    kind, task, JSON.stringify(args), priority, source, dedupe, notBefore, now());
  return { id: Number(r.lastInsertRowid) };
}

export const get = (id) => row(db.prepare('SELECT * FROM work WHERE id = ?').get(id));
export const running = () => row(db.prepare(`SELECT * FROM work WHERE state = 'running' ORDER BY started_at DESC LIMIT 1`).get());
export const queued = () => db.prepare(`SELECT * FROM work WHERE state = 'queued' ORDER BY priority, requested_at`).all().map(row);
export const hasOpen = (kind) => !!db.prepare(`SELECT 1 FROM work WHERE kind = ? AND state IN ('queued','running')`).get(kind);
/** an open background batch of this kind (scheduled or manual items of the same kind do not count) */
export const hasOpenBatch = (kind) => !!db.prepare(`SELECT 1 FROM work WHERE dedupe = ? AND state IN ('queued','running')`).get(`batch:${kind}`);
export const recent = (n = 15) => db.prepare(`SELECT * FROM work WHERE state NOT IN ('queued','running') ORDER BY finished_at DESC LIMIT ?`).all(n).map(row);

export function start(id, bridgeJob) {
  db.prepare(`UPDATE work SET state = 'running', started_at = ?, bridge_job = ?, waiting = NULL WHERE id = ?`).run(now(), bridgeJob ?? null, id);
}
export function finish(id, { ok, summary = null, error = null, cancelled = false }) {
  db.prepare(`UPDATE work SET state = ?, finished_at = ?, summary = ?, error = ? WHERE id = ?`).run(cancelled ? 'cancelled' : ok ? 'done' : 'failed', now(), summary, error, id);
}
export const setWaiting = (id, why) => db.prepare('UPDATE work SET waiting = ? WHERE id = ?').run(why, id);
export const requestPreempt = (id, why) => db.prepare(`UPDATE work SET preempt = ? WHERE id = ? AND state = 'running' AND preempt IS NULL`).run(why, id).changes > 0;
/** Stop: a queued item is cancelled at once, a running one stops at its next safe step */
export function cancel(id, why = 'stopped by you') {
  const w = get(id);
  if (!w) return false;
  if (w.state === 'queued') return finish(id, { ok: false, error: why, cancelled: true }), true;
  if (w.state === 'running') return db.prepare('UPDATE work SET cancel = ? WHERE id = ?').run(why, id).changes > 0;
  return false;
}
/** why a running item should stop now (null = carry on) */
export function stopFlag(id) {
  const r = db.prepare('SELECT preempt, cancel, state FROM work WHERE id = ?').get(id);
  if (!r) return null;
  return r.cancel ? r.cancel : r.preempt ? `preempted: ${r.preempt}` : null;
}

export const kvGet = (k, d = null) => {
  const r = db.prepare('SELECT v FROM kv WHERE k = ?').get(k);
  return r ? JSON.parse(r.v) : d;
};
export const kvSet = (k, v) => db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));
