// The one definition of invitation states, counts, caps and spacing (docs/design/control-plane.md §3.1).
// Pure functions over the connect_queue table; callers pass people-store's db. Nothing else may hard-code
// connect_queue state lists.
//   queued → sending → sent → (accepted | left_sent → closed)        your sends
//   pending   already invited before we looked (not a send of ours)
//   connected already 1st-degree (nothing sent)        failed   could not send (retried by hand)
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import * as logins from '../logins.js';
import { SHARED_WEEK, peerSent7d, peerMarker } from './shared-account.js';

/** invitations that went out from us (count towards the caps, the spacing and the acceptance check) */
export const SENT = ['sent', 'accepted', 'left_sent', 'closed'];
/** went out and has no answer yet */
export const OPEN_ANSWER = ['sent', 'left_sent'];
/** being worked on */
export const IN_QUEUE = ['queued', 'sending'];
/** a person in any of these can't be queued again (already invited, connected or about to be) */
export const LIVE = ['queued', 'sending', 'sent', 'pending', 'connected', 'accepted', 'left_sent'];
/** still worth checking for an answer (accept-check), and what a Connections sighting turns into 'accepted' */
export const CHECKABLE = ['sent', 'pending', 'left_sent', 'closed'];
/** invitations that can get an answer (ours, plus ones found already pending): acceptance statistics */
export const ANSWERABLE = ['sent', 'pending', 'accepted', 'left_sent', 'closed'];
/** expected on the Sent invitations page right now */
export const ON_SENT = ['sent', 'pending'];
/** seen on the Sent page again → back to 'sent' */
export const REVIVE_ON_SENT = ['pending', 'left_sent', 'failed', 'queued', 'sending'];
/** in the error of an invitation whose send was cut off and that the Sent page then did not show: it is tried again, and if
 *  LinkedIn already says "Pending" it had gone out after all */
export const CUT_OFF = 'cut off while sending';
/** Connect was pressed and LinkedIn still offers it: nothing went out */
export const STILL_OFFERED = 'not sent: Connect is still offered after the click';
/** the error of an invitation nobody has seen go out. The words before 30 December 2026 are kept in old rows */
export const UNSEEN = /not seen to confirm|"Pending" not seen|^unconfirmed|^not sent: Connect/i;
/** left the Sent page (accepted, withdrawn or expired; not yet confirmed) */
export const LEFT_SENT = ['left_sent', 'closed'];
/** a Connect click can be taken back while in these */
export const CANCELABLE = ['queued', 'failed'];
/** SQL list for a state set: `state IN ${sql(SENT)}` */
export const sql = (states) => `(${states.map((s) => `'${s}'`).join(',')})`;

// ---------------------------------------------------------------- the one answer per invitation (docs/plans, U1)
//   pending    still on the Sent page
//   connected  accepted, or the person is in your connections
//   gone       left Sent at least GONE_AFTER_DAYS ago and a complete read of your connections, finished after that, does not hold them
//   unknown    left Sent, not proven either way yet
// Stored states stay as they are; every figure and the desk derive the answer here. An invitation belongs to one login,
// and only what that login's own LinkedIn shows can answer it: another login's connection says nothing about it.
export const GONE_AFTER_DAYS = 3;
const nameKey = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** what one login's answers rest on: its last complete read and who is in its connections */
export function evidence(db, login = logins.must()) {
  const read = db.prepare('SELECT max(finished_at) t FROM inventory_reads WHERE complete = 1 AND login = ?').get(login).t ?? null;
  const conns = db.prepare('SELECT slug, member_id, name FROM login_connections WHERE login = ?').all(login);
  return {
    read,
    slugs: new Set(conns.map((c) => c.slug)),
    members: new Set(conns.map((c) => c.member_id).filter(Boolean)),
    names: new Set(conns.map((c) => nameKey(c.name)).filter(Boolean)),
  };
}

