// The one policy: may this kind of browser work run now? (docs/design/control-plane.md §3.1)
// Used by the conductor before it starts anything, and by every task at its safe steps (check()).
// Order: off the agenda → held/paused → LinkedIn cooldown → limits → quiet window → page budget →
// kind-specific (invitations: caps + spacing) → stop flag of the running work item (preempt / cancel).
//   kinds: invite (alias connect) · people · companies · posts · jobs · network · assets · adhoc
//   args the conductor passes: __work (queue id), __override (Do now: ignores hold/pause, not cooldown),
//   ignoreQuiet, source ('button' skips the invitation spacing)
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const json = (rel, d = {}) => {
  try {
    return JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
  } catch {
    return d;
  }
};

// dependencies, re-imported at most every 5 minutes so edits apply without restarts (and long-lived
// processes don't pile up module copies)
let deps = null;
let depsAt = 0;
async function load() {
  if (deps && Date.now() - depsAt < 5 * 60000) return deps;
  const [pace, qt, inv, queue, alw] = await Promise.all([fresh('pacing.js'), fresh('quota.js'), fresh('control/invitations.js'), import('./queue.js'), fresh('control/allowances.js')]);
  deps = { pace, qt, inv, queue, alw };
  depsAt = Date.now();
  return deps;
}
// own read connections (one each per policy instance) for counters
let peopleDb = null;
let companiesDb = null;
const pdb = () => (peopleDb ??= new DatabaseSync(path.join(root, 'data', 'people.db')));
const cdb = () => (companiesDb ??= new DatabaseSync(path.join(root, 'data', 'companies.db')));
const viewsToday = () => {
  try {
    return cdb().prepare('SELECT n FROM page_views WHERE day = ?').get(new Date().toLocaleDateString('sv-SE'))?.n ?? 0;
  } catch {
    return 0;
  }
};

export const KINDS = ['invite', 'people', 'companies', 'posts', 'jobs', 'network', 'assets', 'adhoc', 'web'];
const ALIAS = { connect: 'invite' };
const LINKEDIN = new Set(KINDS.filter((k) => k !== 'web')); // 'web' = company websites in our own headless browser (no LinkedIn)
const BATCH = new Set(['people', 'companies', 'posts', 'assets']); // long batches stop a few minutes before a quiet window

/** how far behind its pace today's work is for this kind (0 = on pace or ahead, 0.3 = 30% of the day's allowance behind) */
async function restPressure(kind, alw) {
  try {
    if (kind === 'invite') {
      const a = await alw.invites();
      // behind when the invitations still to send would not fit into the active time left at a normal gap
      return a.left > 0 && a.minutesLeft < a.left * 15 ? Math.min(1, 1 - a.minutesLeft / (a.left * 15)) : 0;
    }
    return (await alw.pages()).behind;
  } catch {
    return 0;
  }
}

/** held / paused / off for this kind? → reason or null */
function held(kind) {
  // aliases: 'connect' = invitations; pausing 'assets' (account research) also pauses its website lane 'web'
  const also = (list) => list.includes(kind) || (kind === 'invite' && list.includes('connect')) || (kind === 'web' && list.includes('assets'));
  const off = json('config/work.json').off ?? [];
  if (also(off)) return `${kind} is off the agenda (config/work.json)`;
  const p = json('data/pause.json', null);
  if (!p) return null;
  const k = p.kinds ?? ['all'];
  if (k.includes('all')) return p.reason === 'now' || p.reason === 'hold' ? 'on hold' : `paused (${p.reason ?? 'pause.json'})`;
  if (also(k)) return `${kind} paused`;
  return null;
}

// today's page budget for a kind: the base budget plus catch-up for days the computer was off (allowances.js)
async function budgetFor(kind, alw) {
  try {
    return await alw.pageCapFor(kind);
  } catch {
    return kind === 'companies' ? json('config/company-searches.json').defaults?.dailyPageBudget ?? 300 : json('config/people-searches.json').dailyPageBudget ?? 260;
  }
}

