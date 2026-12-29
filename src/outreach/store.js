// Outreach desk store (docs/design/outreach-desk.md), in data/people.db next to connect_queue.
//   outreach         one row per contact: stage, messages sent (step), when the next one is due, snooze, note
//   outreach_events  append-only log: entered / sent / replied / meeting / client / closed / note / snoozed,
//                    with channel (linkedin now, email later), step, template, variant and the text sent
// Local only: sync() reads what invite-tracker / network-inventory already stored and never opens LinkedIn.
// Nothing here sends a message; "sent" is recorded when you say you sent it.
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import { tx } from '../db.js';
import * as logins from '../logins.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
export const config = () => JSON.parse(readFileSync(path.join(root, 'config', 'outreach.json'), 'utf8'));

export const slugOf = (companyKey) => String(companyKey).replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-');
const readData = (...rel) => {
  try {
    return JSON.parse(readFileSync(path.join(root, 'data', ...rel), 'utf8'));
  } catch {
    return null;
  }
};
/** question templates the owner approved: { fingerprint of the wording: { at, by } } (data/copy-approvals.json) */
export const templateApprovals = () => readData('copy-approvals.json') ?? {};
/** what the rules need to know about an account's list: does the file exist, and which names were rejected or never checked */
export function listFacts(copy) {
  const slug = copy?.company_key ? slugOf(copy.company_key) : null;
  const gap = slug ? readData('assets', `${slug}.gap.json`) : null;
  return { assetExists: !!copy?.asset?.file && existsSync(path.join(root, copy.asset.file)), gapNames: (gap?.candidates ?? []).map((c) => c.name) };
}

