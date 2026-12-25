// Accounts store (data/accounts.db): tiers, status, owners, events and daily snapshots of each account
// (docs/design/account-coverage.md §8). The coverage ladder itself is computed on read (src/accounts/ladder.js) from
// connect_queue, people, people_links and the outreach desk; this file only keeps what can't be derived.
import { open, q, tx } from '../db.js';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';

mkdirSync(path.join(root, 'data'), { recursive: true });
export const db = open('accounts.db');
db.exec(`
CREATE TABLE IF NOT EXISTS accounts (
  company_key TEXT PRIMARY KEY,
  tier TEXT NOT NULL DEFAULT 'explore',   -- focus · watch · explore
  tier_since TEXT, approved_by TEXT, approved_at TEXT,
  status TEXT NOT NULL DEFAULT 'active',  -- active · paused · cold · disqualified · opportunity · client
  status_reason TEXT, cold_until TEXT,
  owner TEXT,
  need_score REAL, need_factors TEXT,
  note TEXT
);
CREATE TABLE IF NOT EXISTS account_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, company_key TEXT, at TEXT, kind TEXT, detail TEXT
);
CREATE INDEX IF NOT EXISTS account_events_co ON account_events (company_key, at);
CREATE TABLE IF NOT EXISTS account_snapshots (
  day TEXT, company_key TEXT, tier TEXT, stage INTEGER, accepted INTEGER, pending INTEGER, unanswered INTEGER, slots TEXT,
  PRIMARY KEY (day, company_key)
);
CREATE TABLE IF NOT EXISTS allocator_log (
  at TEXT, person_key TEXT, company_key TEXT, tier TEXT, wave INTEGER, slot TEXT, expected_value REAL, p_accept REAL, reason TEXT
);
`);
try {
  db.exec('ALTER TABLE allocator_log ADD COLUMN arm TEXT'); // Phase F: experiment arm of the choice
} catch {}
// Phase C (Focus 50): the team's decision on the shortlist, who set the owner, and the latest ranking
for (const [col, type] of [['decision', 'TEXT'], ['decided_by', 'TEXT'], ['decided_at', 'TEXT'], ['reject_reason', 'TEXT'], ['owner_by', 'TEXT'], ['rank', 'INTEGER'], ['rank_score', 'REAL'], ['ranked_at', 'TEXT'], ['people_pass_at', 'TEXT'], ['people_passes', 'INTEGER'], ['warnings', 'TEXT'],
  // the login that works this company: it reads the People tab and invites there (src/logins/owner.js)
  ['login', 'TEXT'], ['login_since', 'TEXT'], ['login_by', 'TEXT']]) {
  try {
    db.exec(`ALTER TABLE accounts ADD COLUMN ${col} ${type}`);
  } catch {} // already there
}

try {
  db.exec('ALTER TABLE allocator_log ADD COLUMN login TEXT'); // the login the choice was made for
} catch {} // already there

/** hand a company to a login, or to none (null); whoever changes it is written down */
export function setLogin(key, login, by) {
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO accounts (company_key, tier_since) VALUES (?, ?) ON CONFLICT(company_key) DO NOTHING`).run(key, now);
  if (!db.prepare('UPDATE accounts SET login = ?, login_since = ?, login_by = ? WHERE company_key = ? AND login IS NOT ?').run(login, now, by, key, login).changes) return false;
  if (by !== 'migration') event(key, 'login', `${login ?? 'none'} (${by})`);
  return true;
}

export const get =(key) => q(db, 'SELECT * FROM accounts WHERE company_key = ?').get(key) ?? null;
export const all = () => new Map(db.prepare('SELECT * FROM accounts').all().map((r) => [r.company_key, r]));
export const events = (key, n = 50) => db.prepare('SELECT * FROM account_events WHERE company_key = ? ORDER BY at DESC LIMIT ?').all(key, n);
export function event(key, kind, detail = null) {
  db.prepare('INSERT INTO account_events (company_key, at, kind, detail) VALUES (?,?,?,?)').run(key, new Date().toISOString(), kind, detail == null ? null : typeof detail === 'string' ? detail : JSON.stringify(detail));
}
/** set fields on an account (creating it), with an event for each change */
export function update(key, fields) {
  const old = get(key);
  if (!old) db.prepare('INSERT INTO accounts (company_key, tier_since) VALUES (?, ?)').run(key, new Date().toISOString());
  const allowed = ['tier', 'status', 'status_reason', 'cold_until', 'owner', 'note', 'approved_by', 'approved_at', 'need_score', 'need_factors', 'decision', 'decided_by', 'decided_at', 'reject_reason', 'owner_by', 'rank', 'rank_score', 'ranked_at', 'people_pass_at', 'people_passes', 'warnings'];
  const quiet = ['warnings', 'people_pass_at', 'people_passes', 'need_factors', 'need_score', 'rank', 'rank_score', 'ranked_at', 'decided_at', 'decided_by', 'owner_by', 'approved_at', 'approved_by'];
  // collect what changed, write it in one UPDATE (column names come from the fixed list above), then the events
  const changed = Object.entries(fields).filter(([k, v]) => allowed.includes(k) && (old?.[k] ?? null) !== (v ?? null));
  if (changed.length) {
    const sets = changed.map(([k]) => `${k} = ?`);
    const vals = changed.map(([, v]) => v ?? null);
    if (changed.some(([k]) => k === 'tier')) { sets.push('tier_since = ?'); vals.push(new Date().toISOString()); }
    tx(db, () => {
      db.prepare(`UPDATE accounts SET ${sets.join(', ')} WHERE company_key = ?`).run(...vals, key);
      for (const [k, v] of changed) if (!quiet.includes(k) && !fields.__quiet) event(key, k, String(v ?? '') + (fields.__by ? ` (${fields.__by})` : ''));
    });
  }
  return get(key);
}
/** one snapshot per account per day (stage history for trends); returns the stage changes since the last snapshot */
export function snapshot(rows) {
  const day = new Date().toLocaleDateString('sv-SE');
  const changes = [];
  tx(db, () => { // about 430 rows: one transaction, statements compiled once
  for (const r of rows) {
    const prev = q(db, 'SELECT stage FROM account_snapshots WHERE company_key = ? AND day < ? ORDER BY day DESC LIMIT 1').get(r.company_key, day);
    q(db, `INSERT INTO account_snapshots (day, company_key, tier, stage, accepted, pending, unanswered, slots) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(day, company_key) DO UPDATE SET tier = excluded.tier, stage = excluded.stage, accepted = excluded.accepted, pending = excluded.pending,
        unanswered = excluded.unanswered, slots = excluded.slots`).run(day, r.company_key, r.tier, r.stage, r.counts.accepted, r.counts.pending, r.counts.unanswered, JSON.stringify(r.slots));
    if (prev && prev.stage !== r.stage) {
      changes.push({ company_key: r.company_key, from: prev.stage, to: r.stage });
      event(r.company_key, 'stage', `${prev.stage} → ${r.stage}`);
    }
  }
  });
  return changes;
}
/** stage counts per day for the last n days (trend) */
export const trend = (days = 28) => db.prepare(`SELECT day, stage, count(*) n FROM account_snapshots WHERE day >= ? GROUP BY day, stage ORDER BY day`).all(new Date(Date.now() - days * 86400000).toLocaleDateString('sv-SE'));
