// The work queue (data/control.db): every piece of browser work, whoever asked for it
// (docs/design/control-plane.md §3.1). Only scripts/conductor.js starts the queued work in the bridge.
//   kind      invite · people · companies · posts · jobs · network · assets · adhoc
//   source    schedule · fill · invite · runner · now · dashboard · button
//   priority  lower = sooner: 10 now/your clicks · 20 invitations · 30 small scheduled jobs · 40 job sweeps · 50 batches · 90 posts
//   state     queued → running → done | failed | cancelled
// A running item can be asked to stop at its next safe step: preempt (something more urgent is due) or cancel
// (Stop button); tasks see it through control/policy.js check().
// Every item belongs to the login whose browser does it; each login's worker sees and runs only its own. The functions
// that look at the queue take a login: left out it is this process's, null means every login's.
import { open, q } from '../db.js';
import { mkdirSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import * as logins from '../logins.js';

mkdirSync(path.join(root, 'data'), { recursive: true });
export const db = open('control.db');
db.exec(`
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
try {
  db.exec('ALTER TABLE work ADD COLUMN login TEXT'); // whose browser does it; empty for work that needs no LinkedIn (kind 'web')
} catch {} // already there
try {
  db.exec('ALTER TABLE work ADD COLUMN instance TEXT'); // which run of the broker gave bridge_job its number
} catch {} // already there
logins.register(db); // tables logins and login_events, and a row for each login in data/logins.json

const now = () => new Date().toISOString();
export const logFile = path.join(root, 'data', 'control.log');
export const log = (s) => appendFileSync(logFile, `${new Date().toLocaleString('sv-SE')} ${s}\n`);

export const PRIORITY = { now: 10, button: 10, invite: 20, network: 30, schedule: 30, jobs: 40, batch: 50, posts: 90 };

const row = (r) => (r ? { ...r, args: r.args ? JSON.parse(r.args) : {} } : null);

/** add work; with `dedupe`, nothing is added while an item of the same login with the same key is queued or running */
export function enqueue({ kind, task, args = {}, priority = 50, source = 'dashboard', dedupe = null, notBefore = null, login = null }) {
  login = kind === 'web' ? null : logins.must(login, 'work in the browser');
  if (dedupe) {
    const dup = q(db, `SELECT id FROM work WHERE dedupe = ? AND login IS ? AND state IN ('queued','running')`).get(dedupe, login);
    if (dup) return { id: dup.id, duplicate: true };
  }
  const r = q(db, `INSERT INTO work (kind, task, args, priority, source, dedupe, not_before, requested_at, login) VALUES (?,?,?,?,?,?,?,?,?)`).run(
    kind, task, JSON.stringify(args), priority, source, dedupe, notBefore, now(), login);
  return { id: Number(r.lastInsertRowid) };
}

export const get = (id) => row(q(db, 'SELECT * FROM work WHERE id = ?').get(id));
export const running = (login = logins.current()) => row(q(db, `SELECT * FROM work WHERE state = 'running' AND (? IS NULL OR login = ?) ORDER BY started_at DESC LIMIT 1`).get(login, login));
export const queued = (login = logins.current()) => q(db, `SELECT * FROM work WHERE state = 'queued' AND (? IS NULL OR login = ?) ORDER BY priority, requested_at`).all(login, login).map(row);
export const hasOpen = (kind, login = logins.current()) => !!q(db, `SELECT 1 FROM work WHERE kind = ? AND (? IS NULL OR login = ?) AND state IN ('queued','running')`).get(kind, login, login);
/** an open background batch of this kind (scheduled or manual items of the same kind do not count) */
export const hasOpenBatch = (kind, login = logins.current()) => !!q(db, `SELECT 1 FROM work WHERE dedupe = ? AND (? IS NULL OR login = ?) AND state IN ('queued','running')`).get(`batch:${kind}`, login, login);
export const recent = (n = 15, login = logins.current()) => q(db, `SELECT * FROM work WHERE state NOT IN ('queued','running') AND (? IS NULL OR login = ?) ORDER BY finished_at DESC LIMIT ?`).all(login, login, n).map(row);

export function start(id, bridgeJob, instance = null) {
  q(db, `UPDATE work SET state = 'running', started_at = ?, bridge_job = ?, instance = ?, waiting = NULL WHERE id = ?`).run(now(), bridgeJob ?? null, instance, id);
}
export function finish(id, { ok, summary = null, error = null, cancelled = false }) {
  q(db, `UPDATE work SET state = ?, finished_at = ?, summary = ?, error = ? WHERE id = ?`).run(cancelled ? 'cancelled' : ok ? 'done' : 'failed', now(), summary, error, id);
}
/** why a queued item waits; writes only when the reason changed, so idle passes leave the database alone */
export const setWaiting = (id, why) => q(db, 'UPDATE work SET waiting = ? WHERE id = ? AND waiting IS NOT ?').run(why, id, why);

/** the kind of work a task file belongs to */
const KIND_OF_TASK = [
  [/run-searches/, 'jobs'], [/connect-people/, 'invite'], [/invite-tracker|network-inventory|accept-check/, 'network'],
  [/visibility-recheck|search-people/, 'people'], [/search-companies/, 'companies'], [/search-posts/, 'posts'], [/collect-assets/, 'assets'],
  [/read-person-posts/, 'person-posts'], [/read-conversations/, 'network'],
];
export const kindOf = (task) => KIND_OF_TASK.find(([re]) => re.test(task))?.[1] ?? 'adhoc';

/** ask a login's worker (left out: every worker) to look at the queue now instead of at its next pass; it keeps its cadence */
export function wake(login = null) {
  try {
    for (const l of logins.workable()) if (!login || l.id === login) fetch(`http://127.0.0.1:${l.ports.wake}/wake`, { method: 'POST', signal: AbortSignal.timeout(500) }).catch(() => {});
  } catch {}
}
export const requestPreempt = (id, why) => q(db, `UPDATE work SET preempt = ? WHERE id = ? AND state = 'running' AND preempt IS NULL`).run(why, id).changes > 0;
/** Stop: a queued item is cancelled at once, a running one stops at its next safe step */
export function cancel(id, why = 'stopped by you') {
  const w = get(id);
  if (!w) return false;
  if (w.state === 'queued') return finish(id, { ok: false, error: why, cancelled: true }), true;
  if (w.state === 'running') return q(db, 'UPDATE work SET cancel = ? WHERE id = ?').run(why, id).changes > 0;
  return false;
}
/** why a running item should stop now (null = carry on) */
export function stopFlag(id) {
  const r = q(db, 'SELECT preempt, cancel, state FROM work WHERE id = ?').get(id);
  if (!r) return null;
  return r.cancel ? r.cancel : r.preempt ? `preempted: ${r.preempt}` : null;
}

export const kvGet = (k, d = null) => {
  const r = q(db, 'SELECT v FROM kv WHERE k = ?').get(k);
  return r ? JSON.parse(r.v) : d;
};
/** the clocks and counters of one login's day (batchRestUntil, batchTurn, batchesSinceLong, longEvery, personPosts, conversations, lastJobPeak) */
export const ofLogin = (login = logins.must()) => ({ get: (k, d = null) => kvGet(`${login}:${k}`, d), set: (k, v) => kvSet(`${login}:${k}`, v) });
export const kvSet = (k, v) => q(db, 'INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));