/** person_key -> the logins connected to that person, by profile address, member id or what the login saw */
export function connections(db) {
  const out = new Map();
  for (const r of db.prepare(`SELECT login, person_key k FROM person_login WHERE connected = 1 OR degree = '1st' UNION SELECT login, slug FROM login_connections
    UNION SELECT c.login, p.person_key FROM login_connections c JOIN people p ON p.member_id = c.member_id`).all()) {
    if (!out.has(r.k)) out.set(r.k, new Set());
    out.get(r.k).add(r.login);
  }
  return out;
}

/** r: a connect_queue row with the person's name and member_id, and `seen_1st` when its login saw them as a connection.
 *  ev: the evidence of the row's own login. null = no invitation went out. */
export function derive(r, ev) {
  if (['queued', 'sending', 'failed'].includes(r.state)) return null;
  if (r.state === 'accepted' || r.state === 'connected' || r.seen_1st || ev.slugs.has(r.person_key) || (r.member_id && ev.members.has(r.member_id))) return { state: 'connected' };
  if (r.state === 'sent' || r.state === 'pending') return { state: 'pending' };
  if (!ev.read) return { state: 'unknown', why: 'no complete read of your connections yet' };
  if (!r.closed_at || r.closed_at >= ev.read) return { state: 'unknown', why: 'left Sent after the last complete read' };
  if (Date.now() - new Date(r.closed_at).getTime() < GONE_AFTER_DAYS * 86400000) return { state: 'unknown', why: `left Sent less than ${GONE_AFTER_DAYS} days ago` };
  if (ev.names.has(nameKey(r.name))) return { state: 'unknown', why: 'a connection has the same name', sameName: true };
  return { state: 'gone' };
}

/** person_key -> { state, why, row } for every invitation that went out, or only for one login's */
export function answers(db, login = null) {
  const evs = new Map();
  const evOf = (l) => evs.get(l) ?? evs.set(l, evidence(db, l)).get(l);
  const out = new Map();
  for (const r of db.prepare(`SELECT q.*, p.name, p.member_id, (l.connected = 1 OR l.degree = '1st') AS seen_1st FROM connect_queue q LEFT JOIN people p USING (person_key)
    LEFT JOIN person_login l ON l.login = q.login AND l.person_key = q.person_key WHERE q.state IN ${sql([...ANSWERABLE, 'connected'])} AND (? IS NULL OR q.login = ?)`).all(login, login)) {
    out.set(r.person_key, { ...derive(r, evOf(r.login)), row: r });
  }
  return out;
}

/** connected / (connected + gone), with pending and unknown beside it. No rate until a complete read exists: before
 *  that nobody can be proven gone. since / until limit it by the day the invitation went out. */
export function acceptance(db, { since = null, until = null, where = () => true, login = null } = {}) {
  const n = { connected: 0, gone: 0, pending: 0, unknown: 0 };
  const sameName = [];
  for (const a of answers(db, login).values()) {
    if (a.row.state === 'connected' || !a.row.done_at) continue; // already connected before we looked: not an answer to an invitation
    if ((since && a.row.done_at < since) || (until && a.row.done_at >= until) || !where(a.row)) continue;
    n[a.state]++;
    if (a.sameName) sameName.push(a.row.person_key);
  }
  const decided = n.connected + n.gone;
  // of several logins the latest complete read: each invitation was judged by its own login's
  const read = db.prepare('SELECT max(finished_at) t FROM inventory_reads WHERE complete = 1 AND (? IS NULL OR login = ?)').get(login, login).t ?? null;
  return { ...n, decided, read, rate: read && decided ? n.connected / decided : null, sameName };
}

const cfgFile = path.join(root, 'config', 'people-searches.json');
const cfg = () => {
  try {
    return JSON.parse(readFileSync(cfgFile, 'utf8'));
  } catch {
    return {};
  }
};

/** one login's caps: its own (data/logins.json caps) or the shared settings, and for an added login never more than its
 *  ramp allows so soon after its first invitation */
