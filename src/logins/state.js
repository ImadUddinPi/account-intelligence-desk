// The state of each login (tables logins and login_events in control.db), loaded with fresh() so it can change without a
// restart. This file answers which logins may act; src/logins.js knows only the registry file.
import { db } from '../control/queue.js';
import * as logins from '../logins.js';

const now = () => new Date().toISOString();
export const event = (id, kind, state = null, cause = null) => db.prepare('INSERT INTO login_events (login, at, kind, state, cause) VALUES (?,?,?,?,?)').run(id, now(), kind, state, cause);

export const row = (id) => db.prepare('SELECT * FROM logins WHERE id = ?').get(id) ?? null;
export const rows = () => logins.ids().map(row).filter(Boolean);
/** logins that may act on LinkedIn (KTD17: an added login only after its first reads) */
export const cleared = () => db.prepare('SELECT id FROM logins WHERE cleared_at IS NOT NULL').all().map((r) => r.id).filter((id) => logins.ids().includes(id));

/** the login a page or a command acts or looks as: the one chosen, else this process's, else the only one that may act;
 *  null when there are several and nobody said which */
export function acting(chosen = null) {
  const id = chosen || logins.current();
  if (id) return logins.get(id).id;
  const c = cleared();
  return c.length === 1 ? c[0] : null;
}

// ---------------------------------------------------------------- resting because another login was restricted
/** LinkedIn restricted one login: the others rest too (data/logins.json restOthersHours; 0 = they carry on) */
export function restOthers(by, why) {
  const hours = logins.registry().restOthersHours;
  if (!hours) return null;
  const until = new Date(Date.now() + hours * 3600000).toISOString();
  for (const id of logins.ids().filter((x) => x !== by)) {
    if ((row(id)?.rest_until ?? '') >= until) continue;
    db.prepare('UPDATE logins SET rest_until = ?, rest_by = ? WHERE id = ?').run(until, by, id);
    event(id, 'rest', null, `${by}: ${why}`);
  }
  return until;
}
/** the rest in force for a login: { until, by }, or null */
export function resting(id) {
  const r = row(id);
  return r?.rest_until && r.rest_until > now() ? { until: r.rest_until, by: r.rest_by } : null;
}
/** the owner lifts a rest; the login's own cooldown, if it has one, stays */
export function liftRest(id) {
  if (!resting(id)) return false;
  db.prepare('UPDATE logins SET rest_until = NULL, rest_by = NULL WHERE id = ?').run(id);
  event(id, 'rest_lifted');
  return true;
}
