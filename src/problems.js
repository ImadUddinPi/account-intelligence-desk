// What is wrong right now, in plain words, for the dashboard banner and `npm run status`.
// Read-only: log tails, marker files and the shared-account ledger. Nothing here opens a page or calls an API.
import path from 'node:path';
import { existsSync, readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root } from './settings.js';
import { codeStamp } from './stamp.js';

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
const alive = (lock) => {
  try {
    process.kill(Number(readFileSync(data(lock), 'utf8')), 0);
    return true;
  } catch {
    return false;
  }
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
  const fails = new Map();
  let lastOk = null;
  for (const l of tailLines(data('control.log'))) {
    const t = stampOf(l);
    if (t == null || t < since) continue;
    const m = l.match(/search failed for (.+?): (Brave|Exa|Companies House)[ :]*(\d{3})?/i);
    if (m) {
      const k = `${m[2]} ${m[3] ?? 'error'}`;
      const e = fails.get(k) ?? { n: 0, last: 0, names: new Set() };
      e.n++;
      e.last = Math.max(e.last, t);
      e.names.add(m[1]);
      fails.set(k, e);
    } else if (/search (ok|done)|searched /i.test(l)) lastOk = t;
  }
  for (const [k, e] of fails) {
    const code = Number(k.split(' ')[1]);
    const at = new Date(e.last).toTimeString().slice(0, 5);
    out.push({ level: 'bad', text: `${k}: ${e.n} failed search(es) in ${hours} h across ${e.names.size} account(s), last at ${at}${HINT[code] ? ` (${HINT[code]})` : ''}` });
  }

  // the conductor is the only starter of browser work
  if (!alive('conductor.lock')) out.push({ level: 'bad', text: 'the conductor is not running: nothing will start (node scripts/conductor.js)' });

  // LinkedIn limit markers (own or the other system's)
  try {
    const inv = await fresh('control/invitations.js');
    const cl = inv.connectLimit?.();
    if (cl) out.push({ level: 'bad', text: `LinkedIn invitation limit marker is set${cl.until ? ` until ${cl.until}` : ''}${cl.reason ? `: ${cl.reason}` : ''}` });
  } catch {}
  try {
    const pl = (await fresh('pacing.js')).peopleLimit?.();
    if (pl) out.push({ level: 'bad', text: `LinkedIn page-view limit marker is set${pl.until ? ` until ${pl.until}` : ''}` });
  } catch {}

  // the shared weekly ceiling across both systems
  try {
    const sa = await fresh('control/shared-account.js');
    const ps = await fresh('people-store.js');
    const own = ps.connectCounts?.().week ?? 0;
    const L = sa.ledger(own);
    if (L.left <= 0) out.push({ level: 'warn', text: `shared weekly invitation ceiling reached: ${L.combined7d} of ${L.weekCeiling} (${L.peers.map((p) => `${p.name} ${p.sent}`).join(', ')} + this system ${own})` });
    else if (L.left <= 10) out.push({ level: 'warn', text: `shared weekly invitations nearly used: ${L.left} left of ${L.weekCeiling}` });
  } catch {}

  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'bad' ? -1 : 1));
}
