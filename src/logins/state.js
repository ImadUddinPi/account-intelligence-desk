// The state of each login (tables logins and login_events in control.db), loaded with fresh() so it can change without a
// restart. This file answers which logins may act; src/logins.js knows only the registry file.
import { db } from '../control/queue.js';
import * as logins from '../logins.js';

export const row = (id) => db.prepare('SELECT * FROM logins WHERE id = ?').get(id) ?? null;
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
