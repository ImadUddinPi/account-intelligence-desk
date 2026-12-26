// One card per login for the Operations page and `npm run status`: its state, what it does now, what it used of its own
// limits, how old its last complete reads are, and what it holds. Reads databases only.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import * as logins from '../logins.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);

export async function cards() {
  const [state, ps, cs, as, Q, alw] = await Promise.all([fresh('logins/state.js'), fresh('people-store.js'), fresh('company-store.js'), fresh('accounts/store.js'), import('../control/queue.js'), fresh('control/allowances.js')]);
  const one = (db, sql, ...a) => db.prepare(sql).get(...a);
  return Promise.all(logins.ids().map(async (id) => {
    const v = state.view(id);
    if (!v) return null;
    const w = Q.running(id);
    const caps = ps.inv.caps(ps.db, id);
    const sent = ps.connectCounts(id);
    const day = await alw.summary(id).catch(() => null);
    const q = Q.queued(id);
    return {
      ...v,
      job: w ? { id: w.id, kind: w.kind, since: w.started_at } : null,
      next: !w && q[0] ? { kind: q[0].kind, waiting: q[0].waiting ?? null, n: q.length } : null,
      invitations: { today: sent.today, today_cap: day?.invites?.target ?? caps.day, week: sent.week, week_cap: caps.week, ramp: caps.ramp ?? null },
      pages: { today: cs.viewsToday(id), cap: day?.pages?.cap ?? null },
      reads: {
        connections: one(ps.db, 'SELECT max(finished_at) t FROM inventory_reads WHERE complete = 1 AND login = ?', id).t ?? null,
        sent: one(ps.db, 'SELECT max(last_on_sent) t FROM person_login WHERE login = ?', id).t ?? null,
        conversations: one(ps.db, `SELECT max(finished_at) t FROM conversation_reads WHERE complete = 1 AND mode = 'read' AND login = ?`, id).t ?? null,
      },
      holds: { people: one(ps.db, 'SELECT count(*) n FROM person_owner WHERE login = ?', id).n, companies: one(as.db, 'SELECT count(*) n FROM accounts WHERE login = ?', id).n },
    };
  })).then((l) => l.filter(Boolean));
}