export function caps(db, login = logins.must()) {
  const own = logins.get(login).caps ?? {};
  const c = cfg();
  // a long, randomly chosen day may stretch the weekly cap a little (allowances.stretch writes data/stretch.json)
  let wk = 0;
  try {
    const s = JSON.parse(readFileSync(logins.pathOf(login, 'stretch.json'), 'utf8'));
    if (s.active && s.day === new Date().toLocaleDateString('sv-SE')) wk = s.weekExtra ?? 0;
  } catch {}
  const day = own.day ?? c.connectPerDay ?? 25;
  const ramp = rampOf(db, login);
  return { day: ramp == null ? day : Math.min(day, ramp), week: (own.week ?? c.connectPerWeek ?? 90) + wk, fillPerDay: own.perDay ?? c.fill?.perDay ?? null, minGapMinutes: c.fill?.minGapMinutes ?? 8, ramp };
}
/** an added login starts at a few invitations a day and may send a few more each week (AS7); null for the first login */
export function rampOf(db, login) {
  if (login === logins.FIRST) return null;
  const { startPerDay, addPerWeek } = logins.registry().ramp;
  const first = db.prepare(`SELECT min(at) t FROM invite_log WHERE login = ? AND voided_at IS NULL AND how = 'system'`).get(login).t;
  return startPerDay + addPerWeek * (first ? Math.floor((Date.now() - new Date(first).getTime()) / (7 * 86400000)) : 0);
}

const dayStart = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

// ---------------------------------------------------------------- the record of invitations (invite_log)
// connect_queue keeps one working row per person, so it forgets an earlier invitation when the person is queued again and
// cannot hold two logins' invitations. invite_log has a row for each one that went out; the limits count from there.
/** note that the invitation in this person's queue row went out; the same one is written once. More for an invitation
 *  without a row of its own (another login's, seen on its Sent page): { login, at, how } */
export function logSent(db, key, more = {}) {
  const r = more.login ? null : db.prepare('SELECT login, done_at, requested_at, source, company_key FROM connect_queue WHERE person_key = ?').get(key);
  const x = r ? { login: r.login, at: r.done_at, how: r.source === 'manual' ? 'seen' : 'system', source: r.source, company_key: r.company_key, ...more } : more;
  if (!x.login || !x.at) return false;
  // the Sent page gives rounded dates ("2 weeks ago"), so one seen there is the same as any from the three weeks before
  const from = r ? [r.requested_at, x.at].filter(Boolean).sort()[0] : new Date(new Date(x.at).getTime() - 21 * 86400000).toISOString();
  if (db.prepare('SELECT 1 FROM invite_log WHERE login = ? AND person_key = ? AND voided_at IS NULL AND at >= ?').get(x.login, key, from)) return false;
  db.prepare('INSERT INTO invite_log (login, person_key, at, how, source, company_key, noted_at) VALUES (?,?,?,?,?,?,?)').run(x.login, key, x.at, x.how ?? 'seen', x.source ?? null, x.company_key ?? null, new Date().toISOString());
  return true;
}
/** the Sent page shows it never went out: it no longer counts */
export const voidSent = (db, login, key, why) => db.prepare(`UPDATE invite_log SET voided_at = ?, void_why = ? WHERE id = (SELECT id FROM invite_log WHERE login = ? AND person_key = ? AND voided_at IS NULL ORDER BY at DESC LIMIT 1)`).run(new Date().toISOString(), why, login, key).changes;

/** sent today / in the last 7 days (for the caps), queued now */
export function counts(db, login = logins.current()) {
  const q = (since) => db.prepare('SELECT count(*) n FROM invite_log WHERE voided_at IS NULL AND at >= ? AND (? IS NULL OR login = ?)').get(since.toISOString(), login, login).n;
  return {
    today: q(dayStart()),
    week: q(new Date(Date.now() - 7 * 86400000)),
    queued: db.prepare(`SELECT count(*) n FROM connect_queue WHERE state IN ${sql(IN_QUEUE)} AND (? IS NULL OR login = ?)`).get(login, login).n,
  };
}

/** sent today by this login, by source, and the companies any login invited someone at today (one per company per day) */
export function sentToday(db, login = logins.current()) {
  const rows = db.prepare(`SELECT i.login, i.source, coalesce(i.company_key, (SELECT company_key FROM connect_queue q WHERE q.person_key = i.person_key), (SELECT company_key FROM people_links l WHERE l.person_key = i.person_key LIMIT 1)) AS company
    FROM invite_log i WHERE i.voided_at IS NULL AND i.at >= ?`).all(dayStart().toISOString());
  const mine = rows.filter((r) => !login || r.login === login);
  return { network: mine.filter((r) => r.source === 'network').length, all: mine.length, companies: new Set(rows.map((r) => r.company).filter(Boolean)) };
}