/** written copy for an account (data/copy/<slug>.json), or null; read fresh so edits show on the next load */
export function accountCopy(companyKey) {
  if (!companyKey) return null;
  const f = path.join(root, 'data', 'copy', slugOf(companyKey) + '.json');
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

const { checkText, fingerprint } = await fresh('outreach/rules.js');
const ps = await fresh('people-store.js');
const db = ps.db;
db.exec(`
CREATE TABLE IF NOT EXISTS outreach (
  person_key TEXT PRIMARY KEY,
  stage TEXT NOT NULL,              -- to_message · waiting · replied · meeting · client · closed
  stage_at TEXT, entered_at TEXT,
  entered_via TEXT,                 -- accepted · unconfirmed (left Sent, not seen in Connections yet) · connection · manual
  step INTEGER DEFAULT 0,           -- messages sent so far
  last_sent_at TEXT, next_due_at TEXT,
  snoozed_until TEXT, closed_reason TEXT, note TEXT,
  variant_pick INTEGER              -- wording chosen with "Other wording" for the next message
);
CREATE TABLE IF NOT EXISTS outreach_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_key TEXT, at TEXT, kind TEXT, channel TEXT, step INTEGER, template TEXT, variant INTEGER, text TEXT
);
CREATE INDEX IF NOT EXISTS outreach_events_person ON outreach_events (person_key, at);
CREATE TABLE IF NOT EXISTS outreach_suppress (
  person_key TEXT PRIMARY KEY, company_key TEXT, scope TEXT,   -- person · company
  reason TEXT, at TEXT
);
`);
db.exec(`
-- where a contact stands on each channel. LinkedIn is the only channel in use; its row mirrors the outreach row.
CREATE TABLE IF NOT EXISTS outreach_channel (
  person_key TEXT, channel TEXT, cycle INTEGER DEFAULT 1, step INTEGER DEFAULT 0,
  state TEXT,                       -- due · pasted · waiting · replied · closed
  last_sent_at TEXT, next_due_at TEXT,
  pasted_at TEXT, draft_ref TEXT,   -- the message put in the chat box and not yet seen as sent (JSON)
  PRIMARY KEY (person_key, channel)
);
CREATE TABLE IF NOT EXISTS outreach_settings (k TEXT PRIMARY KEY, v TEXT);
-- "talk to X instead": a name to find, shown on the desk until it is dealt with
CREATE TABLE IF NOT EXISTS outreach_referrals (id INTEGER PRIMARY KEY, person_key TEXT, account_key TEXT, name TEXT, at TEXT, done_at TEXT);
`);
// later additions, each guarded so an existing database upgrades in place
for (const sql of [
  `ALTER TABLE outreach_events ADD COLUMN reason TEXT`,       // why the message was written (the signal and the facts it uses)
  `ALTER TABLE outreach_events ADD COLUMN reply_class TEXT`,  // interested · not_now · wrong_person · do_not_contact · out_of_office · referral; null = not classified yet
  `ALTER TABLE outreach ADD COLUMN revisit_at TEXT`,          // a "not now" or a silent contact comes back on this date
  `ALTER TABLE outreach ADD COLUMN cycle INTEGER DEFAULT 1`,  // one round of messages; a new one starts after the rest
  `ALTER TABLE outreach ADD COLUMN touches INTEGER DEFAULT 0`, // messages in this round, all channels, by hand included
  `ALTER TABLE outreach ADD COLUMN reply_open INTEGER DEFAULT 0`, // 1 = a reply waits for the owner to classify it
  `ALTER TABLE outreach ADD COLUMN hold_code TEXT`,           // the hold in force, since when, and the days held before it
  `ALTER TABLE outreach ADD COLUMN hold_since TEXT`,
  `ALTER TABLE outreach ADD COLUMN hold_days REAL DEFAULT 0`,
  `ALTER TABLE outreach ADD COLUMN hold_last TEXT`,           // the last hold there was, kept after it ends
  ...['cycle INTEGER', 'touch INTEGER', 'source TEXT', 'occurred_at TEXT', 'occurred_precision TEXT', 'observed_at TEXT', 'confidence TEXT', 'message_id TEXT',
    'fingerprint TEXT', 'opening TEXT', 'signal_type TEXT', 'signal_ref TEXT', 'account_key TEXT', 'tier TEXT', 'role TEXT', 'hold_reason TEXT', 'days_held REAL'].map((c) => `ALTER TABLE outreach_events ADD COLUMN ${c}`),
  `ALTER TABLE outreach_events ADD COLUMN login TEXT`,        // the login that pasted, sent or was answered; may be empty for the owner's own notes
  `ALTER TABLE outreach_channel ADD COLUMN login TEXT`,       // the login whose chat box holds the pasted message
  `ALTER TABLE outreach_suppress ADD COLUMN email TEXT`,
  `ALTER TABLE outreach_suppress ADD COLUMN name_company TEXT`, // the same person under another profile key
  `ALTER TABLE outreach_suppress ADD COLUMN origin TEXT`,       // reply · owner
]) {
  try { db.exec(sql); } catch { /* column already there */ }
}

// the people table's employer line, read while a profile was open anyway (docs/outreach/copy-engine-plan.md 4.3)
const noteOf = (key, k) => {
  try {
    return db.prepare('SELECT v FROM person_notes WHERE person_key = ? AND k = ?').get(key, k)?.v ?? null;
  } catch {
    return null; // nothing read yet
  }
};

/** contacts who are the owner's own network, not event companies: invited from the network lane, or at no account we hold */
let accountKeys = { at: 0, set: new Set() };
async function loadAccountKeys() {
  const [as, cs] = await Promise.all([fresh('accounts/store.js'), fresh('company-store.js')]);
  accountKeys = { at: Date.now(), set: new Set([...as.db.prepare('SELECT company_key FROM accounts').all(), ...cs.db.prepare('SELECT company_key FROM companies').all()].map((r) => r.company_key)) };
}
await loadAccountKeys().catch(() => {});
function audienceOf(key) {
  const q = db.prepare('SELECT scope, company_key FROM connect_queue WHERE person_key = ?').get(key);
  if (!accountKeys.set.size) return 'events'; // accounts not available: do not hide anyone
  const at = [q?.company_key, ...db.prepare('SELECT company_key FROM people_links WHERE person_key = ?').all(key).map((r) => r.company_key)].filter(Boolean);
  return at.some((k) => accountKeys.set.has(k)) && q?.scope !== 'network' ? 'events' : 'network';
}

export const STAGES = ['to_message', 'waiting', 'replied', 'meeting', 'client', 'closed'];
const now = () => new Date().toISOString();

/** date + n business days (Mon–Fri), same time of day */
export function addBusinessDays(d, n) {
  const t = new Date(d);
  let left = n;
  while (left > 0) {
    t.setDate(t.getDate() + 1);
    if (t.getDay() !== 0 && t.getDay() !== 6) left--;
  }
  return t;
}

const EVENT_COLS = ['person_key', 'at', 'kind', 'channel', 'step', 'template', 'variant', 'text', 'reason', 'reply_class', 'cycle', 'touch', 'source', 'occurred_at', 'occurred_precision', 'observed_at',
  'confidence', 'message_id', 'fingerprint', 'opening', 'signal_type', 'signal_ref', 'account_key', 'tier', 'role', 'hold_reason', 'days_held', 'login'];
const ACTS = ['pasted', 'sent', 'replied']; // what happens in one login's LinkedIn
/** the login an act on this person belongs to: the one passed, else the login that holds them, else this process's */
const actor = (key, login = null) => logins.must(login ?? holderOf(key) ?? acting(), 'a message');
/** one line in the log. `at` is when it was written down; occurred_at is when it happened, as far as we know */
function event(key, kind, extra = {}) {
  const t = now();
  const e = { channel: 'linkedin', source: 'click', occurred_at: t, occurred_precision: 'time', observed_at: t, ...extra, person_key: key, at: t, kind };
  e.login = ACTS.includes(kind) ? actor(key, e.login) : e.login ?? logins.current();
  e.cycle ??= db.prepare('SELECT cycle FROM outreach WHERE person_key = ?').get(key)?.cycle ?? 1;
  db.prepare(`INSERT INTO outreach_events (${EVENT_COLS.join(', ')}) VALUES (${EVENT_COLS.map(() => '?').join(',')})`).run(...EVENT_COLS.map((c) => e[c] ?? null));
}

/** settings the owner changes on the page (away until) */
export const getSetting = (k) => JSON.parse(db.prepare('SELECT v FROM outreach_settings WHERE k = ?').get(k)?.v ?? 'null');
const setSetting = (k, v) => db.prepare('INSERT INTO outreach_settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));

const DAYMS = 86400000;
const nameKey = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** "do not contact", matched by person, by email address when one is known, or by the same name at the same company */
function suppressed(key, email = null) {
  const direct = db.prepare('SELECT * FROM outreach_suppress WHERE person_key = ?').get(key);
  if (direct) return direct;
  if (email) {
    const e = db.prepare('SELECT * FROM outreach_suppress WHERE lower(email) = lower(?)').get(email);
    if (e) return e;
  }
  const rows = db.prepare('SELECT * FROM outreach_suppress WHERE name_company IS NOT NULL').all();
  if (!rows.length) return null;
  const name = nameKey(db.prepare('SELECT name FROM people WHERE person_key = ?').get(key)?.name);
  if (!name) return null;
  const mine = new Set(db.prepare('SELECT company_key FROM people_links WHERE person_key = ?').all(key).map((r) => `${name}|${r.company_key}`));
  return rows.find((r) => mine.has(r.name_company)) ?? null;
}

/** the LinkedIn channel row follows the person's row; a message waiting in the chat box stays on it until it is settled */
function mirrorChannels() {
  db.exec(`INSERT INTO outreach_channel (person_key, channel, cycle, step, state, last_sent_at, next_due_at)
    SELECT person_key, 'linkedin', cycle, step, CASE stage WHEN 'to_message' THEN 'due' WHEN 'waiting' THEN 'waiting' WHEN 'closed' THEN 'closed' ELSE 'replied' END, last_sent_at, next_due_at FROM outreach WHERE true
    ON CONFLICT(person_key, channel) DO UPDATE SET cycle = excluded.cycle, step = excluded.step, last_sent_at = excluded.last_sent_at, next_due_at = excluded.next_due_at,
      state = CASE WHEN outreach_channel.pasted_at IS NOT NULL AND excluded.state = 'due' THEN 'pasted' ELSE excluded.state END`);
}
export const pasteOf = (key) => {
  const r = db.prepare(`SELECT pasted_at, draft_ref, login FROM outreach_channel WHERE person_key = ? AND channel = 'linkedin' AND pasted_at IS NOT NULL`).get(key);
  return r ? { ...JSON.parse(r.draft_ref ?? '{}'), at: r.pasted_at, login: r.login } : null;
};
const clearPaste = (key) => db.prepare(`UPDATE outreach_channel SET pasted_at = NULL, draft_ref = NULL, login = NULL WHERE person_key = ? AND channel = 'linkedin'`).run(key);

/** the last time this login's conversation list was read in full (src/tasks/read-conversations.js); null = never */
export const lastRead = (login = logins.must()) => db.prepare(`SELECT max(finished_at) t FROM conversation_reads WHERE complete = 1 AND mode = 'read' AND login = ?`).get(login).t ?? null;

/** who may contact each person: person_key -> { login, state, since, via } */
export const owners = () => new Map(db.prepare('SELECT * FROM person_owner').all().map((r) => [r.person_key, r]));
const holderOf = (key) => ps.owner.ownerOf(key)?.login ?? null;
const { acting } = await fresh('logins/state.js');
const camp = await fresh('campaigns/store.js');
const { guess } = await fresh('campaigns/labels.js');
const own = await fresh('campaigns/own.js');

/** Why now: the account's freshest dated signal (what happened, when, where it was read). null when it has none. */
async function freshestSignals() {
  const out = new Map();
  try {
    const [rs, { saying }] = await Promise.all([fresh('accounts/research.js'), fresh('accounts/quote.js')]);
    // a "Book your stand" button has no date of its own, so it is no reason to write today either
    // change.page is left out: mostly page furniture ("removed: StripeM-Inner"), and no reason to write to anyone
    for (const r of rs.db.prepare(`SELECT company_key, type, at, evidence, url FROM signals WHERE at IS NOT NULL AND type <> 'change.page'
      AND NOT (source = 'web' AND type IN ('urgency.selling', 'urgency.delegates')) ORDER BY at DESC`).all()) {
      if (!out.has(r.company_key)) out.set(r.company_key, { type: r.type, at: r.at, text: saying(r.type, r.evidence), url: r.url, age_days: Math.max(0, Math.round((Date.now() - new Date(r.at).getTime()) / DAYMS)) });
    }
  } catch { /* accounts store not available: no why-now lines */ }
  return out;
}

/** the reason a draft exists: where the words came from, the claims it rests on, and the signal behind the timing */
function reasonFor(draft, copy, signal) {
  if (!draft) return null;
  const parts = [draft.source === 'account copy' ? `written for ${copy?.name ?? 'this account'} (${draft.message_id})${draft.uses?.length ? `, claims ${draft.uses.join(' ')}` : ''}` : `question template ${draft.template}`];
  parts.push(signal ? `timing: ${signal.type} ${String(signal.at).slice(0, 10)} (${signal.age_days} days ago)` : 'timing: no dated signal');
  return parts.join(' · ');
}

/** a new round of messages for someone whose rest is over: first message again, with wording they have not had */
function newCycle(key, why) {
  db.prepare(`UPDATE outreach SET stage = 'to_message', stage_at = ?, entered_at = ?, step = 0, touches = 0, cycle = cycle + 1, closed_reason = NULL, revisit_at = NULL, next_due_at = NULL, snoozed_until = NULL, variant_pick = NULL, reply_open = 0 WHERE person_key = ?`).run(now(), now(), key);
  event(key, 'reopened', { text: why, source: 'system' });
}

/** pull new contacts in from connect_queue and the logins' connections and move contacts whose follow-up came due */
export function sync(cfg = config()) {
  return tx(db, () => syncBody(cfg));
}
function syncBody(cfg) {
  const c = cfg.cadence ?? {};
  const have = new Map(db.prepare('SELECT person_key, entered_via, stage, closed_reason FROM outreach').all().map((r) => [r.person_key, r]));
  const add = (key, via, at, login) => {
    const row = have.get(key);
    if (row) {
      if (row.entered_via === 'unconfirmed' && via !== 'unconfirmed') {
        db.prepare(`UPDATE outreach SET entered_via = 'accepted' WHERE person_key = ?`).run(key);
        event(key, 'confirmed', { source: 'system' });
        row.entered_via = 'accepted';
      }
      // closed because nothing showed they accepted, and now they are in your connections: a late acceptance
      if (via !== 'unconfirmed' && row.stage === 'closed' && ['invitation not accepted', 'not confirmed as a connection'].includes(row.closed_reason) && !suppressed(key)) {
        db.prepare(`UPDATE outreach SET stage = 'to_message', stage_at = ?, entered_at = ?, closed_reason = NULL WHERE person_key = ?`).run(now(), at ?? now(), key);
        event(key, 'reopened', { text: 'accepted after all', source: 'system' });
        row.stage = 'to_message';
      }
      return 0;
    }
    const p = db.prepare('SELECT status FROM people WHERE person_key = ?').get(key);
    if (!p || suppressed(key)) return 0; // asked not to be contacted: never enters the desk
    // follow what you already marked in the People page
    const st = p.status;
    const stage = st === 'contacted' ? 'waiting' : st === 'replied' ? 'replied' : st === 'meeting' ? 'meeting' : st === 'skip' || st === 'not now' ? 'closed' : 'to_message';
    db.prepare(`INSERT INTO outreach (person_key, stage, stage_at, entered_at, entered_via, step, closed_reason) VALUES (?,?,?,?,?,?,?)`).run(
      key, stage, now(), at ?? now(), via, stage === 'to_message' ? 0 : 1, stage === 'closed' ? st : null);
    have.set(key, { entered_via: via, stage, closed_reason: null });
    event(key, 'entered', { text: via, source: 'system' });
    if (login) ps.owner.claim(key, login, via); // the login they are connected to writes to them; an earlier holder stays
    return 1;
  };
  let added = 0;
  // the one answer per invitation (src/control/invitations.js): the same one the ladder and every rate use
  const answers = ps.inv.answers(db);
  const since = new Date(Date.now() - (c.unconfirmedWithinDays ?? 14) * DAYMS).toISOString();
  for (const [key, a] of answers) {
    if (a.row.state === 'connected') continue; // connected before any invitation: handled with your other connections below
    if (a.state === 'connected') added += add(key, 'accepted', a.row.accepted_at, a.row.login);
    else if (a.state === 'unknown' && c.includeUnconfirmed !== false && a.row.closed_at >= since) added += add(key, 'unconfirmed', a.row.closed_at, a.row.login);
  }
  if (c.existingConnections !== false) {
    // a login's existing connections who work at a stored events company
    const linked = ps.inv.connections(db);
    for (const r of db.prepare('SELECT p.person_key FROM people p WHERE EXISTS (SELECT 1 FROM people_links l WHERE l.person_key = p.person_key)').all()) if (linked.has(r.person_key)) added += add(r.person_key, 'connection', null, [...linked.get(r.person_key)].sort()[0]);
  }
  // proven not accepted, or not known yet: off the desk, back on acceptance. Only once the owner has seen the counts and
  // switched includeUnconfirmed off; until then the gate holds them and they stay folded away
  if (c.includeUnconfirmed === false) for (const r of db.prepare(`SELECT person_key, entered_via FROM outreach WHERE stage = 'to_message' AND step = 0`).all()) {
    const s = answers.get(r.person_key)?.state;
    const why = s === 'gone' ? 'invitation not accepted' : r.entered_via === 'unconfirmed' && s !== 'connected' ? 'not confirmed as a connection' : null;
    if (!why) continue;
    db.prepare(`UPDATE outreach SET stage = 'closed', stage_at = ?, closed_reason = ? WHERE person_key = ?`).run(now(), why, r.person_key);
    event(r.person_key, 'closed', { text: why, source: 'system' });
  }
  // put in the chat box but never seen as sent: due again after a few business days
  for (const r of db.prepare(`SELECT person_key, pasted_at FROM outreach_channel WHERE channel = 'linkedin' AND pasted_at IS NOT NULL`).all()) {
    if (addBusinessDays(new Date(r.pasted_at), c.pastedBackAfterBusinessDays ?? 3) > new Date()) continue;
    clearPaste(r.person_key);
    event(r.person_key, 'paste_dropped', { text: 'pasted, but not seen as sent', source: 'system' });
  }
  // follow-ups that came due; sequences that ran out
  const steps = 1 + (c.followUpBusinessDays ?? [4, 5]).length;
  let due = 0;
  let closed = 0;
  for (const r of db.prepare(`SELECT * FROM outreach WHERE stage = 'waiting' AND next_due_at IS NOT NULL AND next_due_at <= ?`).all(now())) {
    if (r.step >= steps) {
      db.prepare(`UPDATE outreach SET stage = 'closed', stage_at = ?, closed_reason = 'no reply', next_due_at = NULL, revisit_at = ? WHERE person_key = ?`).run(now(), new Date(Date.now() + (c.restDays ?? 90) * DAYMS).toISOString(), r.person_key);
      event(r.person_key, 'closed', { text: 'no reply', source: 'system' });
      closed++;
    } else {
      db.prepare(`UPDATE outreach SET stage = 'to_message', stage_at = ? WHERE person_key = ?`).run(now(), r.person_key);
      due++;
    }
  }
  // the rest is over: a new round, from the first message
  for (const r of db.prepare(`SELECT person_key, closed_reason FROM outreach WHERE stage = 'closed' AND closed_reason IN ('no reply', 'not now') AND revisit_at IS NOT NULL AND revisit_at <= ?`).all(now()))
    if (!suppressed(r.person_key)) newCycle(r.person_key, `rest over (${r.closed_reason})`);
  // what the owner wrote themselves in a running conversation, as the conversation list shows it: part of the thread, and
  // the reason nothing is drafted while the last word is theirs
  for (const r of db.prepare(`SELECT o.person_key, o.step, c.login, c.snippet, c.last_at, c.precision, c.seen_at FROM outreach o JOIN login_conversations c USING (person_key)
    WHERE o.stage IN ('replied', 'meeting', 'client') AND c.last_by = 'me' AND coalesce(c.snippet, '') <> ''`).all()) {
    const had = db.prepare(`SELECT text, kind, at, occurred_at FROM outreach_events WHERE person_key = ? AND kind IN ('sent', 'answered', 'replied')`).all(r.person_key);
    const plain = (t) => String(t ?? '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase().slice(0, 60);
    // "You sent an attachment" is LinkedIn's line about a file. When we wrote around then, the file went with those words
    if (/^you (?:sent|shared) (?:an?|\d+) /i.test(r.snippet) && r.last_at && had.some((e) => e.kind !== 'replied' && Math.abs(new Date(e.occurred_at ?? e.at) - new Date(r.last_at)) < 3600000)) continue;
    if (had.some((e) => e.kind !== 'replied' && (plain(e.text) === plain(r.snippet) || (e.kind === 'answered' && r.last_at && e.occurred_at && Math.abs(new Date(e.occurred_at) - new Date(r.last_at)) < 120000))) || !had.some((e) => e.kind === 'replied' && e.at <= r.seen_at)) continue;
    event(r.person_key, 'answered', { login: r.login, step: r.step, text: r.snippet, source: 'detected', occurred_at: r.last_at ?? r.seen_at, occurred_precision: r.precision, observed_at: r.seen_at });
    const m = ownDraft(r.person_key, r.snippet, "kind = 'reply'");
    if (m) camp.usedMessage(m.id);
    camp.talkMoved(r.person_key, 'us', { at: r.last_at ?? r.seen_at });
    const paste = pasteOf(r.person_key); // it left the chat box, and the file with it
    if (paste?.file) camp.listWent(r.person_key, r.last_at ?? r.seen_at);
    if (paste) clearPaste(r.person_key);
  }
  mirrorChannels();
  return { added, due, closed };
}

/** how often each wording was sent (keeps the A/B split balanced) */
function usedVariants(channel = 'linkedin') {
  return new Map(db.prepare(`SELECT template, variant, count(*) n FROM outreach_events WHERE kind = 'sent' AND channel = ? GROUP BY 1, 2`).all(channel).map((r) => [`${r.template}:${r.variant}`, r.n]));
}

/** one signal per person, when the person did something themselves (src/accounts/personsignals.js) */
async function personSignals() {
  try {
    return await fresh('accounts/personsignals.js');
  } catch {
    return null;
  }
}

/** the next moment inside their working day, or null when now is fine or their place is unknown */
function sendAfter(rt, location) {
  const tz = rt.tzOf(location);
  if (!tz || rt.windowScore(tz, Date.now()) > 0) return null;
  const step = 1800000;
  let t = Math.ceil(Date.now() / step) * step;
  for (let i = 0; i < 48 * 5; i++, t += step) if (rt.windowScore(tz, t) > 0) return new Date(t).toISOString();
  return null;
}

/** every contact on the desk, with person + company context, the gate's answer and a draft of the next message.
 *  login: the login looking at it (left out: this process's, or the only one there is; with several and none chosen,
 *  everybody's). People another login holds come with `lock` and are never offered for writing. */
export async function list({ login = null } = {}) {
  const cfg = config();
  const synced = sync(cfg);
  await loadAccountKeys().catch(() => {});
  const [{ cleared }, { draft, roleOf, firstName }, people, { affiliation }, { gate, lock }, rt, psig] = await Promise.all([fresh('logins/state.js'),
    fresh('outreach/drafts.js'), ps.allPeople(), fresh('accounts/allocator.js'), fresh('outreach/gate.js'), fresh('recipient-time.js'), personSignals()]);
  const best = new Map();
  for (const p of people) if (!best.has(p.person_key) || (p.company_key && !best.get(p.person_key).company_key)) best.set(p.person_key, p);
  const used = usedVariants();
  const signals = await freshestSignals();
  const mySignals = psig ? psig.freshest() : new Map();
  const events = new Map();
  for (const e of db.prepare('SELECT * FROM outreach_events ORDER BY at').all()) {
    if (!events.has(e.person_key)) events.set(e.person_key, []);
    events.get(e.person_key).push(e);
  }
  const reasons = new Map(db.prepare('SELECT person_key, reason, source, done_at, login FROM connect_queue').all().map((r) => [r.person_key, r]));
  const answers = ps.inv.answers(db);
  const linked = ps.inv.connections(db);
  const owner = owners();
  const view = acting(login);
  const lockFacts = ps.owner.locker();
  const flags = ps.owner.flagsFor();
  const several = logins.ids().length > 1;
  const pastes = new Map(db.prepare(`SELECT person_key, pasted_at, draft_ref FROM outreach_channel WHERE channel = 'linkedin' AND pasted_at IS NOT NULL`).all().map((r) => [r.person_key, r.pasted_at]));
  const c = cfg.cadence ?? {};
  const firstH = c.firstWithinHours ?? 48;
  const t = Date.now();
  const rows = db.prepare('SELECT * FROM outreach').all().map((o) => {
    const p = best.get(o.person_key) ?? { person_key: o.person_key };
    const nextStep = o.step + 1;
    const snoozed = o.snoozed_until && o.snoozed_until > now();
    const dueAt = o.stage === 'to_message' && o.step === 0 ? o.next_due_at ?? new Date(new Date(o.entered_at).getTime() + firstH * 3600000).toISOString() : o.next_due_at;
    const cq = reasons.get(o.person_key);
    const acct = signals.get(p.company_key) ?? null;
    const own = mySignals.get(o.person_key) ?? null;
    const by = linked.get(o.person_key);
    // the login that writes to them: whoever holds them, else the one with the invitation or the connection
    const lf = lockFacts(o.person_key, null);
    const holder = lf.holder?.login ?? cq?.login ?? (by ? [...by].sort()[0] : null);
    const ans = answers.get(o.person_key);
    return {
      key: o.person_key,
      ...o,
      // what they did themselves comes first: it is at most two weeks old (a new job, 90 days), and closer to them than a page change
      why: own ?? acct,
      signal: own,
      revisit_due: false,
      snoozed: !!snoozed,
      pasted_at: pastes.get(o.person_key) ?? null,
      login: holder,
      holder: several && lf.holder ? { ...lf.holder, contested: !!lf.contested } : null,
      flags: (flags.get(o.person_key) ?? []).map((f) => ps.owner.flagText(f)),
      // connected to the login that would write; another login's connection does not let this one send
      connected: (ans?.state === 'connected' && ans.row.login === holder) || !!by?.has(holder),
      next_step: nextStep,
      due_at: dueAt,
      overdue: !!dueAt && new Date(dueAt).getTime() < t,
      draft: null, // filled in below, once everyone at the account is known
      audience: audienceOf(o.person_key),
      role: roleOf(p),
      person: {
        name: p.name, headline: p.headline, title: p.title, fit: p.fit, standing: p.standing, angle: p.angle, function: p.function, score: p.priority ?? p.score,
        company_key: p.company_key ?? null, company: p.company_name, company_type: p.company_type, company_tier: p.company_tier, company_url: p.company_url, company_website: p.company_website, location: p.location,
        profile_url: p.profile_url, status: p.status,
      },
      invited: cq ? { source: cq.source, reason: cq.reason, at: cq.done_at } : null,
      history: (events.get(o.person_key) ?? []).slice(-12),
    };
  });
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const copyCache = new Map();
  const copyFor = (row) => {
    const k = row.account?.key ?? row.person.company_key;
    if (!copyCache.has(k)) {
      const copy = accountCopy(k);
      copyCache.set(k, { key: k, copy, ...(copy?.version === 3 ? listFacts(copy) : {}) });
    }
    return copyCache.get(k);
  };

  // ---- what the gate needs to know about each account (docs/design/account-coverage.md §4)
  let capInfo = null;
  let capText = null;
  const opened = new Set();
  const shows = new Map();
  const paused = [];
  const turns = new Map(); // person -> why a colleague comes first
  const closed = new Map(); // account -> why nobody there is written to now
  const coBlocked = new Map(db.prepare(`SELECT company_key, reason FROM outreach_suppress WHERE scope = 'company'`).all().map((s) => [s.company_key, s.reason]));
  try {
    const r = await (await fresh('accounts/ladder.js')).compute({ include: 'all' });
    const acc = new Map();
    for (const a of r.accounts) {
      shows.set(a.company_key, a.next_event ?? null);
      for (const p of a.people) acc.set(p.person_key, { a, slot: p.slot });
    }
    const roleNow = db.prepare('SELECT current_role r FROM people WHERE person_key = ?');
    const byCo = new Map();
    for (const row of rows) {
      const x = acc.get(row.key);
      if (!x) continue;
      row.account = { key: x.a.company_key, name: x.a.name, tier: x.a.tier, where: x.a.where, campaign: x.a.campaign, deal: x.a.deal, email: x.a.email, turn: x.a.turn?.person?.person_key ?? null, next_event: x.a.next_event, hq: x.a.hq, size: x.a.size, stage: x.a.stage_label, owner: x.a.owner, slot: x.slot };
      // the Experience entry read from their profile settles it when there is one; the headline otherwise
      const at = noteOf(row.key, 'employer');
      // data/copy/<slug>.json `employers`: the organiser behind the show, so "at <organiser>" counts as working there
      const own = (copyFor(row).copy?.employers ?? []).map((e) => e.toLowerCase());
      const byOrganiser = own.some((e) => `${at ?? ''} ${row.person.headline ?? ''}`.toLowerCase().includes(e));
      const byProfile = byOrganiser ? 'match' : at ? affiliation({ title: at }, x.a) : null;
      const word = noteOf(row.key, 'works_here'); // the owner looked: 'yes' or 'no'
      row.affiliation = word === 'yes' ? 'match' : word === 'no' ? 'other' : byProfile === 'match' ? 'match' : at ? 'other' : affiliation({ title: row.person.headline ?? row.person.title }, x.a);
      // LinkedIn's own "Current: X at Y" line, kept from the search or People page, when the headline says nothing
      if (row.affiliation === 'unknown' && !at) {
        const cur = roleNow.get(row.key)?.r;
        if (cur && / at /i.test(cur)) row.affiliation = affiliation({ title: cur }, x.a);
      }
      if (at && byProfile !== 'match') row.employer_seen = at;
      if (!byCo.has(x.a.company_key)) byCo.set(x.a.company_key, []);
      byCo.get(x.a.company_key).push(row);
    }
    for (const a of r.accounts) {
      if (a.closed) closed.set(a.company_key, `${a.where.label}: ${a.where.text}`);
      else if (a.email?.side === 'email' && !['talking', 'waiting'].includes(a.turn?.state)) closed.set(a.company_key, `cold email writes to this company: ${a.email.why}`);
      else if (a.campaign && a.campaign.state !== 'running') closed.set(a.company_key, `the campaign "${a.campaign.name}" is paused`);
    }
    // one person at a time (accounts/turn.js): everybody else at the account waits
    const { whyWait } = await fresh('accounts/allocator.js');
    for (const a of r.accounts) for (const row of byCo.get(a.company_key) ?? []) {
      if (row.stage !== 'to_message' || row.pasted_at || !a.turn || a.turn.person?.person_key === row.key) continue;
      turns.set(row.key, a.turn.person ? whyWait(a.turn) : a.turn.why);
    }
    // an optional monthly cap: only a share of the Focus accounts is opened each calendar month (cadence.monthlyAccountCapPct)
    const focus = r.accounts.filter((a) => a.tier === 'focus').length;
    const pct = c.monthlyAccountCapPct ?? null;
    const cap = pct == null ? Infinity : Math.max(1, Math.round((focus * pct) / 100));
    const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString();
    for (const e of db.prepare(`SELECT person_key FROM outreach_events WHERE kind = 'sent' AND channel = 'linkedin' AND step = 1 AND at >= ?`).all(monthStart)) if (acc.get(e.person_key)) opened.add(acc.get(e.person_key).a.company_key);
    capInfo = { focus, pct, cap: pct == null ? null : cap, opened: opened.size };
    if (opened.size >= cap) capText = `monthly cap: ${opened.size} of ${focus} Focus accounts already opened this month (limit ${cap}, ${pct}%)`;
  } catch (e) {
    capInfo = null; // accounts not available: no hand-off rules
    if (process.env.OUTREACH_DEBUG) console.error(e);
  }

  // ---- the gate, for everyone who could be written to
  const reads = new Map(logins.ids().map((l) => [l, lastRead(l)]));
  const gaps = c.followUpBusinessDays ?? [4, 5];
  const freshRead = (l) => reads.get(l) && t - new Date(reads.get(l)).getTime() <= (c.replyCheckStaleHours ?? 36) * 3600000;
  for (const row of rows) {
    // the login looking at it, against the one that holds them; somebody two logins talk to is asked for the one that looks
    const seen = lockFacts(row.key, view ?? row.login);
    if (!seen.holder && row.login) seen.holder = { login: row.login, label: logins.labelOf(row.login), since: null, why: 'invited or connected' };
    row.lock = lock(seen);
    // looking as a login that has nothing to do with somebody another one holds: the page leaves them out
    row.elsewhere = row.lock?.code === 'other_login' && !!view && view !== row.login && !ps.owner.linkedLogins(row.key).includes(view);
    if (!['to_message', 'waiting'].includes(row.stage)) continue;
    const { copy } = copyFor(row);
    const sup = suppressed(row.key);
    const base = seen.contested ? seen : lockFacts(row.key, row.login);
    let g = gate({
      ...base, stale: null,
      blocked: sup ? sup.reason ?? 'asked not to be contacted' : row.account && coBlocked.has(row.account.key) ? coBlocked.get(row.account.key) ?? 'the company asked not to be contacted' : null,
      accountHold: copy?.hold ?? null,
      replied: !!row.reply_open,
      closed: row.account ? closed.get(row.account.key) ?? null : null,
      connected: row.connected,
      step: row.step, touches: row.touches ?? 0, readAt: reads.get(row.login) ?? null,
      event: copy?.event?.starts_on ? copy.event : row.account ? shows.get(row.account.key) : null, momentOk: !!copy?.moment_ok,
      capFull: capText && row.account && !opened.has(row.account.key) ? capText : null,
      employer: row.audience === 'events' && row.affiliation === 'other' ? (noteOf(row.key, 'works_here') === 'no' ? 'you said they do not work here' : row.employer_seen ? `their profile says they work at ${row.employer_seen}` : 'their headline names another employer') : row.audience === 'events' && row.stage === 'to_message' && row.affiliation === 'unknown' && copy?.version !== 3 ? `nothing read so far shows they work at ${row.account?.name ?? 'this company'}` : null,
      own: row.audience === 'network',
      turn: turns.get(row.key) ?? null,
    }, c);
    if (!g && several && row.stage === 'to_message') g = gate({ connected: true, step: 0, stale: ps.owner.linkedLogins(row.key, base.as ?? row.login).filter((l) => !freshRead(l)).map((l) => logins.labelOf(l)) }, c);
    row.confirm = g?.passable ? { code: g.code, text: g.text } : null;
    if (g?.passable) g = null;
    row.held_by = g?.code ?? null; // what holds it for the login that holds them, whoever is looking
    row.gate = row.lock ?? g;
    if (row.stage === 'to_message') row.hold = row.gate?.text ?? undefined;
    // a show window stops the clock: the follow-up's gap starts again on the day the window ends
    if (g?.code === 'show_window' && row.step > 0 && row.step <= gaps.length && (row.due_at ?? '') < g.until + 'T23') {
      const next = addBusinessDays(new Date(`${g.until}T09:00:00`), gaps[row.step - 1]).toISOString();
      db.prepare(`UPDATE outreach SET stage = 'waiting', stage_at = ?, next_due_at = ? WHERE person_key = ?`).run(now(), next, row.key);
      Object.assign(row, { stage: 'waiting', next_due_at: next, due_at: next, overdue: false, hold: undefined });
    }
  }
  // how long each first message has been held, and by what (the scorecard leaves held contacts out of "within two days")
  tx(db, () => {
    const up = db.prepare('UPDATE outreach SET hold_code = ?, hold_since = ?, hold_days = ?, hold_last = coalesce(?, hold_last) WHERE person_key = ?');
    for (const row of rows) {
      if (row.stage !== 'to_message' || row.step > 0) continue;
      const code = row.held_by ?? null;
      if (code === (row.hold_code ?? null)) continue;
      const days = (row.hold_days ?? 0) + (row.hold_code && row.hold_since ? (t - new Date(row.hold_since).getTime()) / DAYMS : 0);
      up.run(code, code ? now() : null, days, code, row.key);
      Object.assign(row, { hold_code: code, hold_days: days });
    }
  });

  // ---- the drafts, now that each person's role, turn and employer are known
  const approvals = templateApprovals();
  for (const row of rows) {
    if (row.stage !== 'to_message' || row.snoozed || row.audience === 'network' || row.affiliation === 'other' || row.lock) continue;
    const { key: k, copy, assetExists, gapNames } = copyFor(row);
    const p = best.get(row.key) ?? { person_key: row.key };
    const had = (events.get(row.key) ?? []).filter((e) => e.kind === 'sent');
    // written for this person (campaigns/writer.js): it comes before any older wording
    const mine = camp.messageFor(row.key, row.next_step, row.cycle ?? 1);
    if (mine) {
      row.draft = written(mine, cfg, copy);
      row.send_after = sendAfter(rt, row.person.location);
      continue;
    }
    const d = draft(row.account && p.company_key !== row.account.key ? { ...p, company_name: row.account.name } : p, row.next_step, cfg, {
      used, variant: row.variant_pick, turn: row.turn ?? 0, copy, assetExists, gapNames, approvals, signal: row.signal,
      sent: new Set(row.cycle > 1 ? had.map((e) => e.fingerprint).filter(Boolean) : []), // a second round never repeats a first message
      usedClaims: had.flatMap((e) => { try { return JSON.parse(e.reason ?? '{}').claims ?? []; } catch { return []; } }) });
    if (!d) {
      row.no_copy = row.cycle > 1 ? 'they have had every wording there is' : copy ? 'this account has copy, but none for their role' : 'no wording for this step';
      continue;
    }
    d.reason = reasonFor(d, copy, row.why);
    d.copy_slug = copy?.version === 3 ? slugOf(k) : null;
    d.ready = !d.checks.some((x) => x.level === 'bad');
    if (copy?.version === 3) {
      const claims = new Map((copy.claims ?? []).map((x) => [x.id, x]));
      d.claims = d.uses.map((u) => claims.get(u)).filter(Boolean).map((x) => ({ id: x.id, kind: x.kind, look_for: x.look_for, says: x.says, source: x.source, evidence: x.evidence, verified_at: x.verified_at ?? null, verified_by: x.verified_by ?? null, expires_on: x.expires_on ?? null, why_not: x.why_not ?? null }));
      if (copy.asset?.file) d.list = { n: copy.asset.n, top: copy.asset.top ?? [], rivals: copy.asset.rivals ?? [], built_at: copy.asset.built_at, slug: slugOf(k), exists: assetExists };
      if (copy.delivery?.text) d.delivery = copy.delivery.text;
      d.notes = copy.notes ?? [];
    }
    row.draft = d;
    row.send_after = sendAfter(rt, row.person.location);
  }
  // someone replied: what they said, and what to send with the list, ready on their row
  for (const row of rows.filter((r) => r.stage === 'replied' || r.reply_open)) {
    row.reply = (events.get(row.key) ?? []).filter((e) => e.kind === 'replied').at(-1) ?? null;
    const { copy } = copyFor(row);
    if (copy?.version !== 3 || !copy.delivery?.text) continue;
    row.delivery = copy.delivery.text.replace(/\{first\}/g, firstName(row.person.name));
    if (copy.asset?.file) row.list = { n: copy.asset.n, built_at: copy.asset.built_at, slug: slugOf(copy.company_key), exists: listFacts(copy).assetExists };
  }

  // ---- today's queue (R18): replies, overdue first messages, first messages, follow-ups. Replies are never capped;
  // the rest share one daily number, and what does not fit goes to the next working day in the same order
  // the number, the days away and the reply check are each login's own: every login is one person's day
  const perDay = cfg.queue?.perDay ?? 12;
  const day0 = new Date();
  day0.setHours(0, 0, 0, 0);
  const sentBy = new Map(db.prepare(`SELECT login, count(*) n FROM outreach_events WHERE kind = 'sent' AND at >= ? GROUP BY 1`).all(day0.toISOString()).map((r) => [r.login, r.n]));
  const Q = { reply: 0, overdue: 1, first: 2, follow: 3, later: 4, pasted: 5, held: 6, nocopy: 7, other: 8 };
  for (const row of rows) {
    if (row.lock?.code === 'other_login') row.q = row.reply_open || (row.stage === 'to_message' && !row.snoozed && row.audience !== 'network') ? 'other' : null;
    else if (row.reply_open) row.q = 'reply';
    else if (row.stage !== 'to_message' || row.snoozed || row.audience === 'network') row.q = null;
    else if (row.pasted_at) row.q = 'pasted';
    else if (row.hold) row.q = 'held';
    else if (!row.draft) row.q = 'nocopy';
    else row.q = row.step > 0 ? 'follow' : row.overdue ? 'overdue' : 'first';
  }
  const order = { to_message: 0, waiting: 1, replied: 2, meeting: 3, client: 4, closed: 5 };
  const place = (r) => (r.q ? Q[r.q] : 20 + order[r.stage]);
  // within a section: ready to send before waiting for approval, Focus accounts first, the longest due first
  rows.sort((a, b) => place(a) - place(b) || (a.audience === 'network') - (b.audience === 'network') || b.connected - a.connected || !!b.draft?.ready - !!a.draft?.ready
    || (a.account?.tier !== 'focus') - (b.account?.tier !== 'focus') || String(a.due_at ?? '9').localeCompare(String(b.due_at ?? '9')) || (b.person.score ?? 0) - (a.person.score ?? 0));
  const queues = Object.fromEntries(logins.ids().map((l) => {
    const until = getSetting(`${l}:away_until`);
    const away = until && until > now() ? until : null;
    const sentToday = sentBy.get(l) ?? 0;
    return [l, { perDay, sentToday, room: away ? 0 : Math.max(0, perDay - sentToday), away }];
  }));
  const taken = {};
  for (const row of rows.filter((r) => ['overdue', 'first', 'follow'].includes(r.q))) {
    const { room, away } = queues[row.login] ?? queues[view ?? logins.ids()[0]];
    const k = (taken[row.login] = (taken[row.login] ?? 0) + 1);
    if (k <= room) continue;
    row.q = 'later';
    row.planned_for = addBusinessDays(away ? new Date(away) : new Date(), (away ? 0 : 1) + Math.floor((k - 1 - room) / perDay)).toISOString();
  }
  const hours = c.replyCheckStaleHours ?? 36;
  const readerOf = (at) => ({ last_ok: at ?? null, offline: !at || t - new Date(at).getTime() > hours * 3600000 });
  const readers = Object.fromEntries([...reads].map(([l, at]) => [l, readerOf(at)]));
  // one login in view: its own; several: together, with the oldest read of those that may act
  const working = cleared();
  const reader = view ? readers[view] : readerOf(working.some((l) => !reads.get(l)) ? null : working.map((l) => reads.get(l)).sort()[0]);
  const total = (f) => working.reduce((n, l) => n + queues[l][f], 0);
  const queue = view ? queues[view] : { perDay: total('perDay'), sentToday: total('sentToday'), room: total('room'), away: null };
  let ask = [];
  try {
    ask = db.prepare('SELECT id, name, candidates, snippet, last_at, last_by FROM conversation_questions WHERE resolved_at IS NULL ORDER BY id').all()
      .map((x) => ({ ...x, candidates: JSON.parse(x.candidates).map((key) => ({ key, name: byKey.get(key)?.person.name ?? key, title: byKey.get(key)?.person.headline ?? '', company: byKey.get(key)?.account?.name ?? byKey.get(key)?.person.company ?? '' })) }));
  } catch { /* nothing read yet */ }
  const posts = psig ? psig.toComment({ max: cfg.queue?.commentPosts ?? 5, blocked: (key) => !!suppressed(key), blockedCompany: (key) => coBlocked.has(key) }) : [];
  return {
    at: now(), synced, cadence: cfg.cadence, cap: capInfo, lint: cfg.lint ?? {}, contacts: rows, stats: stats(),
    queue, queues, reader, readers, view, drafts: draftsLeft(byKey), overlaps: several ? await overlapsHere(byKey) : [], logins: logins.all().map((l) => ({ id: l.id, label: l.label })), paused, ask, posts, replyLines: cfg.replyLines ?? {},
    referrals: db.prepare('SELECT * FROM outreach_referrals WHERE done_at IS NULL ORDER BY at').all().map((x) => ({ ...x, by: byKey.get(x.person_key)?.person.name ?? x.person_key, account: byKey.get(x.person_key)?.account?.name ?? null })),
  };
}

/** a message from the writer, as the desk shows it: its text, its facts, its marks. The owner's Send is the approval */
function written(m, cfg, copy) {
  const kind = { follow_up: 'follow_up', last_note: 'close_out' }[m.kind] ?? 'message';
  const checks = checkText(m.text, { step: m.step, lint: cfg.lint, kind });
  if (m.state === 'blocked') checks.unshift({ level: 'bad', msg: m.why ?? 'it did not pass the checks' });
  return { folded: !!m.folded, kind: m.kind, written_at: m.written_at, text: m.text, source: 'written for them', template: `written:${m.pattern}:${m.step}`, message_id: `m${m.id}`, fp: fingerprint(m.text), uses: m.uses, claims: m.facts, ours: m.ours, score: m.score, points: m.points, must: m.must, id: m.id, why_this: m.reason, alts: m.alts, opens_with: m.pattern, variant: 0, variants: 1, checks, approvable: false,
    ready: !checks.some((x) => x.level === 'bad'), reason: `written ${String(m.written_at).slice(0, 10)}, scored ${m.score ?? '-'} of 100`, copy_slug: null, list: copy?.asset?.file ? { n: copy.asset.n, top: copy.asset.top ?? [], rivals: copy.asset.rivals ?? [], built_at: copy.asset.built_at, slug: slugOf(copy.company_key), exists: listFacts(copy).assetExists } : null, notes: [] };
}

/** the overlaps between logins, with the company's name (src/logins/owner.js) */
async function overlapsHere(byKey) {
  const list = ps.owner.overlapList();
  if (!list.length) return list;
  const companies = await (await fresh('company-store.js')).companiesByKey();
  return list.map((x) => ({ ...x, company: byKey.get(x.key)?.account?.name ?? companies.get(x.company)?.name ?? null }));
}

/** messages that may still lie in the chat box of a login that no longer writes to the person: to be deleted there by hand */
function draftsLeft(byKey) {
  return db.prepare(`SELECT person_key, login, max(at) at, text FROM outreach_events e WHERE kind = 'draft_left' AND NOT EXISTS (SELECT 1 FROM outreach_events d WHERE d.person_key = e.person_key AND d.login IS e.login AND d.kind = 'draft_deleted' AND d.at >= e.at) GROUP BY 1, 2`).all()
    .map((r) => ({ key: r.person_key, login: r.login, label: logins.labelOf(r.login), at: r.at, why: r.text, name: byKey.get(r.person_key)?.person.name ?? r.person_key }));
}

/** what the owner has to do today, for the badge and the Operations page: people with a reply to answer, a message ready to
 *  send, or a message to read and approve first. Kept for 45 seconds, since every open page asks. */
const todayWas = new Map(); // login looked at -> its answer
export async function today({ login = null } = {}) {
  const was = todayWas.get(login);
  if (was && Date.now() - was.t < 45000) return was.v;
  const { contacts, queue } = await list({ login });
  const due = contacts.filter((c) => ['overdue', 'first', 'follow'].includes(c.q));
  const v = { reply: contacts.filter((c) => c.q === 'reply').length, send: due.filter((c) => c.draft?.ready).length, approve: due.filter((c) => c.draft && !c.draft.ready).length, pasted: contacts.filter((c) => c.q === 'pasted').length, waiting: contacts.filter((c) => c.stage === 'waiting').length, sentToday: queue.sentToday, perDay: queue.perDay };
  v.total = v.reply + due.length;
  todayWas.set(login, { t: Date.now(), v });
  return v;
}

export function stats() {
  const byStage = Object.fromEntries(STAGES.map((s) => [s, 0]));
  for (const r of db.prepare('SELECT stage, count(*) n FROM outreach GROUP BY 1').all()) byStage[r.stage] = r.n;
  const ever = (kind) => db.prepare(`SELECT count(DISTINCT person_key) n FROM outreach_events WHERE kind = ?`).get(kind).n;
  const funnel = { on_desk: db.prepare('SELECT count(*) n FROM outreach').get().n, messaged: ever('sent'), replied: ever('replied'), meeting: ever('meeting'), client: ever('client') };
  // wording performance: sends per template/variant and the replies that followed them
  const sent = db.prepare(`SELECT template, variant, count(*) n FROM outreach_events WHERE kind = 'sent' GROUP BY 1, 2`).all();
  const rep = new Map(db.prepare(`SELECT template, variant, count(*) n FROM outreach_events WHERE kind = 'replied' GROUP BY 1, 2`).all().map((r) => [`${r.template}:${r.variant}`, r.n]));
  const wording = sent.map((r) => ({ template: r.template, variant: r.variant, sent: r.n, replies: rep.get(`${r.template}:${r.variant}`) ?? 0 }));
  // confirmed contacts at event companies; "probably accepted" and your own network are counted apart
  const open = db.prepare(`SELECT person_key, entered_via FROM outreach WHERE stage = 'to_message' AND (snoozed_until IS NULL OR snoozed_until <= ?)`).all(now()).map((r) => ({ ...r, audience: audienceOf(r.person_key) }));
  const toMessage = open.filter((r) => r.audience === 'events' && r.entered_via !== 'unconfirmed').length;
  const unconfirmed = open.filter((r) => r.audience === 'events' && r.entered_via === 'unconfirmed').length;
  const network = open.filter((r) => r.audience === 'network').length;
  const classes = Object.fromEntries(db.prepare(`SELECT reply_class, count(*) n FROM outreach_events WHERE reply_class IS NOT NULL GROUP BY 1`).all().map((r) => [r.reply_class, r.n]));
  const suppressedN = db.prepare('SELECT count(*) n FROM outreach_suppress').get().n;
  return { byStage, funnel, wording, toMessage, unconfirmed, network, classes, suppressed: suppressedN };
}

const STATUS_FOR = { sent: 'contacted', replied: 'replied', interested: 'replied', meeting: 'meeting', client: 'meeting', notnow: 'not now', skip: 'skip', wrongperson: 'skip', dnc: 'skip', referral: 'skip', notinterested: 'skip', question: 'replied' };
const setStatus = (key, action) => STATUS_FOR[action] && db.prepare(`UPDATE people SET status = ?, status_at = ? WHERE person_key = ?`).run(STATUS_FOR[action], now(), key);
/** the company a person works at (first link), for suppression */
const best_company = (key) => db.prepare('SELECT company_key FROM people_links WHERE person_key = ? LIMIT 1').get(key)?.company_key ?? null;
/** the company this person is worked at: the one their invitation was for, else the first they are linked to */
const at_company = (key) => db.prepare('SELECT company_key FROM connect_queue WHERE person_key = ? AND company_key IS NOT NULL').get(key)?.company_key ?? best_company(key);
/** the company a person is written to for: their deal, else the one the last message to them is about (somebody may run several
 *  shows, and the list that goes along must be the one the message speaks of), else the one they were invited for */
const lastAbout = db.prepare(`SELECT company_key FROM messages WHERE person_key = ? AND company_key IS NOT NULL AND state IN ('ready', 'blocked', 'sent') ORDER BY id DESC LIMIT 1`);
export const companyFor = (key) => [...camp.openDeals().values()].find((d) => d.person_key === key)?.company_key ?? lastAbout.get(key)?.company_key ?? at_company(key);
const lastSent = (key, channel = 'linkedin') => db.prepare(`SELECT template, variant, step, message_id, fingerprint FROM outreach_events WHERE person_key = ? AND kind = 'sent' AND channel = ? ORDER BY at DESC, id DESC LIMIT 1`).get(key, channel) ?? {};

/** the suggestion these words came from: the same words, or that text with small changes. Words of the owner's own come from none */
function ownDraft(key, text, only) {
  const plain = (t) => String(t ?? '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
  const said = plain(text);
  for (const m of db.prepare(`SELECT id, text, pattern, step FROM messages WHERE person_key = ? AND state = 'ready' AND ${only} ORDER BY id DESC`).all(key)) {
    const ours = plain(m.text);
    if (ours === said) return { ...m, same: true };
    if (camp.madeFrom(text, m.text)) return { ...m, same: false };
  }
  return null;
}

/** a message went out. b: the draft's details, plus step (the step it was written for), source and occurred_at.
 *  The same step in the same round is recorded once, however many times it is reported. */
export function recordSent(key, b = {}, row = null) {
  return tx(db, () => {
    const o = db.prepare('SELECT * FROM outreach WHERE person_key = ?').get(key);
    if (!o) return { ok: false, error: 'not on the desk' };
    const step = Number(b.step) || o.step + 1;
    const channel = b.channel ?? 'linkedin';
    if (!b.text) { // marked as sent without its text: what was last put into the chat for them is what went out
      const p = db.prepare("SELECT text, template FROM outreach_events WHERE person_key = ? AND kind = 'pasted' AND text IS NOT NULL AND id > coalesce((SELECT max(id) FROM outreach_events WHERE person_key = ? AND kind IN ('sent', 'paste_dropped')), 0) ORDER BY id DESC LIMIT 1").get(key, key);
      if (p) {
        const m = db.prepare("SELECT id FROM messages WHERE person_key = ? AND state = 'ready' AND text = ? ORDER BY id DESC LIMIT 1").get(key, p.text);
        b = { ...b, text: p.text, template: b.template ?? p.template, message_id: b.message_id ?? (m ? `m${m.id}` : null) };
      }
    }
    if (b.text && /^m\d+$/.test(b.message_id ?? '')) { // the owner's own words in its place: the suggestion was not used and stays
      const s = db.prepare('SELECT text FROM messages WHERE id = ?').get(Number(b.message_id.slice(1)));
      if (s && !camp.madeFrom(b.text, s.text)) b = { ...b, message_id: null, template: 'own words', claims: [], edited: false, drafted: null, fp: null };
    }
    if (b.text && !b.message_id && b.template !== 'own words') { // copied and sent by hand: it is still the message that was written for them
      const m = ownDraft(key, b.text, "kind <> 'reply'");
      if (m) b = { ...b, template: b.template ?? `written:${m.pattern}:${m.step}`, message_id: `m${m.id}`, ...(m.same ? {} : { drafted: m.text, edited: true }) };
    }
    if (o.step >= step || db.prepare(`SELECT 1 FROM outreach_events WHERE person_key = ? AND kind = 'sent' AND channel = ? AND coalesce(cycle, 1) = ? AND step = ?`).get(key, channel, o.cycle ?? 1, step))
      return { ok: true, already: true, message: 'already recorded' };
    const cfg = config();
    const gaps = cfg.cadence?.followUpBusinessDays ?? [4, 5];
    const gap = gaps[step - 1] ?? cfg.cadence?.closeAfterBusinessDays ?? 7;
    const at = b.occurred_at ?? now();
    const answered = ['replied', 'meeting', 'client'].includes(o.stage); // writing inside a running conversation starts no follow-up clock
    db.prepare(`UPDATE outreach SET stage = ?, stage_at = ?, step = ?, touches = coalesce(touches, 0) + 1, last_sent_at = ?, next_due_at = ?, variant_pick = NULL, snoozed_until = NULL, closed_reason = NULL WHERE person_key = ?`).run(
      answered ? o.stage : 'waiting', now(), step, at, answered ? null : addBusinessDays(new Date(at), gap).toISOString(), key);
    const held = (o.hold_days ?? 0) + (o.hold_code && o.hold_since ? (Date.now() - new Date(o.hold_since).getTime()) / DAYMS : 0);
    event(key, 'sent', {
      login: b.login ?? null, channel, step, cycle: o.cycle ?? 1, touch: (o.touches ?? 0) + 1, template: b.template ?? null, variant: b.variant ?? null, text: b.text ?? null,
      source: b.source ?? 'click', occurred_at: at, occurred_precision: b.precision ?? 'time', confidence: b.confidence ?? null,
      message_id: b.message_id ?? null, fingerprint: b.fp ?? null, opening: b.opens_with ?? null,
      signal_type: b.signal_type ?? row?.why?.type ?? null, signal_ref: b.signal_ref ?? row?.why?.url ?? null,
      account_key: row?.account?.key ?? b.account_key ?? best_company(key), tier: row?.account?.tier ?? b.tier ?? null, role: row?.role ?? b.role ?? null,
      hold_reason: row?.gate?.code ?? o.hold_code ?? null, days_held: Math.round(held * 10) / 10,
      reason: JSON.stringify({ message_id: b.message_id ?? null, opens_with: b.opens_with ?? null, claims: Array.isArray(b.claims) ? b.claims : [], drafted: b.edited ? String(b.drafted ?? '') : null, why: b.reason ?? null }),
    });
    if (/^m\d+$/.test(b.message_id ?? '')) camp.usedMessage(b.message_id.slice(1));
    camp.talkMoved(key, 'us', { at, on: answered ? null : addBusinessDays(new Date(at), gap) });
    if (b.file) { camp.listWent(key, at); own.went(companyFor(key)); }
    clearPaste(key);
    mirrorChannels();
    setStatus(key, 'sent');
    return { ok: true };
  });
}

/** the same message? One of the two may be cut short, as the conversation list shows it */
function same(a, b) {
  const [x, y] = [same.plain(a), same.plain(b)];
  return !!x && !!y && (x === y || (Math.min(x.length, y.length) >= 60 && (x.startsWith(y) || y.startsWith(x))));
}
same.plain = (t) => String(t ?? '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
/** is this text of ours written down for them already? */
export const saidBefore = (key, text) => db.prepare(`SELECT text FROM outreach_events WHERE person_key = ? AND kind IN ('sent', 'answered')`).all(key).some((e) => same(e.text, text));
/** the list of conversations gives a message without its paragraphs: once the conversation has been open anyway, its words get them back */
export function withParagraphs(key, texts) {
  let n = 0;
  for (const e of db.prepare(`SELECT id, text FROM outreach_events WHERE person_key = ? AND kind = 'replied' AND confidence = 'read in the inbox list' AND text NOT LIKE '%' || char(10) || '%'`).all(key)) {
    const t = texts.find((x) => x.includes('\n') && same.plain(x) === same.plain(e.text));
    if (t) n += db.prepare('UPDATE outreach_events SET text = ? WHERE id = ?').run(t, e.id).changes;
  }
  return n;
}
/** everything they have written to us that the desk knows */
export const theirWords = (key) => db.prepare(`SELECT text FROM outreach_events WHERE person_key = ? AND kind = 'replied' AND text IS NOT NULL`).all(key).map((e) => e.text);
/** a reply that is written down already, by when they wrote it */
export const hasReply = (key, at) => !!at && db.prepare(`SELECT occurred_at FROM outreach_events WHERE person_key = ? AND kind = 'replied' AND occurred_at IS NOT NULL`).all(key).some((e) => new Date(e.occurred_at) - new Date(at) > -120000);
/** what the owner wrote in a running conversation, read there: part of the thread. file: the name of what went with it. A
 *  spreadsheet, or a file whose name is not shown, sent to somebody we built a list for, is that list */
export function recordAnswer(key, { login = null, text = null, occurred_at = null, precision = 'time', file = null, message_id = null, source = 'detected' } = {}) {
  return tx(db, () => {
    const plain = same.plain;
    const at = occurred_at ?? now();
    if (db.prepare(`SELECT text, occurred_at FROM outreach_events WHERE person_key = ? AND kind IN ('sent', 'answered')`).all(key).some((e) => same(e.text, text) || ((!text || !e.text) && e.occurred_at && Math.abs(new Date(e.occurred_at) - new Date(at)) < 120000))) return { ok: true, already: true }; // without words the minute has to do
    const m = text ? ownDraft(key, text, '1') : null; // any suggestion for them, also one from earlier
    event(key, 'answered', { login, text, source, message_id: m ? `m${m.id}` : text ? null : message_id, occurred_at: at, occurred_precision: precision, confidence: source === 'detected' ? 'read in the conversation' : null });
    if (m) camp.usedMessage(m.id);
    camp.talkMoved(key, 'us', { at });
    if (file && (/\.xlsx?\b/i.test(file) || !/\.[a-z0-9]{3,4}\b/i.test(file))) { camp.listWent(key, at); own.went(companyFor(key)); } // also when it was sent by hand on LinkedIn
    const p = pasteOf(key);
    if (p && (plain(p.text) === plain(text) || new Date(p.at) <= new Date(at))) clearPaste(key);
    return { ok: true };
  });
}

/** put in the chat box: remembered with its wording until the conversation list shows it went out */
export function recordPaste(key, b = {}) {
  const o = db.prepare('SELECT * FROM outreach WHERE person_key = ?').get(key);
  if (!o) return { ok: false, error: 'not on the desk' };
  mirrorChannels();
  const { text, step, template, variant, message_id, fp, opens_with, claims, drafted, edited, reason, signal_type, signal_ref, account_key, tier, role, file } = b;
  const login = actor(key, b.login);
  db.prepare(`UPDATE outreach_channel SET state = 'pasted', pasted_at = ?, login = ?, draft_ref = ? WHERE person_key = ? AND channel = 'linkedin'`).run(
    now(), login, JSON.stringify({ text, step: step ?? o.step + 1, template, variant, message_id, fp, opens_with, claims, drafted, edited, reason, signal_type, signal_ref, account_key, tier, role, file }), key);
  event(key, 'pasted', { login, step: step ?? o.step + 1, template, variant, message_id, fingerprint: fp, text, confidence: b.pasted === false ? 'copied' : 'pasted' });
  return { ok: true };
}

/** the first read of your conversations found one with this person already: no first message is offered */
export function alreadyTalking(key, detail) {
  db.prepare(`UPDATE outreach SET stage = 'closed', stage_at = ?, closed_reason = 'already in conversation', next_due_at = NULL WHERE person_key = ?`).run(now(), key);
  event(key, 'closed', { text: `already in conversation: ${detail}`, source: 'detected' });
}

/** they wrote back. Every message to them stops until the owner says what kind of reply it is */
export function recordReply(key, { text = null, occurred_at = null, precision = 'time', source = 'click', confidence = null, login = null } = {}) {
  return tx(db, () => {
    const o = db.prepare('SELECT * FROM outreach WHERE person_key = ?').get(key);
    if (!o) return { ok: false, error: 'not on the desk' };
    if (source !== 'click' && text && db.prepare(`SELECT 1 FROM outreach_events WHERE person_key = ? AND kind = 'replied' AND text = ?`).get(key, text)) return { ok: true, already: true };
    // still in the chat box as far as we know, but they answered: it went out
    const paste = source === 'click' ? null : pasteOf(key);
    if (paste) recordSent(key, { ...paste, login, source: 'inferred', confidence: 'they replied after it was pasted', occurred_at: paste.at, precision: 'day' });
    const last = lastSent(key);
    db.prepare(`UPDATE outreach SET stage = CASE WHEN stage IN ('meeting', 'client') THEN stage ELSE 'replied' END, stage_at = ?, next_due_at = NULL, snoozed_until = NULL, closed_reason = NULL, reply_open = 1 WHERE person_key = ?`).run(now(), key);
    event(key, 'replied', { ...last, login, text, source, occurred_at: occurred_at ?? now(), occurred_precision: precision, confidence, account_key: best_company(key) });
    const g = guess(text);
    camp.talkMoved(key, 'them');
    if (g) db.prepare('UPDATE outreach_events SET suggested = ? WHERE id = (SELECT max(id) FROM outreach_events WHERE person_key = ? AND kind = \'replied\')').run(JSON.stringify(g), key);
    clearPaste(key);
    mirrorChannels();
    setStatus(key, 'replied');
    return { ok: true };
  });
}

/** the owner's word on a reply: on the waiting reply when there is one, otherwise as a reply reported now */
function classify(key, o, cls, text = null) {
  const open = db.prepare(`SELECT id FROM outreach_events WHERE person_key = ? AND kind = 'replied' AND reply_class IS NULL ORDER BY id DESC LIMIT 1`).get(key);
  if (open) db.prepare('UPDATE outreach_events SET reply_class = ? WHERE id = ?').run(cls, open.id);
  else if (o.step > 0 && !db.prepare(`SELECT 1 FROM outreach_events WHERE person_key = ? AND kind = 'replied'`).get(key)) event(key, 'replied', { ...lastSent(key), text, reply_class: cls, account_key: best_company(key) });
  db.prepare('UPDATE outreach SET reply_open = 0 WHERE person_key = ?').run(key);
}

/** working days between two moments, for moving the clocks */
function businessDaysBetween(a, b) {
  let n = 0;
  for (const d = new Date(a); ; n++) {
    const next = addBusinessDays(d, 1);
    if (next > b) return n;
    d.setTime(next.getTime());
  }
}
/** nothing but replies until this date: every due date moves by the working days lost (a shorter or cancelled absence moves them back) */
export function setAway(until, login = logins.must()) {
  return tx(db, () => {
    const d = until ? new Date(`${String(until).slice(0, 10)}T00:00:00`) : null;
    if (d && (isNaN(d) || d <= new Date())) return { ok: false, error: 'pick a date after today' };
    const cur = getSetting(`${login}:away_until`);
    const left = (x) => (x && new Date(x) > new Date() ? businessDaysBetween(new Date(), new Date(x)) : 0);
    const shift = left(d) - left(cur);
    const firstH = config().cadence?.firstWithinHours ?? 48;
    for (const r of db.prepare(`SELECT o.person_key, stage, step, entered_at, next_due_at FROM outreach o LEFT JOIN person_owner w USING (person_key) WHERE stage IN ('to_message', 'waiting') AND coalesce(w.login, ?) = ?`).all(login, login)) {
      const due = r.next_due_at ?? (r.stage === 'to_message' && r.step === 0 ? new Date(new Date(r.entered_at).getTime() + firstH * 3600000).toISOString() : null);
      if (due && shift) db.prepare('UPDATE outreach SET next_due_at = ? WHERE person_key = ?').run(shiftBusinessDays(due, shift).toISOString(), r.person_key);
    }
    setSetting(`${login}:away_until`, d ? d.toISOString() : null);
    mirrorChannels();
    return { ok: true, moved: shift };
  });
}
function shiftBusinessDays(iso, n) {
  if (n >= 0) return addBusinessDays(iso, n);
  const t = new Date(iso);
  for (let left = -n; left > 0; ) {
    t.setDate(t.getDate() - 1);
    if (t.getDay() !== 0 && t.getDay() !== 6) left--;
  }
  return t;
}

/** how things stood before the owner's last click on this person, so that one click can be taken back */
function remember(key, o, event = null) {
  const e = db.prepare(`SELECT id, reply_class FROM outreach_events WHERE person_key = ? AND kind = 'replied' ORDER BY id = ? DESC, id DESC LIMIT 1`).get(key, event ?? -1);
  setSetting(`undo:${key}`, { at: now(), row: o, reply: e ?? null, status: db.prepare('SELECT status FROM people WHERE person_key = ?').get(key)?.status ?? null, works: noteOf(key, 'works_here') });
}
/** the last click on this person never happened: their row, the label, the message, the company's end and the deal it opened */
function undo(key) {
  const was = getSetting(`undo:${key}`);
  if (!was) return { ok: false, error: 'there is nothing to take back' };
  const co = at_company(key);
  return tx(db, () => {
    const cols = Object.keys(was.row).filter((k) => k !== 'person_key');
    db.prepare(`UPDATE outreach SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE person_key = ?`).run(...cols.map((k) => was.row[k]), key);
    db.prepare(`DELETE FROM outreach_events WHERE person_key = ? AND at >= ? AND source = 'click' AND kind IN ('sent', 'closed', 'answered', 'snoozed', 'meeting', 'client', 'paste_dropped')`).run(key, was.at);
    if (was.reply) db.prepare('UPDATE outreach_events SET reply_class = ? WHERE id = ?').run(was.reply.reply_class, was.reply.id);
    db.prepare('DELETE FROM outreach_suppress WHERE person_key = ? AND at >= ?').run(key, was.at);
    db.prepare('DELETE FROM outreach_referrals WHERE person_key = ? AND at >= ?').run(key, was.at);
    db.prepare('DELETE FROM company_ends WHERE company_key = ? AND at >= ?').run(co, was.at);
    db.prepare('UPDATE company_ends SET ended_at = NULL WHERE company_key = ? AND ended_at >= ?').run(co, was.at);
    db.prepare('DELETE FROM deal_log WHERE deal_id IN (SELECT id FROM deals WHERE person_key = ? AND opened_at >= ?)').run(key, was.at);
    db.prepare('DELETE FROM deals WHERE person_key = ? AND opened_at >= ?').run(key, was.at);
    db.prepare(`UPDATE messages SET state = 'ready', used_at = NULL WHERE person_key = ? AND used_at >= ?`).run(key, was.at);
    db.prepare(`UPDATE people SET status = ? WHERE person_key = ?`).run(was.status, key);
    if (noteOf(key, 'works_here') !== was.works) db.prepare(`DELETE FROM person_notes WHERE person_key = ? AND k = 'works_here'`).run(key);
    db.prepare('DELETE FROM outreach_settings WHERE k = ?').run(`undo:${key}`);
    mirrorChannels();
    return { ok: true };
  });
}

/** may `login` write to this person right now? The same answer the queue was built with, asked again.
 *  { hold } a no, { confirm } a yes the owner has to say themselves (pass: the code they said yes to) */
/** answer: the text answers what they wrote. A missing label holds back anything new, but never the answer itself */
export async function gateFor(key, login = null, pass = null, { answer = false } = {}) {
  const row = (await list({ login })).contacts.find((r) => r.key === key);
  return { row, confirm: row?.confirm && row.confirm.code !== pass ? row.confirm : null, hold: !row ? { code: 'not_on_desk', text: 'not on the desk' } : row.lock ? row.lock : ['to_message', 'waiting'].includes(row.stage) ? row.gate : ['replied', 'meeting', 'client'].includes(row.stage) && (!row.reply_open || answer) && !suppressed(key) ? null : suppressed(key) ? { code: 'do_not_contact', text: 'do not contact this person' } : { code: row.stage, text: row.reply_open ? 'they replied: say what kind of reply it is first' : `${row.stage}: nothing to send here` } };
  // (a labelled reply is answered from Today or the deal page: only the lock between logins and "do not contact" stand in the way)
}

/** action: sent · replied · interested · question · answered · notinterested · undo · meeting · client · notnow · wrongperson · referral · ooo · dnc · skip · snooze ·
 *  reopen · note · redraft · unpaste; for an account: release · keep_paused; for the desk: away · referral_done */
export async function act(key, action, b = {}) {
  if (action === 'away') {
    const login = (await fresh('logins/state.js')).acting(b.login);
    return login ? setAway(b.until || null, login) : { ok: false, error: 'choose whose days away these are' };
  }
  if (action === 'referral_done') return db.prepare('UPDATE outreach_referrals SET done_at = ? WHERE id = ?').run(now(), Number(b.id)), { ok: true };
  if (action === 'comment_done') return event(key, 'comment_done', { signal_ref: String(b.post_key ?? '') }), { ok: true };
  if (action === 'release' || action === 'keep_paused') {
    if (!b.account_key) return { ok: false, error: 'no account' };
    event(null, action, { account_key: b.account_key, cycle: 1 });
    return { ok: true };
  }
  const o = db.prepare('SELECT * FROM outreach WHERE person_key = ?').get(key);
  if (!o) return { ok: false, error: 'not on the desk' };
  // whoever acts for a login that does not hold the person gets no further, with `force` or without
  const { lock } = await fresh('outreach/gate.js');
  const facts = ps.owner.locker()(key, b.login || null);
  const locked = lock({ ...facts, as: b.login || facts.holder?.login });
  if (locked && (action === 'sent' || locked.code === 'other_login') && action !== 'draft_deleted') return { ok: false, held: true, hold: locked, error: locked.text };
  if (action === 'undo') return undo(key);
  if (!['note', 'redraft'].includes(action)) remember(key, o, action === 'label' ? Number(b.event) : null);
  // a label picked again for the last reply: what stood there makes room, and the new one does what it does
  if (b.event && action !== 'label') db.prepare(`UPDATE outreach_events SET reply_class = NULL WHERE id = ? AND person_key = ? AND kind = 'replied' AND id = (SELECT max(id) FROM outreach_events WHERE person_key = ? AND kind = 'replied')`).run(Number(b.event), key, key);
  const cfg = config();
  const set = (sql, ...args) => db.prepare(`UPDATE outreach SET ${sql} WHERE person_key = ?`).run(...args, key);
  switch (action) {
    case 'sent': {
      if (b.step && o.step >= Number(b.step)) return { ok: true, already: true, message: 'already recorded' };
      const { row, hold } = await gateFor(key, b.login || null);
      // `force`: the owner says it has already gone out, so it is written down with the hold it broke
      if (hold && !b.force) return { ok: false, held: true, hold, error: `on hold: ${hold.text}` };
      const r = recordSent(key, b, row);
      if (!r.ok || r.already) return r;
      break;
    }
    case 'works_here': { // the owner opened their profile and says whether they work at this company
      db.exec('CREATE TABLE IF NOT EXISTS person_notes (person_key TEXT, k TEXT, v TEXT, seen_at TEXT, PRIMARY KEY (person_key, k))');
      db.prepare(`INSERT INTO person_notes (person_key, k, v, seen_at) VALUES (?, 'works_here', ?, ?) ON CONFLICT(person_key, k) DO UPDATE SET v = excluded.v, seen_at = excluded.seen_at`).run(key, b.yes ? 'yes' : 'no', now());
      return { ok: true };
    }
    case 'draft_deleted': // the owner deleted what was left in a login's chat box
      return event(key, 'draft_deleted', { login: b.from ?? null }), { ok: true };
    case 'unpaste':
      clearPaste(key);
      event(key, 'paste_dropped', { text: 'not sent' });
      break;
    case 'replied':
      recordReply(key, { text: String(b.reply ?? '').trim().slice(0, 4000) || null });
      break;
    case 'interested': { // the deep work starts: one deal page for the company, everybody else there waits
      classify(key, o, 'interested');
      set(`stage = 'replied', stage_at = ?, next_due_at = NULL, snoozed_until = NULL`, now());
      const d = camp.openDeal(at_company(key), key, { from: b.from ?? 'Interested', login: facts.holder?.login ?? null });
      if (d.ok) return { ok: true, deal: d.id };
      break;
    }
    case 'label': { // an earlier reply: only its mark changes
      const cls = ['interested', 'question', 'not_now', 'wrong_person', 'referral', 'out_of_office', 'not_interested', 'do_not_contact'].includes(b.cls) ? b.cls : null;
      const r = cls && db.prepare(`UPDATE outreach_events SET reply_class = ? WHERE id = ? AND person_key = ? AND kind = 'replied'`).run(cls, Number(b.event), key);
      return r?.changes ? { ok: true } : { ok: false, error: 'there is no such message' };
    }
    case 'question': // stays with the owner until they have answered
      classify(key, o, 'question');
      set(`stage = 'replied', stage_at = ?, next_due_at = NULL, snoozed_until = NULL`, now());
      break;
    case 'answered': // the owner wrote back; the next read of the conversations would show it too
      event(key, 'answered');
      camp.talkMoved(key, 'us');
      if (b.file) camp.listWent(key);
      clearPaste(key);
      return { ok: true };
    case 'notinterested':
      classify(key, o, 'not_interested');
      set(`stage = 'closed', stage_at = ?, closed_reason = 'not interested', next_due_at = NULL, revisit_at = NULL`, now());
      event(key, 'closed', { text: 'not interested' });
      camp.endCompany(at_company(key), 'lost', { why: 'They said no', person_key: key });
      break;
    case 'meeting':
    case 'client': {
      classify(key, o, 'interested');
      set(`stage = ?, stage_at = ?, next_due_at = NULL, snoozed_until = NULL`, action, now());
      // credit the outcome to the wording of the last message sent
      event(key, action, { ...lastSent(key), text: String(b.reply ?? '').trim().slice(0, 4000) || null, account_key: best_company(key) });
      const d = camp.openDeal(at_company(key), key, { from: action === 'meeting' ? 'A meeting' : 'A client', login: facts.holder?.login ?? null });
      if (d.ok && action === 'client') camp.closeDeal(d.id, 'won');
      break;
    }
    case 'notnow': {
      // closed with a date to come back: theirs when they gave one, otherwise config cadence.notNowRevisitDays
      const d = b.until ? new Date(`${String(b.until).slice(0, 10)}T08:00:00`) : new Date(Date.now() + (cfg.cadence?.notNowRevisitDays ?? 60) * DAYMS);
      if (isNaN(d)) return { ok: false, error: 'that is not a date' };
      classify(key, o, 'not_now');
      set(`stage = 'closed', stage_at = ?, closed_reason = 'not now', next_due_at = NULL, revisit_at = ?`, now(), d.toISOString());
      event(key, 'closed', { text: 'not now' });
      camp.endCompany(at_company(key), 'later', { until: d.toISOString(), why: 'Not now', person_key: key });
      break;
    }
    case 'ooo': {
      // an absence note: the same message round goes on two working days after they are back
      const back = new Date(`${String(b.until ?? '').slice(0, 10)}T09:00:00`);
      if (isNaN(back)) return { ok: false, error: 'when are they back?' };
      classify(key, o, 'out_of_office');
      set(`stage = ?, stage_at = ?, next_due_at = ?, snoozed_until = NULL`, o.step ? 'waiting' : 'to_message', now(), addBusinessDays(back, 2).toISOString());
      break;
    }
    case 'referral': {
      const name = String(b.name ?? '').trim().slice(0, 200);
      if (!name) return { ok: false, error: 'who should you talk to?' };
      classify(key, o, 'referral');
      db.prepare('INSERT INTO outreach_referrals (person_key, account_key, name, at) VALUES (?,?,?,?)').run(key, best_company(key), name, now());
      set(`stage = 'closed', stage_at = ?, closed_reason = ?, next_due_at = NULL`, now(), `pointed us to ${name}`);
      event(key, 'closed', { text: `pointed us to ${name}` });
      break;
    }
    case 'wrongperson':
      // they are closed; the account's other contacts carry on
      classify(key, o, 'wrong_person');
      set(`stage = 'closed', stage_at = ?, closed_reason = 'wrong person', next_due_at = NULL`, now());
      event(key, 'closed', { text: String(b.note ?? '').slice(0, 300) || 'wrong person' });
      break;
    case 'dnc': {
      // suppressed for good (the person, or the whole company when scope is company); never re-enters the desk
      const scope = b.scope === 'company' ? 'company' : 'person';
      const co = best_company(key);
      const name = nameKey(db.prepare('SELECT name FROM people WHERE person_key = ?').get(key)?.name);
      const fromReply = !!o.reply_open;
      classify(key, o, 'do_not_contact');
      db.prepare(`INSERT OR REPLACE INTO outreach_suppress (person_key, company_key, scope, reason, at, name_company, origin) VALUES (?,?,?,?,?,?,?)`).run(
        key, co, scope, String(b.note ?? '').slice(0, 300) || null, now(), name && co ? `${name}|${co}` : null, fromReply ? 'reply' : 'owner');
      set(`stage = 'closed', stage_at = ?, closed_reason = 'do not contact', next_due_at = NULL, snoozed_until = NULL, revisit_at = NULL`, now());
      clearPaste(key);
      event(key, 'closed', { text: `do not contact (${scope})` });
      camp.endCompany(co ?? at_company(key), 'do_not_contact', { why: 'They asked not to be written to', person_key: key });
      break;
    }
    case 'skip':
      set(`stage = 'closed', stage_at = ?, closed_reason = 'skip', next_due_at = NULL, reply_open = 0`, now());
      event(key, 'closed', { text: action });
      break;
    case 'snooze': {
      const until = addBusinessDays(new Date(), Number(b.days) || 3).toISOString();
      set(`snoozed_until = ?`, until);
      event(key, 'snoozed', { text: until });
      break;
    }
    case 'reopen':
      if (suppressed(key)) return { ok: false, error: 'asked not to be contacted (do not contact)' };
      if (o.step > 0 && o.stage === 'closed') newCycle(key, 'by you');
      else {
        set(`stage = 'to_message', stage_at = ?, closed_reason = NULL, snoozed_until = NULL, revisit_at = NULL`, now());
        event(key, 'reopened');
      }
      break;
    case 'note':
      set(`note = ?`, String(b.note ?? '').slice(0, 2000));
      break;
    case 'redraft':
      set(`variant_pick = ?`, Number(b.variant) || 0);
      break;
    default:
      return { ok: false, error: 'unknown action' };
  }
  setStatus(key, action);
  mirrorChannels();
  return { ok: true, row: db.prepare('SELECT * FROM outreach WHERE person_key = ?').get(key) };
}
