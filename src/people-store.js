// SQLite store for people at the events companies (data/people.db), found by src/tasks/search-people.js on
// each company's LinkedIn "People" tab (and its employee search). Linked to data/companies.db by company_key.
//   people          one row per LinkedIn profile (in/<slug>), with the outreach status you set in the explorer
//   people_links    person <-> company, how they were found (all members / keyword), when
//   people_runs     per company: when its People tab was read, members on LinkedIn, visible / hidden cards
// Role, seniority, fit and outreach angle are computed on read (src/people-classify.js).
import { open, version, q, tx } from './db.js';
import { memo, tagOf } from './memo.js';
import { state } from './state.js';
import { mkdirSync, writeFileSync, renameSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from './settings.js';
import { codeStamp } from './stamp.js';
import * as logins from './logins.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);

mkdirSync(path.join(root, 'data'), { recursive: true });
export const db = open('people.db');
db.exec(`
CREATE TABLE IF NOT EXISTS people (
  person_key TEXT PRIMARY KEY,
  name TEXT, profile_url TEXT, headline TEXT, location TEXT, degree TEXT, mutual TEXT,
  first_seen TEXT, last_seen TEXT,
  status TEXT DEFAULT 'new', status_at TEXT, note TEXT
);
CREATE TABLE IF NOT EXISTS people_links (
  person_key TEXT, company_key TEXT, source TEXT, keyword TEXT, rank INTEGER, seen_at TEXT,
  PRIMARY KEY (person_key, company_key)
);
CREATE TABLE IF NOT EXISTS people_runs (
  company_key TEXT PRIMARY KEY, at TEXT, members INTEGER, visible INTEGER, hidden INTEGER,
  keywords TEXT, pages INTEGER, error TEXT
);
`);

// columns added later
for (const [col, type] of [['member_id', 'TEXT'], ['current_role', 'TEXT']]) {
  try {
    db.exec(`ALTER TABLE people ADD COLUMN ${col} ${type}`);
  } catch {}
}

/** opens a new LinkedIn message to the person (falls back to the profile, where the Message button is) */
export const messageUrl = (p) => (p.member_id ? `https://www.linkedin.com/messaging/compose/?recipient=${p.member_id}` : p.person_key?.startsWith('in/') ? p.profile_url : null);

export const STATUSES = ['new', 'shortlist', 'invited', 'contacted', 'replied', 'meeting', 'not now', 'skip'];

// ---------------------------------------------------------------- connection requests (Connect button)
// Clicking Connect in the explorer queues the person here; src/tasks/connect-people.js sends the invitation
// (without a note) from the person's profile, either right away or between companies of a running people batch.
//   state: queued · sending · sent · pending (already invited) · connected (already 1st) · failed
db.exec(`CREATE TABLE IF NOT EXISTS connect_queue (
  person_key TEXT PRIMARY KEY, requested_at TEXT, state TEXT, done_at TEXT, error TEXT, tries INTEGER DEFAULT 0
)`);
// network strategy columns (docs/design/connect-strategy-spec.md §4); states also: accepted · left_sent · closed
for (const [col, type] of [['source', 'TEXT'], ['path', 'TEXT'], ['archetype', 'TEXT'], ['score', 'REAL'], ['reason', 'TEXT'], ['cohort', 'INTEGER DEFAULT 0'],
  ['company_key', 'TEXT'], ['last_on_sent', 'TEXT'], ['accepted_at', 'TEXT'], ['closed_at', 'TEXT'], ['not_before', 'TEXT'],
  // acceptance check (src/tasks/accept-check.js): last check, its verdict, how many checks so far
  ['check_at', 'TEXT'], ['check_result', 'TEXT'], ['checks', 'INTEGER DEFAULT 0'],
  // account coverage (docs/design/account-coverage.md): 'account' (an events company) or 'network' (your own GTM
  // network, outside the account view); wave and slot filled by the allocator
  ['scope', 'TEXT'], ['wave', 'INTEGER'], ['slot', 'TEXT'],
  // the login whose invitation this is, and when its Connect button was about to be clicked
  ['login', 'TEXT'], ['sending_at', 'TEXT']]) {
  try {
    db.exec(`ALTER TABLE connect_queue ADD COLUMN ${col} ${type}`);
  } catch {}
}
db.exec(`UPDATE connect_queue SET source = 'button' WHERE source IS NULL`);
// invitation states, counts and caps: the one definition (src/control/invitations.js)
export const inv = await fresh('control/invitations.js');
// who may contact a person: the one definition (src/logins/owner.js)
export const owner = await fresh('logins/owner.js');
const LIVE = inv.LIVE;
/** meta: { source: 'button'|'network'|'manual', archetype, score, reason, company_key, cohort, login } */
export function queueConnect(key, meta = {}) {
  return tx(db, () => queueConnect1(key, meta, logins.must(meta.login, 'an invitation')));
}
function queueConnect1(key, meta, login) {
  const p = db.prepare('SELECT person_key, profile_url FROM people WHERE person_key = ?').get(key);
  if (!p) return { ok: false, error: 'unknown person' };
  if (!key.startsWith('in/')) return { ok: false, error: 'no LinkedIn profile (found on the company website)' };
  // one login per person: whoever holds them already, or is linked to them more strongly, keeps them
  const c = owner.claim(key, login);
  if (!c.ok) return { ok: false, error: c.text, code: c.code, holder: c.holder };
  const old = db.prepare('SELECT * FROM connect_queue WHERE person_key = ?').get(key);
  if (old && old.login === login && LIVE.includes(old.state)) {
    // a Connect click on someone already approved: send it as a button click (now, outside the daily plan)
    if (old.state === 'queued' && (meta.source ?? 'button') === 'button') db.prepare(`UPDATE connect_queue SET source = 'button' WHERE person_key = ?`).run(key);
    return { ok: true, ...db.prepare('SELECT * FROM connect_queue WHERE person_key = ?').get(key) };
  }
  // every invitation belongs to an account (docs/design/account-coverage.md §9): the company it was chosen for, else
  // the person's most recently seen company
  meta.company_key ??= db.prepare('SELECT company_key FROM people_links WHERE person_key = ? AND company_key IS NOT NULL ORDER BY seen_at DESC LIMIT 1').get(key)?.company_key ?? null;
  db.prepare(`INSERT INTO connect_queue (person_key, requested_at, state, tries, source, archetype, score, reason, company_key, cohort, login) VALUES (?,?, 'queued', 0, ?,?,?,?,?,?,?)
    ON CONFLICT(person_key) DO UPDATE SET requested_at = excluded.requested_at, state = 'queued', error = NULL, source = excluded.source,
      archetype = excluded.archetype, score = excluded.score, reason = excluded.reason, company_key = excluded.company_key, cohort = excluded.cohort, login = excluded.login,
      -- the earlier invitation of a closed or failed row is in invite_log; its dates must not count for the new one
      done_at = NULL, closed_at = NULL, last_on_sent = NULL, accepted_at = NULL, not_before = NULL, sending_at = NULL, check_at = NULL, check_result = NULL, checks = 0`).run(
    key, new Date().toISOString(), meta.source ?? 'button', meta.archetype ?? null, meta.score ?? null, meta.reason ?? null, meta.company_key ?? null, meta.cohort ?? 0, login);
  return { ok: true, ...db.prepare('SELECT * FROM connect_queue WHERE person_key = ?').get(key) };
}
/** queued invitations: your Connect clicks first, then approved network candidates by score */
export const connectQueued = (limit = 50, { source = null, login = logins.must() } = {}) =>
  q(db, `SELECT q.*, p.name, p.profile_url, coalesce(q.company_key, (SELECT company_key FROM people_links l WHERE l.person_key = q.person_key LIMIT 1)) AS company
    FROM connect_queue q JOIN people p USING (person_key) WHERE q.state = 'queued' AND q.login = ? AND (? IS NULL OR q.source = ?)
      AND (q.not_before IS NULL OR q.not_before <= ?)
    ORDER BY (q.source = 'button') DESC, q.score DESC, q.requested_at LIMIT ?`).all(login, source, source, new Date().toISOString(), limit);
/** network invitations sent today (for the daily plan) and companies already invited today */
export const sentToday = (login) => inv.sentToday(db, login);

// ---------------------------------------------------------------- visibility capture (no extra pages)
db.exec(`
CREATE TABLE IF NOT EXISTS vis_obs (
  id INTEGER PRIMARY KEY, company_key TEXT, at TEXT, run_kind TEXT, method TEXT, depth INTEGER,
  members INTEGER, seen INTEGER, hidden INTEGER, deg1 INTEGER, deg2 INTEGER, deg3 INTEGER, deg3p INTEGER, deg_unknown INTEGER,
  cohort INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS vis_obs_company ON vis_obs (company_key, at);
CREATE TABLE IF NOT EXISTS vis_hidden (obs_id INTEGER, headline TEXT);
CREATE TABLE IF NOT EXISTS seen_cards (
  person_key TEXT, company_key TEXT, name TEXT, headline TEXT, location TEXT, degree TEXT, mutual TEXT, member_id TEXT,
  first_seen TEXT, last_seen TEXT, PRIMARY KEY (person_key, company_key)
);
CREATE TABLE IF NOT EXISTS my_connections (
  slug TEXT PRIMARY KEY, name TEXT, headline TEXT, first_seen TEXT, last_seen TEXT, connected_on TEXT
);
CREATE TABLE IF NOT EXISTS cohort_reads (company_key TEXT, day INTEGER, obs_id INTEGER, at TEXT, PRIMARY KEY (company_key, day));
-- every read of your connections list; only a complete one can prove that someone is not in it (src/control/invitations.js)
CREATE TABLE IF NOT EXISTS inventory_reads (
  id INTEGER PRIMARY KEY, started_at TEXT, finished_at TEXT, mode TEXT, rows INTEGER, page_total INTEGER, complete INTEGER, stopped TEXT
);
-- your LinkedIn conversations (src/tasks/read-conversations.js): each read, the last state per contact, and names that fit two people
CREATE TABLE IF NOT EXISTS conversation_reads (
  id INTEGER PRIMARY KEY, started_at TEXT, finished_at TEXT, mode TEXT, rows INTEGER, complete INTEGER, stopped TEXT
);
CREATE TABLE IF NOT EXISTS conversations (
  person_key TEXT PRIMARY KEY, name TEXT, last_by TEXT, last_at TEXT, precision TEXT, snippet TEXT, unread INTEGER, seen_at TEXT, settled INTEGER
);
CREATE TABLE IF NOT EXISTS conversation_questions (
  id INTEGER PRIMARY KEY, name TEXT, candidates TEXT, snippet TEXT, last_at TEXT, last_by TEXT, asked_at TEXT, resolved_at TEXT, person_key TEXT
);
`);
try {
  db.exec('ALTER TABLE my_connections ADD COLUMN member_id TEXT');
} catch {} // already there

// ---------------------------------------------------------------- several logins (docs/design/control-plane.md)
// Every act and every observation carries a login; person_owner alone says who may contact a person. my_connections and
// conversations are the tables from before the logins: kept as they were at the migration, read and written by nothing.
for (const t of ['vis_obs', 'people_runs', 'seen_cards', 'inventory_reads', 'conversation_reads', 'conversation_questions']) {
  try {
    db.exec(`ALTER TABLE ${t} ADD COLUMN login TEXT`);
  } catch {} // already there
}
db.exec(`
-- who may contact a person: one login at most (src/logins/owner.js is the only writer after the migration)
CREATE TABLE IF NOT EXISTS person_owner (
  person_key TEXT PRIMARY KEY, login TEXT NOT NULL, since TEXT, via TEXT,
  state TEXT NOT NULL DEFAULT 'held'          -- held · contested (two logins are in conversation: the owner decides)
);
CREATE TABLE IF NOT EXISTS owner_events (
  id INTEGER PRIMARY KEY, at TEXT, person_key TEXT, from_login TEXT, to_login TEXT, via TEXT, by TEXT, evidence TEXT
);
CREATE INDEX IF NOT EXISTS owner_events_person ON owner_events (person_key, at);
-- what one login's LinkedIn shows about one person
CREATE TABLE IF NOT EXISTS person_login (
  login TEXT NOT NULL, person_key TEXT NOT NULL,
  degree TEXT, mutual TEXT, seen_at TEXT,
  connected INTEGER DEFAULT 0, connected_on TEXT,
  invited_at TEXT, last_on_sent TEXT,         -- an invitation from this login, and when it was last on its Sent page
  talk_by TEXT, talk_at TEXT,                 -- the last message either way: me · them
  wrote INTEGER DEFAULT 0, they_wrote INTEGER DEFAULT 0,
  PRIMARY KEY (login, person_key)
);
CREATE INDEX IF NOT EXISTS person_login_person ON person_login (person_key);
CREATE TABLE IF NOT EXISTS login_connections (
  login TEXT NOT NULL, slug TEXT NOT NULL, name TEXT, headline TEXT, first_seen TEXT, last_seen TEXT, connected_on TEXT, member_id TEXT,
  PRIMARY KEY (login, slug)
);
CREATE INDEX IF NOT EXISTS login_connections_member ON login_connections (member_id);
CREATE INDEX IF NOT EXISTS login_connections_slug ON login_connections (slug);
-- every conversation in a login's list. The preview text is kept only for a person that login holds.
CREATE TABLE IF NOT EXISTS login_conversations (
  login TEXT NOT NULL, thread_key TEXT NOT NULL, person_key TEXT, name TEXT, last_by TEXT, last_at TEXT, precision TEXT, snippet TEXT,
  unread INTEGER, seen_at TEXT, settled INTEGER, wrote INTEGER DEFAULT 0, they_wrote INTEGER DEFAULT 0,
  matched TEXT,                               -- how the person is known: person (opened or confirmed) · name · null = nobody we know
  PRIMARY KEY (login, thread_key)
);
CREATE INDEX IF NOT EXISTS login_conversations_person ON login_conversations (person_key);
CREATE INDEX IF NOT EXISTS login_conversations_thread ON login_conversations (thread_key);
-- every invitation that went out, one row each. Voided when the Sent page shows it never did.
CREATE TABLE IF NOT EXISTS invite_log (
  id INTEGER PRIMARY KEY, login TEXT NOT NULL, person_key TEXT NOT NULL, at TEXT NOT NULL, how TEXT,   -- system · seen (on the Sent page)
  source TEXT, company_key TEXT, noted_at TEXT, voided_at TEXT, void_why TEXT
);
CREATE INDEX IF NOT EXISTS invite_log_login ON invite_log (login, at);
CREATE INDEX IF NOT EXISTS invite_log_person ON invite_log (person_key, login);
CREATE TABLE IF NOT EXISTS overlap_flags (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, subject TEXT NOT NULL, logins TEXT NOT NULL, evidence TEXT,
  opened_at TEXT, seen_at TEXT, closed_at TEXT, closed_by TEXT, closed_how TEXT,
  UNIQUE (kind, subject, logins)
);
-- shared reading (company pages, searches): one login at a time takes an item
CREATE TABLE IF NOT EXISTS read_leases (item TEXT PRIMARY KEY, login TEXT, until TEXT);
`);
/** the key of a conversation in a login's list: its display name, normalised */
export const threadKey = (name) => String(name ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function logVisObs(companyKey, o, cohort = 0) {
  return tx(db, () => logVisObs1(companyKey, o, cohort));
}
function logVisObs1(companyKey, o, cohort) {
  const d = o.deg ?? {};
  const r = q(db, `INSERT INTO vis_obs (company_key, at, run_kind, method, depth, members, seen, hidden, deg1, deg2, deg3, deg3p, deg_unknown, cohort, login)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(companyKey, new Date().toISOString(), o.run_kind, o.method, o.depth ?? 0, o.members ?? null, o.seen ?? 0, o.hidden ?? 0,
    d['1st'] ?? 0, d['2nd'] ?? 0, d['3rd'] ?? 0, d['3rd+'] ?? 0, d.unknown ?? 0, cohort, logins.must(o.login, 'a visibility reading'));
  const id = Number(r.lastInsertRowid);
  const ins = q(db, 'INSERT INTO vis_hidden (obs_id, headline) VALUES (?,?)');
  for (const hd of o.hiddenHeads ?? []) ins.run(id, hd);
  return id;
}
export function saveSeen(cards, companyKey, login = null) {
  return tx(db, () => saveSeen1(cards, companyKey, logins.must(login, 'a card that was seen')));
}
function saveSeen1(cards, companyKey, login) {
  const now = new Date().toISOString();
  const st = q(db, `INSERT INTO seen_cards (person_key, company_key, name, headline, location, degree, mutual, member_id, first_seen, last_seen, login) VALUES (?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(person_key, company_key) DO UPDATE SET last_seen = excluded.last_seen, name = coalesce(excluded.name, name), headline = coalesce(excluded.headline, headline),
      location = coalesce(excluded.location, location), degree = coalesce(excluded.degree, degree), mutual = coalesce(excluded.mutual, mutual), member_id = coalesce(excluded.member_id, member_id), login = excluded.login`);
  let n = 0;
  for (const p of cards) {
    const k = canonPerson(p.url);
    if (!k) continue;
    st.run(k.key, companyKey, p.name ?? null, p.headline ?? null, p.location ?? null, login === logins.FIRST ? p.degree ?? null : null, login === logins.FIRST ? p.mutual ?? null : null, p.memberId ?? null, now, now, login);
    seenBy(login, k.key, p, now);
    n++;
  }
  return n;
}
/** what this login's LinkedIn showed about the person's distance */
export function seenBy(login, key, { degree = null, mutual = null }, at = new Date().toISOString()) {
  if (!degree && !mutual) return;
  q(db, `INSERT INTO person_login (login, person_key, degree, mutual, seen_at) VALUES (?,?,?,?,?)
    ON CONFLICT(login, person_key) DO UPDATE SET degree = coalesce(excluded.degree, degree), mutual = coalesce(excluded.mutual, mutual), seen_at = excluded.seen_at`).run(login, key, degree, mutual, at);
}

/** this login is connected to the person (its own list or their profile said so) */
export function connectedBy(login, key, on = null) {
  db.prepare(`INSERT INTO person_login (login, person_key, degree, connected, connected_on, seen_at) VALUES (?,?,'1st',1,?,?)
    ON CONFLICT(login, person_key) DO UPDATE SET degree = '1st', connected = 1, connected_on = coalesce(connected_on, excluded.connected_on), seen_at = excluded.seen_at`).run(login, key, on, new Date().toISOString());
  if (login !== logins.FIRST) return; // people.degree and seen_cards.degree stay what the first login saw; no decision reads them
  db.prepare(`UPDATE people SET degree = '1st' WHERE person_key = ?`).run(key);
  db.prepare(`UPDATE seen_cards SET degree = '1st' WHERE person_key = ?`).run(key);
}
/** an invitation to the person was on this login's Sent page */
export function onSentOf(login, key, sentAt, at) {
  db.prepare(`INSERT INTO person_login (login, person_key, invited_at, last_on_sent) VALUES (?,?,?,?)
    ON CONFLICT(login, person_key) DO UPDATE SET invited_at = coalesce(invited_at, excluded.invited_at), last_on_sent = excluded.last_on_sent`).run(login, key, sentAt, at);
}

/** the person named in a "X is a mutual connection" / "X, Y and 3 other mutual connections" line */
export const mutualName = (line) =>
  /mutual/i.test(line ?? '') ? String(line).replace(/ (is a|are) mutual.*$/i, '').replace(/,? and \d+ others?.*$/i, '').replace(/ and .*$/, '').split(',')[0].trim() || null : null;
/** mutual-connection name -> set of companies where it links this login to someone */
export function mutualNames(login = logins.must()) {
  const m = new Map();
  for (const r of db.prepare(`SELECT x.company_key, l.mutual FROM person_login l JOIN (SELECT person_key, company_key FROM seen_cards UNION SELECT person_key, company_key FROM people_links) x USING (person_key)
    WHERE l.login = ? AND l.mutual IS NOT NULL`).all(login)) {
    const n = mutualName(r.mutual);
    if (!n) continue;
    if (!m.has(n)) m.set(n, new Set());
    m.get(n).add(r.company_key);
  }
  return m;
}
/** ensure a person row exists (Sent invitations / connections found outside the people search) */
export function upsertBare(key, name, headline) {
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO people (person_key, name, profile_url, headline, first_seen, last_seen) VALUES (?,?,?,?,?,?)
    ON CONFLICT(person_key) DO UPDATE SET last_seen = excluded.last_seen, name = coalesce(name, excluded.name), headline = coalesce(headline, excluded.headline)`).run(
    key, name ?? null, `https://www.linkedin.com/${key}/`, headline ?? null, now, now);
}
/** move this login's invitation to its next state. To 'sending' only from 'queued' and only while this login holds the
 *  person, checked in the same transaction: false means do not click. */
export function markConnect(key, state, error = null, login = logins.must()) {
  if (state === 'sending') return tx(db, () => owner.ownerOf(key)?.login === login && owner.ownerOf(key).state === 'held'
    && db.prepare(`UPDATE connect_queue SET state = 'sending', error = NULL, tries = tries + 1, sending_at = ? WHERE person_key = ? AND login = ? AND state = 'queued'`).run(new Date().toISOString(), key, login).changes === 1);
  const now = new Date().toISOString();
  if (!db.prepare(`UPDATE connect_queue SET state = ?, error = ?, done_at = CASE WHEN ? = 'queued' THEN done_at ELSE ? END WHERE person_key = ? AND login = ?`).run(state, error, state, now, key, login).changes) return false;
  if (inv.SENT.includes(state)) inv.logSent(db, key);
  if (state === 'sent' || state === 'pending') db.prepare(`UPDATE people SET status = 'invited', status_at = ? WHERE person_key = ? AND coalesce(status, 'new') IN ('new', 'shortlist')`).run(new Date().toISOString(), key);
  return true;
}
/** take back a planned invitation (your Connect click, an approval): the row goes, and the person when nothing else links them */
export function cancelConnect(key, login, { states = inv.CANCELABLE, source = null } = {}) {
  return tx(db, () => {
    const n = db.prepare(`DELETE FROM connect_queue WHERE person_key = ? AND login = ? AND state IN ${inv.sql(states)} AND (? IS NULL OR source = ?)`).run(key, login, source, source).changes;
    const own = owner.ownerOf(key);
    const x = owner.links(key).get(login) ?? {};
    if (n && own?.login === login && own.state === 'held' && !x.talk && !x.out && x.connected == null && own.via !== 'desk') owner.release(key, 'owner', 'the plan was cancelled');
    return n;
  });
}
export const connectStates = () => new Map(db.prepare('SELECT * FROM connect_queue').all().map((r) => [r.person_key, r]));
/** invitations sent today / in the last 7 days (for the daily and weekly caps) */
export const connectCounts = (login) => inv.counts(db, login);

/** canonical profile key from any /in/ href; null for anonymous "LinkedIn Member" cards */
export function canonPerson(href) {
  const m = String(href ?? '').match(/linkedin\.com\/in\/([^/?#]+)/i);
  if (!m) return null;
  const slug = decodeURIComponent(m[1]);
  return { key: `in/${slug.toLowerCase()}`, url: `https://www.linkedin.com/in/${m[1]}/` };
}

/** from a People-tab card; returns { key, isNew } */
export function savePerson(p, companyKey, source, keyword, rank) {
  // a distance is what one login saw: the caller's (p.login), else this process's
  const login = p.degree || p.mutual ? logins.must(p.login, 'a distance on LinkedIn') : null;
  const k = canonPerson(p.url);
  if (!k) return null;
  // people.degree and people.mutual stay what the first login saw; each login's own is in person_login
  const [degree, mutual] = login === logins.FIRST ? [p.degree ?? null, p.mutual ?? null] : [null, null];
  const now = new Date().toISOString();
  const old = q(db, 'SELECT person_key FROM people WHERE person_key = ?').get(k.key);
  if (!old) {
    q(db, `INSERT INTO people (person_key, name, profile_url, headline, location, degree, mutual, member_id, current_role, first_seen, last_seen) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      k.key, p.name ?? null, k.url, p.headline ?? null, p.location ?? null, degree, mutual, p.memberId ?? null, p.current ?? null, now, now);
  } else {
    q(db, `UPDATE people SET last_seen = ?, name = coalesce(?, name), headline = coalesce(?, headline), location = coalesce(?, location),
      degree = coalesce(?, degree), mutual = coalesce(?, mutual), member_id = coalesce(?, member_id), current_role = coalesce(?, current_role) WHERE person_key = ?`).run(
      now, p.name ?? null, p.headline ?? null, p.location ?? null, degree, mutual, p.memberId ?? null, p.current ?? null, k.key);
  }
  if (login) seenBy(login, k.key, p, now);
  q(db, `INSERT INTO people_links (person_key, company_key, source, keyword, rank, seen_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(person_key, company_key) DO UPDATE SET seen_at = excluded.seen_at`).run(k.key, companyKey, source, keyword ?? null, rank ?? null, now);
  return { key: k.key, isNew: !old };
}

export function logRun(companyKey, r) {
  db.prepare(`INSERT OR REPLACE INTO people_runs (company_key, at, members, visible, hidden, keywords, pages, error, login) VALUES (?,?,?,?,?,?,?,?,?)`).run(
    companyKey, new Date().toISOString(), r.members ?? null, r.visible ?? 0, r.hidden ?? 0, JSON.stringify(r.keywords ?? []), r.pages ?? 0, r.error ?? null, logins.must(r.login, 'a People tab reading'));
}

export const runs = () => new Map(db.prepare('SELECT * FROM people_runs').all().map((r) => [r.company_key, r]));

export function setStatus(key, status, note) {
  if (status != null && !STATUSES.includes(status)) throw new Error('unknown status ' + status);
  db.prepare(`UPDATE people SET status = coalesce(?, status), status_at = CASE WHEN ? IS NOT NULL THEN ? ELSE status_at END, note = coalesce(?, note) WHERE person_key = ?`).run(
    status ?? null, status ?? null, new Date().toISOString(), note ?? null, key);
  return db.prepare('SELECT person_key, status, status_at, note FROM people WHERE person_key = ?').get(key);
}

const workedBy = (as) => new Map(as.db.prepare('SELECT company_key, login FROM accounts WHERE login IS NOT NULL').all().map((r) => [r.company_key, r.login]));
/** companies whose People tab is still to read: relevant ones (tier target/secondary), best score first */
/** login: only companies it works, or that nobody works yet */
export async function toVisit(cfg = {}, limit = 10, login = null) {
  const cs = await fresh('company-store.js');
  const tiers = cfg.tiers ?? ['target', 'secondary'];
  const done = runs();
  const retryAfter = Date.now() - (cfg.retryFailedAfterHours ?? 12) * 3600000;
  const { inTargetRegions } = await fresh('regions.js');
  // Phase D (docs/design/account-coverage.md §6): Focus accounts first — unread ones, and read ones still missing a
  // decision-maker or a champion (revisited with role words aimed at the empty slot, a few times at most)
  const focus = cfg.focus?.first === false ? [] : await focusToVisit(cfg, done, retryAfter);
  const fk = new Set(focus.map((c) => c.company_key));
  const rest = (await cs.allCompanies({ minScore: cfg.companyMinScore }))
    .filter((c) => !fk.has(c.company_key) && tiers.includes(c.tier) && /\/company\//.test(c.linkedin_url ?? ''))
    .filter((c) => !cfg.regions?.length || inTargetRegions(c, cfg.regions))
    .filter((c) => {
      const r = done.get(c.company_key);
      return !r || (r.error && new Date(r.at).getTime() < retryAfter && !/not found|no people tab/i.test(r.error));
    });
  // then Watch accounts by rank (the allocator's second tier needs someone known there), then the usual order
  try {
    const meta = (await fresh('accounts/store.js')).all();
    const w = (c) => (meta.get(c.company_key)?.tier === 'watch' ? meta.get(c.company_key).rank ?? 9999 : Infinity);
    rest.sort((a, b) => (w(a) === w(b) ? 0 : w(a) - w(b)));
  } catch {}
  const works = login ? workedBy(await fresh('accounts/store.js')) : null;
  return [...focus, ...rest].filter((c) => !works || [login, undefined].includes(works.get(c.company_key))).slice(0, limit);
}

/** Phase D, free: people seen on a Focus account's People tab earlier but not kept (the old keep limit of 5) are
 *  re-classified and added, empty slots first, up to the Focus keep limit. No LinkedIn pages. Returns the count added. */
export async function fillFocusFromSeen(focusKeys, cfg = {}) {
  const { classifyPerson, FIT_ORDER } = await fresh('people-classify.js');
  const cs = await fresh('company-store.js');
  const byKey = await cs.companiesByKey();
  const max = cfg.focus?.maxPerCompany ?? 15;
  let added = 0;
  for (const co of focusKeys) {
    const c = byKey.get(co);
    if (!c) continue;
    const linked = db.prepare('SELECT l.person_key, p.headline, p.current_role, p.name FROM people_links l JOIN people p USING (person_key) WHERE l.company_key = ?').all(co);
    if (linked.length >= max) continue;
    const have = new Set(linked.map((x) => x.person_key));
    const fits = new Set(linked.map((x) => classifyPerson(x, c).fit));
    const cands = db.prepare('SELECT * FROM seen_cards WHERE company_key = ?').all(co)
      .filter((s) => !have.has(s.person_key) && s.name && !/^linkedin member$/i.test(s.name))
      .map((s) => ({ s, cl: classifyPerson(s, c) }))
      .filter((x) => x.cl.score >= (cfg.minPersonScore ?? 20) && x.cl.fit !== 'Low priority')
      // a slot nobody fills yet comes first, then the usual fit order and score
      .sort((a, b) => Number(fits.has(a.cl.fit)) - Number(fits.has(b.cl.fit)) || FIT_ORDER.indexOf(a.cl.fit) - FIT_ORDER.indexOf(b.cl.fit) || b.cl.score - a.cl.score)
      .slice(0, max - linked.length);
    for (const { s } of cands) {
      const r = savePerson({ url: `https://www.linkedin.com/${s.person_key}/`, name: s.name, headline: s.headline, location: s.location, degree: s.degree, mutual: s.mutual, memberId: s.member_id, login: logins.FIRST }, co, 'people-tab', null, null);
      if (r) added++;
    }
  }
  return added;
}

const nameKey = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
/** names from config/named-targets.json for this account that are not in the people list and were not searched recently */
export function namedMissing(key, people = [], as = null) {
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(path.join(root, 'config', 'named-targets.json'), 'utf8'));
  } catch {
    return [];
  }
  const list = cfg.accounts?.[key] ?? [];
  if (!list.length) return [];
  const have = people.map((p) => nameKey(p.name));
  const since = Date.now() - (cfg.retryDays ?? 45) * 86400000;
  let tried = [];
  try {
    tried = as.events(key, 300).filter((e) => e.kind === 'named-search' && new Date(e.at).getTime() > since).map((e) => nameKey(e.detail));
  } catch {}
  const out = [];
  for (const t of [...list].sort((x, y) => (x.slot === 'CH' ? 0 : 1) - (y.slot === 'CH' ? 0 : 1))) {
    const k = nameKey(t.name).split(' ');
    const first = k[0];
    const last = k[k.length - 1];
    if (have.some((h) => h.includes(first) && h.includes(last))) continue;
    if (tried.some((x) => x.includes(first) && x.includes(last))) continue;
    out.push(t);
    if (out.length >= (cfg.perAccount?.[key] ?? cfg.maxPerPass ?? 2)) break;
  }
  return out;
}

/** Focus accounts that need a People-tab visit, best rank first, each with focusPass = { missing: ['DM','CH'], revisit } */
export async function focusToVisit(cfg = {}, done = runs(), retryAfter = Date.now() - 12 * 3600000) {
  const F = cfg.focus ?? {};
  let rows;
  let meta;
  let asM = null;
  try {
    const [ladder, as] = await Promise.all([fresh('accounts/ladder.js'), fresh('accounts/store.js')]);
    asM = as;
    rows = (await ladder.compute({ include: 'focus' })).accounts;
    meta = as.all();
  } catch {
    return []; // accounts not set up: plain order
  }
  const cs = await fresh('company-store.js');
  const byKey = await cs.companiesByKey();
  const out = [];
  for (const a of [...rows].sort((x, y) => (x.rank ?? 9999) - (y.rank ?? 9999))) {
    const m = meta.get(a.company_key) ?? {};
    if (['paused', 'disqualified'].includes(m.status)) continue;
    const c = byKey.get(a.company_key);
    const company = c ?? { company_key: a.company_key, name: a.name, linkedin_url: a.linkedin_url, tier: a.tier_label, score: a.score, employees_on_linkedin: null };
    if (!/\/company\//.test(company.linkedin_url ?? '')) continue;
    const r = done.get(a.company_key);
    if (r?.error && /not found|no people tab/i.test(r.error)) continue;
    if (r?.error && new Date(r.at).getTime() >= retryAfter) continue;
    const missing = ['DM', 'CH'].filter((k) => !a.slots[k]);
    const named = namedMissing(a.company_key, a.people, asM);
    if (!r || r.error) {
      out.push({ ...company, focusPass: { missing: ['DM', 'CH'], revisit: false, rank: a.rank, named } });
      continue;
    }
    // people named in the research who are not in our list yet get one search each, even when both slots are filled
    if (named.length && !(r.members != null && (r.visible ?? 0) + (r.hidden ?? 0) >= r.members)) {
      out.push({ ...company, focusPass: { missing, revisit: true, rank: a.rank, named, namedOnly: !missing.length } });
      continue;
    }
    if (!missing.length) continue;
    // a small company whose whole People tab was already read: searching it again finds nobody new
    if (r.members != null && (r.visible ?? 0) + (r.hidden ?? 0) >= r.members) continue;
    const passes = m.people_passes ?? 0;
    const last = m.people_pass_at ? new Date(m.people_pass_at).getTime() : 0; // the first Focus pass goes at once
    if (passes >= (F.maxPasses ?? 3) || Date.now() - last < (F.revisitDays ?? 14) * 86400000) continue;
    out.push({ ...company, focusPass: { missing, revisit: true, rank: a.rank } });
  }
  return out;
}

/** every person, with their company (or companies) and classification; rank = position within the company.
 *  Memoized on the people data and the company map: the result is shared, copy before changing. */
export async function allPeople(companiesByKey) {
  if (!companiesByKey) {
    const cs = await fresh('company-store.js');
    companiesByKey = await cs.companiesByKey();
  }
  const tag = tagOf(companiesByKey);
  if (!tag) return buildAllPeople(companiesByKey);
  return memo('allPeople', `${codeStamp()}|${version(db)}|${tag}`, () => buildAllPeople(companiesByKey));
}
async function buildAllPeople(companiesByKey) {
  const { classifyPerson, FIT_ORDER } = await fresh('people-classify.js');
  const links = db.prepare('SELECT * FROM people_links').all();
  const byPerson = new Map();
  for (const l of links) {
    if (!byPerson.has(l.person_key)) byPerson.set(l.person_key, []);
    byPerson.get(l.person_key).push(l);
  }
  const rows = [];
  const all = db.prepare('SELECT * FROM people').all();
  const cq = connectStates();
  const linked = inv.connections(db);
  const answer = inv.answers(db); // the one answer per invitation; `closed` alone does not say they declined
  // names already found on LinkedIn per company, so a website entry for the same person is not shown twice
  const onLinkedIn = new Set();
  for (const p of all) if (p.person_key.startsWith('in/')) for (const l of byPerson.get(p.person_key) ?? []) onLinkedIn.add(`${l.company_key}|${(p.name ?? '').toLowerCase()}`);
  for (const p of all) {
    const ls = byPerson.get(p.person_key) ?? [];
    for (const l of ls.length ? ls : [{ company_key: null }]) {
      if (l.source === 'website' && onLinkedIn.has(`${l.company_key}|${(p.name ?? '').toLowerCase()}`)) continue;
      const c = companiesByKey.get(l.company_key) ?? {};
      const cl = classifyPerson(p, c);
      rows.push({
        ...p,
        ...cl,
        company_key: l.company_key,
        company_name: c.name ?? l.company_key,
        company_url: c.linkedin_url ?? null,
        company_website: c.website ?? null,
        company_tier: c.tier ?? null,
        company_score: c.score ?? null,
        company_type: c.type_label ?? null,
        company_audience: c.audience ?? null,
        company_hq: c.hq ?? c.location ?? null,
        company_size: c.size ?? null,
        source: l.source === 'website' ? 'website' : 'linkedin',
        message_url: messageUrl(p),
        connected_to: [...(linked.get(p.person_key) ?? [])].sort(), // the logins connected to them
        connect: cq.get(p.person_key) ? { state: cq.get(p.person_key).state, answer: answer.get(p.person_key)?.state ?? null, at: cq.get(p.person_key).done_at ?? cq.get(p.person_key).requested_at, error: cq.get(p.person_key).error } : null,
        found_by: l.source === 'website' ? 'company website (team/about page)' : l.keyword ? `LinkedIn employee search “${l.keyword}”` : 'LinkedIn People tab',
        // overall priority: the person's outreach score, nudged by how relevant their company is
        priority: Math.round(cl.score * 0.8 + (c.score ?? 50) * 0.2),
      });
    }
  }
  // rank within each company: best fit first, then score
  const byCo = new Map();
  for (const r of rows) {
    if (!byCo.has(r.company_key)) byCo.set(r.company_key, []);
    byCo.get(r.company_key).push(r);
  }
  for (const list of byCo.values()) {
    list.sort((a, b) => FIT_ORDER.indexOf(a.fit) - FIT_ORDER.indexOf(b.fit) || b.score - a.score);
    list.forEach((r, i) => ((r.rank_in_company = i + 1), (r.company_people = list.length)));
  }
  return rows.sort((a, b) => b.priority - a.priority);
}

/** small per-company summary for the company explorer: counts + top people */
export function summaryByCompany(people) {
  const m = new Map();
  for (const p of people) {
    if (!p.company_key) continue;
    const s = m.get(p.company_key) ?? { total: 0, decision: 0, champion: 0, contacted: 0, shortlist: 0, top: [] };
    s.total++;
    if (p.fit === 'Decision-maker') s.decision++;
    if (p.fit === 'Champion') s.champion++;
    if (p.status === 'shortlist') s.shortlist++;
    if (['contacted', 'replied', 'meeting'].includes(p.status)) s.contacted++;
    m.set(p.company_key, s);
  }
  return m;
}

/** keep only the best `max` people per company (by outreach fit); people you gave a status or a note stay */
export async function prune(max = 5) {
  // Focus accounts keep more people (config people-searches.json focus.maxPerCompany, default 15)
  let focusKeys = new Set();
  let focusMax = 15;
  try {
    const as = await fresh('accounts/store.js');
    focusKeys = new Set([...as.all().values()].filter((m) => m.tier === 'focus').map((m) => m.company_key));
    focusMax = JSON.parse(readFileSync(path.join(root, 'config', 'people-searches.json'), 'utf8')).focus?.maxPerCompany ?? 15;
  } catch {}
  const list = await allPeople();
  const byCo = new Map();
  for (const p of list) {
    if (!p.company_key) continue;
    if (!byCo.has(p.company_key)) byCo.set(p.company_key, []);
    byCo.get(p.company_key).push(p);
  }
  let removed = 0;
  tx(db, () => {
  for (const [co, ps] of byCo) {
    ps.sort((a, b) => a.rank_in_company - b.rank_in_company);
    for (const p of ps.slice(focusKeys.has(co) ? Math.max(max, focusMax) : max)) {
      if ((p.status && p.status !== 'new') || p.note || p.connect) continue;
      db.prepare('DELETE FROM people_links WHERE person_key = ? AND company_key = ?').run(p.person_key, co);
      removed++;
    }
  }
  // people with no company left go, unless an invitation, the outreach desk, an owner or a login's own connections, Sent
  // page or conversations refer to them. A distance alone does not keep anyone: every card that is seen has one.
  // (daily-fill picks and Sent-page finds have no company link; deleting them orphaned their invitations)
  const keep = ['SELECT person_key FROM connect_queue'];
  keep.push('SELECT slug FROM login_connections', 'SELECT person_key FROM person_owner', 'SELECT person_key FROM person_login WHERE connected = 1 OR invited_at IS NOT NULL OR talk_at IS NOT NULL');
  if (db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'outreach'`).get()) keep.push('SELECT person_key FROM outreach');
  db.exec(`DELETE FROM people WHERE person_key NOT IN (SELECT person_key FROM people_links) AND person_key NOT IN (${keep.join(' UNION ')})`);
  });
  return removed;
}

export function progress() {
  const r = db.prepare('SELECT count(*) n, sum(error IS NULL) ok, sum(members) members, sum(visible) visible, sum(hidden) hidden FROM people_runs').get();
  const n = db.prepare('SELECT count(*) n FROM people').get().n;
  return { companiesRead: r.ok ?? 0, companiesFailed: (r.n ?? 0) - (r.ok ?? 0), peopleStored: n, membersOnLinkedIn: r.members ?? 0, hiddenMembers: r.hidden ?? 0 };
}

const COLS = ['priority', 'fit', 'name', 'title', 'standing', 'seniority_label', 'function_label', 'angle', 'company_name', 'company_tier', 'company_type', 'company_hq', 'company_size', 'company_website', 'company_url', 'profile_url', 'headline', 'location', 'degree', 'mutual', 'rank_in_company', 'company_people', 'status', 'note', 'found_by', 'first_seen'];
export function toCsv(list) {
  const cell = (v) => (v == null || v === '' ? '' : `"${String(Array.isArray(v) ? v.join('; ') : v).replace(/"/g, '""')}"`);
  return '﻿' + [COLS.join(','), ...list.map((c) => COLS.map((k) => cell(c[k])).join(','))].join('\r\n') + '\r\n';
}

export async function exportPeople() {
  // skip the rewrite when neither the people nor the companies moved since the last export (state outlives hot reloads)
  const cs = await fresh('company-store.js');
  const sig = `${version(db)}|${tagOf(await cs.companiesByKey())}`;
  if (state.exportedPeople?.sig === sig && existsSync(path.join(root, 'data', 'people.json'))) return state.exportedPeople.out;
  const out = await exportPeople1();
  state.exportedPeople = { sig, out };
  return out;
}
async function exportPeople1() {
  const list = await allPeople();
  const file = path.join(root, 'data', 'people.json');
  writeFileSync(file + '.tmp', JSON.stringify({ generated_at: new Date().toISOString(), count: list.length, people: list }, null, 2));
  renameSync(file + '.tmp', file);
  writeFileSync(path.join(root, 'data', 'people.csv'), toCsv(list));
  return { file, count: list.length };
}