export const lastSentAt = (db, login = logins.must()) => db.prepare('SELECT max(at) t FROM invite_log WHERE voided_at IS NULL AND login = ?').get(login).t;
/** how many went out from this login between two moments */
export const sentBetween = (db, from, to, login = logins.must()) => db.prepare('SELECT count(*) n FROM invite_log WHERE voided_at IS NULL AND login = ? AND at >= ? AND at < ?').get(login, from, to).n;

/** LinkedIn said the weekly invitation limit is reached: no more tries until this time */
export const limitFileOf = (login = logins.must()) => logins.pathOf(login, 'connect-limit.json');
export function connectLimit(login = logins.must()) {
  const limitFile = limitFileOf(login);
  let own = null;
  try {
    if (existsSync(limitFile)) {
      const l = JSON.parse(readFileSync(limitFile, 'utf8'));
      own = new Date(l.until) > new Date() ? l : null;
    }
  } catch {}
  // the limit is the account's: deal-flow-desk shares the first login, so its marker holds that one back too
  return own ?? (login === logins.FIRST ? peerMarker('connect-limit.json') : null);
}

/** minimum gap since the last invitation of any kind: { ok, waitMs, lastAt }. gapMinutes: the allowance pacer's
 *  gap for today (shorter when time is short, src/control/allowances.js); default fill.minGapMinutes */
export function spacing(db, gapMinutes = null, login = logins.must()) {
  const gap = (gapMinutes ?? caps(db, login).minGapMinutes) * 60000;
  const lastAt = lastSentAt(db, login);
  const wait = lastAt ? new Date(lastAt).getTime() + gap - Date.now() : 0;
  return { ok: wait <= 0, waitMs: Math.max(0, wait), lastAt };
}

/** the last three that were tried did not go out as far as anybody can see: LinkedIn has probably changed its page. From
 *  15 to 29 December 2026 that went on for 97 invitations before it was noticed. null = all well */
export function stuck(db, login = logins.must()) {
  const last = db.prepare(`SELECT error, done_at, last_on_sent FROM connect_queue WHERE login = ? AND path IS NOT NULL AND done_at IS NOT NULL AND state NOT IN ${sql(IN_QUEUE)} ORDER BY done_at DESC LIMIT 3`).all(login);
  if (last.length < 3 || last.some((r) => r.last_on_sent || !UNSEEN.test(r.error ?? ''))) return null;
  return { since: last[2].done_at, last: last[0].done_at, text: 'the last 3 invitations did not go out: LinkedIn may have changed its Connect window. One try a day until one goes through' };
}

/** why invitations can't go out right now (null = they can); cooldown is the policy's, passed in */
export function blocked(db, cooldown = null, login = logins.must()) {
  const lim = connectLimit(login);
  if (lim) return `LinkedIn invitation limit until ${new Date(lim.until).toLocaleString()}`;
  if (cooldown) return `LinkedIn cooldown until ${new Date(cooldown.until ?? cooldown).toLocaleString()}`;
  const st = stuck(db, login);
  if (st && Date.now() - new Date(st.last).getTime() < 20 * 3600000) return st.text;
  const n = counts(db, login);
  const cap = caps(db, login);
  const peer = login === logins.FIRST ? peerSent7d() : null;
  if (peer && peer.total + n.week >= SHARED_WEEK) return `shared LinkedIn account: ${peer.by.map((x) => `${x.sent} from ${x.name}`).join(', ')} + ${n.week} from this one in 7 days (limit ${SHARED_WEEK})`;
  if (n.today >= cap.day) return `daily cap reached (${n.today}/${cap.day}${cap.ramp === cap.day ? ', a new login starts slowly' : ''})`;
  if (n.week >= cap.week) return `weekly cap reached (${n.week}/${cap.week})`;
  return null;
}
