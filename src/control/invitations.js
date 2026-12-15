// The one definition of invitation states, counts, caps and spacing (docs/design/control-plane.md §3.1).
// Pure functions over the connect_queue table; callers pass people-store's db. Nothing else may hard-code
// connect_queue state lists.
//   queued → sending → sent → (accepted | left_sent → closed)        your sends
//   pending   already invited before we looked (not a send of ours)
//   connected already 1st-degree (nothing sent)        failed   could not send (retried by hand)
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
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
/** left the Sent page (accepted, withdrawn or expired; not yet confirmed) */
export const LEFT_SENT = ['left_sent', 'closed'];
/** a Connect click can be taken back while in these */
export const CANCELABLE = ['queued', 'failed'];
/** SQL list for a state set: `state IN ${sql(SENT)}` */
export const sql = (states) => `(${states.map((s) => `'${s}'`).join(',')})`;

const cfgFile = path.join(root, 'config', 'people-searches.json');
const limitFile = path.join(root, 'data', 'connect-limit.json');
const cfg = () => {
  try {
    return JSON.parse(readFileSync(cfgFile, 'utf8'));
  } catch {
    return {};
  }
};

export function caps() {
  const c = cfg();
  // a long, randomly chosen day may stretch the weekly cap a little (allowances.stretch writes data/stretch.json)
  let wk = 0;
  try {
    const s = JSON.parse(readFileSync(path.join(root, 'data', 'stretch.json'), 'utf8'));
    if (s.active && s.day === new Date().toLocaleDateString('sv-SE')) wk = s.weekExtra ?? 0;
  } catch {}
  return { day: c.connectPerDay ?? 25, week: (c.connectPerWeek ?? 90) + wk, fillPerDay: c.fill?.perDay ?? null, minGapMinutes: c.fill?.minGapMinutes ?? 8 };
}

const dayStart = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

/** sent today / in the last 7 days (for the caps), queued now */
export function counts(db) {
  const q = (since) => db.prepare(`SELECT count(*) n FROM connect_queue WHERE state IN ${sql(SENT)} AND done_at >= ?`).get(since.toISOString()).n;
  return {
    today: q(dayStart()),
    week: q(new Date(Date.now() - 7 * 86400000)),
    queued: db.prepare(`SELECT count(*) n FROM connect_queue WHERE state IN ${sql(IN_QUEUE)}`).get().n,
  };
}

/** sent today, by source, and the companies invited today (one per company per day) */
export function sentToday(db) {
  const rows = db.prepare(`SELECT q.source, coalesce(q.company_key, (SELECT company_key FROM people_links l WHERE l.person_key = q.person_key LIMIT 1)) AS company
    FROM connect_queue q WHERE q.state IN ${sql(SENT)} AND q.done_at >= ?`).all(dayStart().toISOString());
  return { network: rows.filter((r) => r.source === 'network').length, all: rows.length, companies: new Set(rows.map((r) => r.company).filter(Boolean)) };
}

export const lastSentAt = (db) => db.prepare(`SELECT max(done_at) t FROM connect_queue WHERE state IN ${sql(SENT)} AND done_at IS NOT NULL`).get().t;

/** LinkedIn said the weekly invitation limit is reached: no more tries until this time */
export function connectLimit() {
  // the limit is the account's: a marker written by the other system holds this one back too
  let own = null;
  try {
    if (existsSync(limitFile)) {
      const l = JSON.parse(readFileSync(limitFile, 'utf8'));
      own = new Date(l.until) > new Date() ? l : null;
    }
  } catch {}
  return own ?? peerMarker('connect-limit.json');
}

/** minimum gap since the last invitation of any kind: { ok, waitMs, lastAt }. gapMinutes: the allowance pacer's
 *  gap for today (shorter when time is short, src/control/allowances.js); default fill.minGapMinutes */
export function spacing(db, gapMinutes = null) {
  const gap = (gapMinutes ?? caps().minGapMinutes) * 60000;
  const lastAt = lastSentAt(db);
  const wait = lastAt ? new Date(lastAt).getTime() + gap - Date.now() : 0;
  return { ok: wait <= 0, waitMs: Math.max(0, wait), lastAt };
}

/** why invitations can't go out right now (null = they can); cooldown is the policy's, passed in */
export function blocked(db, cooldown = null) {
  const lim = connectLimit();
  if (lim) return `LinkedIn invitation limit until ${new Date(lim.until).toLocaleString()}`;
  if (cooldown) return `LinkedIn cooldown until ${new Date(cooldown.until ?? cooldown).toLocaleString()}`;
  const n = counts(db);
  const cap = caps();
  const peer = peerSent7d();
  if (peer.total + n.week >= SHARED_WEEK) return `shared LinkedIn account: ${peer.by.map((x) => `${x.sent} from ${x.name}`).join(', ')} + ${n.week} from this one in 7 days (limit ${SHARED_WEEK})`;
  if (n.today >= cap.day) return `daily cap reached (${n.today}/${cap.day})`;
  if (n.week >= cap.week) return `weekly cap reached (${n.week}/${cap.week})`;
  return null;
}
