// What the system process does for the logins: keep a row for each, start their workers and start one again when it is gone.
// Loaded with fresh(). A worker is started again only when its process is gone (or its number belongs to another process
// now), never because its heartbeat is late: at most every three minutes and three times in half an hour.
import path from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import { pidOf, holderOf, startRole } from '../proc.js';
import * as logins from '../logins.js';
import * as Q from '../control/queue.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const MIN = 60000;

/** two logins turned out to be in conversation with one person: the owner is told once, with the company and both logins */
export async function tellOverlaps(notify) {
  if (logins.ids().length < 2) return;
  const [{ owner }, cs] = await Promise.all([fresh('people-store.js'), fresh('company-store.js')]);
  for (const x of owner.untold()) {
    const c = x.company ? (await cs.companiesByKey()).get(x.company)?.name ?? null : null;
    notify(`${x.labels.join(' and ')} are both in conversation with someone${c ? ` at ${c}` : ''}. Nobody writes to them until you choose who carries on: Outreach, Overlaps.`, true, 'Two logins, one person');
  }
}

export async function watch({ say, notify }) {
  if (existsSync(path.join(root, 'data', 'conductor.stop'))) return; // everything is being stopped
  await tellOverlaps(notify).catch((e) => say(`overlaps: ${e.message}`));
  const state = await fresh('logins/state.js');
  logins.register(Q.db); // a login added to data/logins.json gets its row
  for (const l of logins.all()) {
    if (!l.browser) continue;
    const r = state.row(l.id);
    let gone = !pidOf(logins.lockOf(l.id));
    if (!gone && Date.now() - new Date(r.heartbeat ?? 0) > state.NO_SIGNAL_AFTER) gone = !(await holderOf(logins.lockOf(l.id)));
    if (!gone) continue;
    if (!l.enabled) {
      state.set(l.id, 'stopped', 'switched_off');
      continue;
    }
    // its half-done work: closed here only when its broker is gone too; a broker still at it is followed by the next worker
    const w = Q.running(l.id);
    if (w && !(await fetch(`http://127.0.0.1:${l.ports.api}/status`, { signal: AbortSignal.timeout(3000) }).catch(() => null))) {
      Q.finish(w.id, { ok: false, error: 'interrupted' });
      say(`#${w.id} ${w.kind} of ${l.id}: interrupted, its worker and browser connection are gone`);
    }
    if (r.state === 'waiting_for_person' && r.cause === 'keeps_stopping') continue;
    const times = JSON.parse(r.restarts ?? '[]').filter((t) => Date.now() - new Date(t) < 30 * MIN);
    if (times.length && Date.now() - new Date(times.at(-1)) < 3 * MIN) continue;
    if (times.length >= 3) {
      state.set(l.id, 'waiting_for_person', 'keeps_stopping');
      notify(`${l.label}: ${state.CAUSES.keeps_stopping[0]}. ${state.CAUSES.keeps_stopping[1]}.`, true);
      continue;
    }
    Q.db.prepare('UPDATE logins SET restarts = ? WHERE id = ?').run(JSON.stringify([...times, new Date().toISOString()]), l.id);
    state.set(l.id, 'stopped');
    const pid = startRole('--login', l.id);
    say(`the worker of ${l.id} was not running: started it (pid ${pid})`);
  }
}
