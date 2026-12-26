// Monthly LinkedIn commercial-use allowance, planned instead of discovered (docs/design/connect-strategy-spec.md §2).
// One row per page view in data/quota.db: which share of the plan it belongs to (people / recheck / invite / other)
// and its page class. Only classes listed in config/visibility.json quota.counts use the allowance (People tab,
// people search, profile visits); the rest (company pages, own connections, Sent invitations, in-place connects)
// are logged with counts = 0. Month = LinkedIn's: it resets at midnight Pacific time on the 1st.
import { open, q } from './db.js';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from './settings.js';
import * as logins from './logins.js';

mkdirSync(path.join(root, 'data'), { recursive: true });
export const db = open('quota.db');
db.exec(`
CREATE TABLE IF NOT EXISTS quota (at TEXT, month TEXT, share TEXT, page_class TEXT, counts INTEGER, ref TEXT);
CREATE INDEX IF NOT EXISTS quota_month ON quota (month, share);
`);
try {
  db.exec('ALTER TABLE quota ADD COLUMN login TEXT'); // the limit is LinkedIn's per account: every view belongs to a login
} catch {} // already there

export function loadVisibility() {
  try {
    return JSON.parse(readFileSync(path.join(root, 'config', 'visibility.json'), 'utf8'));
  } catch {
    return {};
  }
}
const qcfg = () => loadVisibility().quota ?? {};
// The allowance is one login's: the one passed, else this process's; in a process without a login, all of them together.
// A login may have its own plan (data/logins.json caps.monthly), when its account allows more or less.
const who = (login) => login ?? logins.current();
const planOf = (login) => (login ? logins.get(login).caps?.monthly : null) ?? qcfg().plan ?? { people: 220, recheck: 50, invite: 40, reserve: 30 };
const MINE = '(? IS NULL OR login = ?)';

function tzParts(d, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).map((x) => [x.type, x.value]));
  return p;
}
export function monthKey(d = new Date()) {
  const p = tzParts(d, qcfg().monthTimeZone ?? 'America/Los_Angeles');
  return `${p.year}-${p.month}`;
}
const dayOfMonth = (d = new Date()) => Number(tzParts(d, qcfg().monthTimeZone ?? 'America/Los_Angeles').day);

export function record(share, pageClass, ref = null, login = null) {
  const counts = (qcfg().counts ?? { people_tab: 1, people_search: 1, profile: 1 })[pageClass] ? 1 : 0;
  q(db, 'INSERT INTO quota (at, month, share, page_class, counts, ref, login) VALUES (?,?,?,?,?,?,?)').run(new Date().toISOString(), monthKey(), share, pageClass, counts, ref, logins.must(login, 'a page view'));
  return counts;
}

/** views that used the allowance this month, by share; use past a share's plan is shown as reserve */
export function used(month = monthKey(), login = null) {
  const l = who(login);
  const plan = planOf(l);
  const raw = Object.fromEntries(q(db, `SELECT share, count(*) n FROM quota WHERE month = ? AND counts = 1 AND ${MINE} GROUP BY share`).all(month, l, l).map((r) => [r.share, r.n]));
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
export function why(share, login = null) {
  const qc = qcfg();
  const l = who(login);
  const plan = planOf(l);
  if (!plan[share]) return null; // no plan (or 0): this share's pages don't use the allowance
  const u = used(monthKey(), l);
  const rawOf = (s) => q(db, `SELECT count(*) n FROM quota WHERE month = ? AND counts = 1 AND share = ? AND ${MINE}`).get(monthKey(), s, l, l).n;
  const raw = rawOf(share);
  if (raw < plan[share]) return null;
  const opens = qc.reserveOpensDay ?? 22;
  if (dayOfMonth() < opens) return `${share} share used ${raw}/${plan[share]} this month; the reserve opens on the ${opens}th`;
  if (u.reserve >= (plan.reserve ?? 0)) return `${share} share and reserve used up this month (${u.total} views)`;
  // the people search has first call on the reserve
  if (share !== 'people') {
    const peopleRaw = rawOf('people');
    if (peopleRaw >= plan.people && (plan.reserve ?? 0) - u.reserve < 10) return `reserve kept for the people search (${u.reserve}/${plan.reserve} used)`;
  }
  return null;
}
export const allowed = (share, login = null) => !why(share, login);

export function summary(login = null) {
  const l = who(login);
  return { month: monthKey(), plan: planOf(l), used: used(monthKey(), l), blocked: { people: why('people', l), recheck: why('recheck', l), invite: why('invite', l) } };
}
