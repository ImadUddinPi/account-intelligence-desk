// Monthly LinkedIn commercial-use allowance, planned instead of discovered (docs/design/connect-strategy-spec.md §2).
// One row per page view in data/quota.db: which share of the plan it belongs to (people / recheck / invite / other)
// and its page class. Only classes listed in config/visibility.json quota.counts use the allowance (People tab,
// people search, profile visits); the rest (company pages, own connections, Sent invitations, in-place connects)
// are logged with counts = 0. Month = LinkedIn's: it resets at midnight Pacific time on the 1st.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from './settings.js';

mkdirSync(path.join(root, 'data'), { recursive: true });
export const db = new DatabaseSync(path.join(root, 'data', 'quota.db'));
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS quota (at TEXT, month TEXT, share TEXT, page_class TEXT, counts INTEGER, ref TEXT);
CREATE INDEX IF NOT EXISTS quota_month ON quota (month, share);
`);

export function loadVisibility() {
  try {
    return JSON.parse(readFileSync(path.join(root, 'config', 'visibility.json'), 'utf8'));
  } catch {
    return {};
  }
}
const qcfg = () => loadVisibility().quota ?? {};

function tzParts(d, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).map((x) => [x.type, x.value]));
  return p;
}
export function monthKey(d = new Date()) {
  const p = tzParts(d, qcfg().monthTimeZone ?? 'America/Los_Angeles');
  return `${p.year}-${p.month}`;
}
const dayOfMonth = (d = new Date()) => Number(tzParts(d, qcfg().monthTimeZone ?? 'America/Los_Angeles').day);

export function record(share, pageClass, ref = null) {
  const counts = (qcfg().counts ?? { people_tab: 1, people_search: 1, profile: 1 })[pageClass] ? 1 : 0;
  db.prepare('INSERT INTO quota (at, month, share, page_class, counts, ref) VALUES (?,?,?,?,?,?)').run(new Date().toISOString(), monthKey(), share, pageClass, counts, ref);
  return counts;
}

/** views that used the allowance this month, by share; use past a share's plan is shown as reserve */
export function used(month = monthKey()) {
  const plan = qcfg().plan ?? { people: 220, recheck: 50, invite: 40, reserve: 30 };
  const raw = Object.fromEntries(db.prepare('SELECT share, count(*) n FROM quota WHERE month = ? AND counts = 1 GROUP BY share').all(month).map((r) => [r.share, r.n]));
  const out = { people: 0, recheck: 0, invite: 0, reserve: 0, other: 0, total: 0 };
  for (const [s, n] of Object.entries(raw)) {
    out.total += n;
    if (plan[s] == null || s === 'reserve') out.other += n;
    else {
      out[s] = Math.min(n, plan[s]);
      out.reserve += Math.max(0, n - plan[s]);
    }
  }
  return out;
}

/** null when the share may use another view; otherwise why not */
export function why(share) {
  const q = qcfg();
  const plan = q.plan ?? { people: 220, recheck: 50, invite: 40, reserve: 30 };
  if (!plan[share]) return null; // no plan (or 0): this share's pages don't use the allowance
  const u = used();
  const raw = db.prepare('SELECT count(*) n FROM quota WHERE month = ? AND counts = 1 AND share = ?').get(monthKey(), share).n;
  if (raw < plan[share]) return null;
  const opens = q.reserveOpensDay ?? 22;
  if (dayOfMonth() < opens) return `${share} share used ${raw}/${plan[share]} this month; the reserve opens on the ${opens}th`;
  if (u.reserve >= (plan.reserve ?? 0)) return `${share} share and reserve used up this month (${u.total} views)`;
  // the people search has first call on the reserve
  if (share !== 'people') {
    const peopleRaw = db.prepare('SELECT count(*) n FROM quota WHERE month = ? AND counts = 1 AND share = ?').get(monthKey(), 'people').n;
    if (peopleRaw >= plan.people && (plan.reserve ?? 0) - u.reserve < 10) return `reserve kept for the people search (${u.reserve}/${plan.reserve} used)`;
  }
  return null;
}
export const allowed = (share) => !why(share);

export function summary() {
  const q = qcfg();
  return { month: monthKey(), plan: q.plan ?? {}, used: used(), blocked: { people: why('people'), recheck: why('recheck'), invite: why('invite') } };
}
