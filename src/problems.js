// What is wrong right now, in plain words, for the dashboard banner and `npm run status`.
// Read-only: log tails, marker files and the shared-account ledger. Nothing here opens a page or calls an API.
import path from 'node:path';
import { existsSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root } from './settings.js';
import { codeStamp } from './stamp.js';
import * as logins from './logins.js';
import { pidOf } from './proc.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const data = (f) => path.join(root, 'data', f);

/** the last `bytes` of a text file, as lines */
function tailLines(file, bytes = 262144) {
  if (!existsSync(file)) return [];
  const size = statSync(file).size;
  const len = Math.min(size, bytes);
  const buf = Buffer.alloc(len);
  const fd = openSync(file, 'r');
  readSync(fd, buf, 0, len, size - len);
  closeSync(fd);
  return buf.toString('utf8').split('\n').filter(Boolean);
}
const stampOf = (l) => {
  const m = l.match(/^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)/); // control.log writes local time
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : null;
};

const HINT = {
  401: 'the key is rejected: check data/secrets.json',
  402: 'the quota or plan is used up: top up or wait for the monthly reset',
  429: 'rate limited: the lane is going too fast',
};

/** [{ level: 'bad'|'warn', text }]  most serious first */
export async function problems({ hours = 24 } = {}) {
  const out = [];
  const since = Date.now() - hours * 3600e3;

  // search lanes: failures in the control log, grouped by provider and HTTP status
  // a failure only counts if no search has worked since it (the lane retries every 15 minutes)
  const fails = new Map();
  const all = [];
  let lastOk = 0;
  for (const l of tailLines(data('control.log'))) {
    const t = stampOf(l);
    if (t == null || t < since) continue;
    const m = l.match(/search failed for (.+?): (Serper|Brave|Exa|Companies House)[ :]*(\d{3})?/i);
    if (m) all.push({ t, name: m[1], k: `${m[2]} ${m[3] ?? 'error'}` });
    else if (/ search: (focus|watch)/i.test(l)) lastOk = Math.max(lastOk, t);
  }
  for (const f of all.filter((x) => x.t > lastOk)) {
    const e = fails.get(f.k) ?? { n: 0, last: 0, names: new Set() };
    e.n++;
    e.last = Math.max(e.last, f.t);
    e.names.add(f.name);
    fails.set(f.k, e);
  }
  for (const [k, e] of fails) {
    const code = Number(k.split(' ')[1]);
    const at = new Date(e.last).toTimeString().slice(0, 5);
    out.push({ level: 'bad', text: `${k}: ${e.n} failed search(es) in ${hours} h across ${e.names.size} account(s), last at ${at}${HINT[code] ? ` (${HINT[code]})` : ''}` });
  }

  try {
    out.push(...(await fresh('config-check.js')).configProblems());
  } catch {}

  // the system process, and each login that needs somebody or has gone quiet
  try { // memory warning raised by src/control/lanes.js: shown while it is less than an hour old
    const mw = JSON.parse((await fresh('control/queue.js')).kvGet('memoryWarning') ?? 'null');
    if (mw && Date.now() - new Date(mw.at).getTime() < 3600000) out.push({ level: 'warn', text: `memory: ${mw.what}. ${mw.control ? 'Restart the system (npm run stop, npm start).' : 'The browser connection needs a restart (npm run stop, npm start) and an Allow click.'}` });
  } catch {}
  if (!pidOf(logins.systemLock)) out.push({ level: 'bad', text: 'the system process is not running: no dashboard, research or backup (npm start)' });
  try {
    const st = await fresh('logins/state.js');
    const name = (l) => (logins.ids().length > 1 ? `${l.label}: ` : '');
    for (const l of logins.workable().map((x) => st.view(x.id))) {
      if (l.paused) continue; // the owner's own choice
      if (l.silent) out.push({ level: 'bad', text: `${name(l)}no signal from its worker since ${l.silent.since ? new Date(l.silent.since).toTimeString().slice(0, 5) : 'the start'} (last: ${l.silent.last})` });
      else if (l.state === 'waiting_for_person') out.push({ level: 'bad', text: `${name(l)}${l.cause_text ?? 'waiting for a person'}${l.do ? `: ${l.do}` : ''}` });
      const stuck = (await fresh('control/invitations.js')).stuck((await fresh('people-store.js')).db, l.id);
      if (stuck) out.push({ level: 'bad', text: `${name(l)}${stuck.text} (since ${new Date(stuck.since).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })})` });
      const lk = (await fresh('control/queue.js')).kvGet(`lookout:${l.id}`);
      if (lk && !lk.ok && lk.why && Date.now() - new Date(lk.since ?? lk.at).getTime() > 5 * 60000) out.push({ level: 'warn', text: `${name(l)}replies are not watched live: ${lk.why}. They are still read every few hours` });
      if (l.silent || l.state === 'waiting_for_person') continue;
      if (['browser_closed', 'offline', 'stopped'].includes(l.state)) out.push({ level: 'warn', text: `${name(l)}${l.state_label.toLowerCase()} since ${new Date(l.since).toTimeString().slice(0, 5)}` });
    }
  } catch {}

  // rows that must say which login they belong to and do not (scripts/migrate-logins.js, src/logins.js)
  try {
    const [ps, qt, Q] = await Promise.all([fresh('people-store.js'), fresh('quota.js'), import('./control/queue.js')]);
    const n = (db, sql) => db.prepare(`SELECT count(*) n FROM ${sql}`).get().n;
    const none = { invitations: n(ps.db, 'connect_queue WHERE login IS NULL'), messages: n(ps.db, `outreach_events WHERE login IS NULL AND kind IN ('pasted','sent','replied')`), 'page views': n(qt.db, 'quota WHERE login IS NULL'), 'work items': n(Q.db, `work WHERE login IS NULL AND kind <> 'web'`) };
    const bad = Object.entries(none).filter(([, k]) => k);
    if (bad.length) out.push({ level: 'bad', text: `rows without a login: ${bad.map(([k, v]) => `${v} ${k}`).join(', ')}` });
  } catch {} // the desk has not been opened yet

  // LinkedIn limit markers, per login (the first login's also from the other system)
  const working = await fresh('logins/state.js').then((m) => m.cleared()).catch(() => []);
  const of = (l) => (logins.ids().length > 1 ? `${logins.labelOf(l)}: ` : '');
  for (const l of working) try {
    const inv = await fresh('control/invitations.js');
    const cl = inv.connectLimit(l);
    if (cl) out.push({ level: 'bad', text: `${of(l)}LinkedIn invitation limit marker is set${cl.until ? ` until ${cl.until}` : ''}${cl.reason ? `: ${cl.reason}` : ''}` });
  } catch {}
  for (const l of working) try {
    const pl = (await fresh('pacing.js')).peopleLimit(l);
    if (pl) out.push({ level: 'bad', text: `${of(l)}LinkedIn page-view limit marker is set${pl.until ? ` until ${pl.until}` : ''}` });
  } catch {}

  // the shared weekly ceiling across both systems
  try {
    const sa = await fresh('control/shared-account.js');
    const ps = await fresh('people-store.js');
    const own = ps.connectCounts(logins.FIRST).week ?? 0; // only the first login is shared with deal-flow-desk
    const L = sa.ledger(own);
    if (L.left <= 0) out.push({ level: 'warn', text: `shared weekly invitation ceiling reached: ${L.combined7d} of ${L.weekCeiling} (${L.peers.map((p) => `${p.name} ${p.sent}`).join(', ')} + this system ${own})` });
    else if (L.left <= 10) out.push({ level: 'warn', text: `shared weekly invitations nearly used: ${L.left} left of ${L.weekCeiling}` });
  } catch {}

  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'bad' ? -1 : 1));
}