/** { ok, reason, until? } for starting or continuing `kind` now */
export async function can(kind, args = {}) {
  kind = ALIAS[kind] ?? kind;
  const { pace, qt, inv, queue, alw } = await load();
  if (!args.__override) {
    const h = held(kind);
    if (h) return { ok: false, reason: h };
  }
  if (LINKEDIN.has(kind)) {
    // the browser is shared with the deal-flow-desk project: its conductor names itself in this lock file while it runs
    try {
      const lf = path.join(process.env.USERPROFILE ?? '', '.linkedin-browser.lock');
      if (existsSync(lf)) {
        const l = JSON.parse(readFileSync(lf, 'utf8'));
        let live = false;
        try { process.kill(l.pid, 0); live = true; } catch (e) { live = e.code === 'EPERM'; }
        if (live && l.owner && l.owner !== 'account-intelligence-desk') return { ok: false, reason: `browser locked by ${l.owner}` };
      }
    } catch { /* an unreadable lock never blocks */ }
    const cd = pace.cooldown();
    if (cd) return { ok: false, reason: `LinkedIn cooldown (${cd.reason})`, until: cd.until };
  }
  if (kind === 'people') {
    const lim = pace.peopleLimit();
    if (lim) return { ok: false, reason: 'monthly people limit', until: lim.until };
    const qw = qt.why('people');
    if (qw) return { ok: false, reason: `monthly plan: ${qw}` };
  }
  // quiet windows make LinkedIn activity look human; company websites (kind 'web') are not LinkedIn, so they read on
  if (!args.ignoreQuiet && LINKEDIN.has(kind)) {
    // Rest is a judgment, not a fixed clock. The night sleep is firm (a person sleeps); the daytime breaks (lunch,
    // evening) are skipped when today's work is behind its pace, and the last 45 minutes of the night are
    // open when it is far behind. Everything else (cooldown, limits, budgets) is checked separately.
    const q = pace.quietNow();
    const behind = q || (BATCH.has(kind) && pace.minutesToQuiet() < 4) ? await restPressure(kind, alw) : 0;
    if (q) {
      const minsToEnd = (new Date(q.until).getTime() - Date.now()) / 60000;
      const skip = q.label === 'night' ? behind >= 0.25 && minsToEnd <= 45 : behind >= 0.12;
      if (!skip) return { ok: false, reason: `${q.label} quiet window`, until: q.until };
    } else if (BATCH.has(kind) && pace.minutesToQuiet() < 4 && behind < 0.12) return { ok: false, reason: 'quiet window starting' };
  }
  if (BATCH.has(kind) || kind === 'network') {
    const n = viewsToday();
    const b = await budgetFor(kind, alw);
    if (n >= b) return { ok: false, reason: `daily page budget used (${n}/${b})` };
  }
  if (kind === 'invite') {
    const why = inv.blocked(pdb(), pace.cooldown());
    if (why) return { ok: false, reason: why };
    if (args.source !== 'button') {
      // today's catch-up target and the gap that fits it in the time left (allowances.js)
      const a = await alw.invites().catch(() => null);
      if (a && args.source === 'fill' && a.left <= 0) return { ok: false, reason: `today's ${a.target} invitations sent` };
      const s = inv.spacing(pdb(), a?.gapMinutes);
      if (!s.ok) return { ok: false, reason: `spacing: next invitation in ${Math.ceil(s.waitMs / 60000)} min`, until: new Date(Date.now() + s.waitMs).toISOString() };
    }
  }
  if (args.__work) {
    const f = queue.stopFlag(args.__work);
    if (f) return { ok: false, reason: f };
  }
  return { ok: true, reason: null };
}

/** for tasks at their safe steps: reason to stop now, or null to carry on */
export async function check(kind, args = {}) {
  const r = await can(kind, args);
  return r.ok ? null : r.reason;
}

/** for invitations sent inside another task's page (in-place on a People tab): same rules as an invite item */
export async function canInvite(source = null) {
  return can('invite', { source, ignoreQuiet: true });
}
