// The one policy: may this kind of browser work run now? (docs/design/control-plane.md §3.1)
// Used by the conductor before it starts anything, and by every task at its safe steps (check()).
// Every answer is for one login: args.__login, else this process's. 'web' (company websites) needs none.
// Order: may this login act at all → paused by you → resting for another login → off the agenda → held/paused → LinkedIn cooldown → limits → quiet window → page budget →
// kind-specific (invitations: caps + spacing) → stop flag of the running work item (preempt / cancel).
//   kinds: invite (alias connect) · people · companies · posts · jobs · network · assets · person-posts · adhoc
//   args the conductor passes: __work (queue id), __override (Do now: ignores hold/pause, not cooldown),
//   ignoreQuiet, source ('button' skips the invitation spacing)
import { readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { open } from '../db.js';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import * as logins from '../logins.js';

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
  const [pace, qt, inv, queue, alw, state] = await Promise.all([fresh('pacing.js'), fresh('quota.js'), fresh('control/invitations.js'), import('./queue.js'), fresh('control/allowances.js'), fresh('logins/state.js')]);
  deps = { pace, qt, inv, queue, alw, state };
  depsAt = Date.now();
  return deps;
}
// own read connections (one each per policy instance) for counters
let peopleDb = null;
let companiesDb = null;
const pdb = () => (peopleDb ??= open('people.db'));
const cdb = () => (companiesDb ??= open('companies.db'));
const viewsToday = (login) => {
  try {
    return cdb().prepare('SELECT sum(n) n FROM login_page_views WHERE day = ? AND login = ?').get(new Date().toLocaleDateString('sv-SE'), login).n ?? 0;
  } catch {
    return 0;
  }
};

export const KINDS = ['invite', 'people', 'companies', 'posts', 'jobs', 'network', 'assets', 'person-posts', 'adhoc', 'web'];
const ALIAS = { connect: 'invite' };
const LINKEDIN = new Set(KINDS.filter((k) => k !== 'web')); // 'web' = company websites in our own headless browser (no LinkedIn)
const BATCH = new Set(['people', 'companies', 'posts', 'assets', 'person-posts']); // long batches stop a few minutes before a quiet window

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
async function budgetFor(kind, alw, login) {
  try {
    return await alw.pageCapFor(kind, login);
  } catch {
    return kind === 'companies' ? json('config/company-searches.json').defaults?.dailyPageBudget ?? 300 : json('config/people-searches.json').dailyPageBudget ?? 260;
  }
}

/** what stands in this login's way before any limit is looked at: { reason, until? } or null */
function loginSays(login, kind, args, state) {
  const r = state.row(login);
  // which account is signed in comes before everything else (args.__account: the look itself)
  const acc = args.__account ? null : state.accountState(login);
  if (acc) return { reason: acc.reason };
  // an added login only reads until its first reads are done (args.__first: src/logins/first-run.js)
  if (!r?.cleared_at && !(kind === 'network' && args.__first)) return { reason: 'first run: this login only reads until its first reads are done' };
  const p = state.pausedLogin(login);
  if (p && !args.__override) return { reason: `this login is paused${p.why && p.why !== 'paused by you' ? ` (${p.why})` : ''}` };
  if (kind === 'invite' && login !== logins.FIRST && !logins.registry().dealFlowDeskConfirmed) return { reason: 'waiting for your word that deal-flow-desk has the new shared-account.js (dealFlowDeskConfirmed in data/logins.json)' };
  const rest = state.resting(login);
  if (rest) return { reason: `resting: LinkedIn restricted ${logins.labelOf(rest.by)}`, until: rest.until };
  return null;
}

/** { ok, reason, until? } for starting or continuing `kind` now */
export async function can(kind, args = {}) {
  kind = ALIAS[kind] ?? kind;
  const { pace, qt, inv, queue, alw, state } = await load();
  const login = LINKEDIN.has(kind) ? logins.must(args.__login, 'work on LinkedIn') : null;
  if (login) {
    const no = loginSays(login, kind, args, state);
    if (no) return { ok: false, ...no };
  }
  if (!args.__override) {
    const h = held(kind);
    if (h) return { ok: false, reason: h };
  }
  if (LINKEDIN.has(kind)) {
    // the first login's browser is shared with the deal-flow-desk project: its conductor names itself in this lock file while it runs
    if (login === logins.FIRST) try {
      const lf = path.join(os.homedir(), '.linkedin-browser.lock');
      if (existsSync(lf)) {
        const l = JSON.parse(readFileSync(lf, 'utf8'));
        let live = false;
        try { process.kill(l.pid, 0); live = true; } catch (e) { live = e.code === 'EPERM'; }
        if (live && l.owner && l.owner !== 'account-intelligence-desk') return { ok: false, reason: `browser locked by ${l.owner}` };
      }
    } catch { /* an unreadable lock never blocks */ }
    const cd = pace.cooldown(login);
    if (cd) return { ok: false, reason: `LinkedIn cooldown (${cd.reason})`, until: cd.until };
  }
  if (kind === 'people') {
    const lim = pace.peopleLimit(login);
    if (lim) return { ok: false, reason: 'monthly people limit', until: lim.until };
    const qw = qt.why('people', login);
    if (qw) return { ok: false, reason: `monthly plan: ${qw}` };
  }
  // quiet windows make LinkedIn activity look human; company websites (kind 'web') are not LinkedIn, so they read on
  if (!args.ignoreQuiet && LINKEDIN.has(kind)) {
    // Never skipped, however far behind the day's pace is (config/pacing.json, docs/OPERATIONS.md): catching up only
    // shortens the rests between batches (allowances.js).
    const q = pace.quietNow(undefined, null, login);
    if (q) return { ok: false, reason: `${q.label} quiet window`, until: q.until };
    if (BATCH.has(kind) && pace.minutesToQuiet(undefined, null, login) < 4) return { ok: false, reason: 'quiet window starting' };
  }
  if (BATCH.has(kind) || kind === 'network') {
    const n = viewsToday(login);
    const b = await budgetFor(kind, alw, login);
    if (n >= b) return { ok: false, reason: `daily page budget used (${n}/${b})` };
  }
  if (kind === 'invite') {
    const why = inv.blocked(pdb(), pace.cooldown(login), login);
    if (why) return { ok: false, reason: why };
    if (args.source !== 'button') {
      // today's catch-up target and the gap that fits it in the time left (allowances.js)
      const a = await alw.invites(null, login).catch(() => null);
      if (a && args.source === 'fill' && a.left <= 0) return { ok: false, reason: `today's ${a.target} invitations sent` };
      const s = inv.spacing(pdb(), a?.gapMinutes, login);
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
export async function canInvite(source = null, login = null) {
  return can('invite', { source, ignoreQuiet: true, __login: login });
}
