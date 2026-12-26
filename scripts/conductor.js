// The conductor: the only processes that start work in a browser (docs/design/control-plane.md). It runs in one of two roles.
//
//   node scripts/conductor.js --system          one for the whole system; needs no browser. It serves the dashboard, runs the
//     lanes that need no LinkedIn (src/control/lanes.js systemLanes), backs up, and starts and watches the workers.
//   node scripts/conductor.js --login L1        one per login: its worker. Every ~20 s it
//     1. follows its running work item (its broker's /job), records the result, and asks it to stop at its next safe step
//        when something clearly more urgent is due (preempt); the task returns with its progress stored
//     2. puts due work into the queue (data/control.db), all of it in this login's name:
//          timetable  config/plan.json entries                       priority 30 (job sweeps 40)
//          invites    the next due invitation (your clicks, network plan, daily fill)    10 / 20
//          batches    companies / people / posts with something pending, in turns, with rests   50 (posts 90)
//          Do now     scripts/now.js and the dashboard enqueue directly                       10
//     3. starts the most urgent queued item the policy allows (src/control/policy.js)
//     It also keeps its broker and its browser up (src/logins/worker.js) and plans the daily fill every 20 minutes.
//   With neither it runs scripts/start.js, which starts all of them.   --shadow (with --login): decide and log, start nothing
// This file loads once per process: what one login does belongs in modules loaded with fresh().
// Stop: npm run stop. Log: data/control.log
import { spawn } from 'node:child_process';
import { existsSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { root } from '../src/settings.js';
import { codeStamp } from '../src/stamp.js';
import { timed } from '../src/diag.js';
import { startWebHost } from '../src/web-host.js';
import { rotate } from '../src/upkeep.js';
import { FLAGS } from '../src/node-flags.js';
import { startedAt, takeLock } from '../src/proc.js';
import * as logins from '../src/logins.js';

const SYSTEM = process.argv.includes('--system');
const named = process.argv.indexOf('--login');
if (!SYSTEM && named < 0) {
  await import('./start.js');
  process.exit(0);
}
const LOGIN = SYSTEM ? null : logins.get(process.argv[named + 1]).id;
if (SYSTEM) delete process.env.AID_LOGIN; // it acts for nobody: every act there names its login
else process.env.AID_LOGIN = LOGIN; // this process, its broker and every job act for it (src/logins.js)
if (LOGIN && !logins.hasBrowser(LOGIN)) {
  console.log(`${LOGIN} has no browser in data/logins.json: nothing to run`);
  process.exit(0);
}
const SHADOW = process.argv.includes('--shadow');
const PORTS = LOGIN ? logins.get(LOGIN).ports : null;
const base = PORTS ? `http://127.0.0.1:${PORTS.api}` : null;
const dataDir = path.join(root, 'data');
const stopFile = path.join(dataDir, 'conductor.stop'); // written and taken away by scripts/stop.js, so every process sees it
if (existsSync(stopFile)) {
  console.log('everything is being stopped (data/conductor.stop): not started');
  process.exit(0);
}
const lockFile = SHADOW ? path.join(dataDir, 'conductor-shadow.lock') : SYSTEM ? logins.systemLock : logins.lockOf(LOGIN);
if (!(await takeLock(lockFile))) {
  console.log(`already running: ${path.relative(root, lockFile)}`);
  process.exit(0);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// POST /wake on this login's wake port ends the wait at once (Connect clicks, "Do now", a finished job); the loop keeps its normal cadence otherwise
let wakeNow = null;
const sleepOrWake = (ms) => new Promise((r) => {
  const t = setTimeout(done, ms);
  wakeNow = done;
  function done() { clearTimeout(t); wakeNow = null; r(); }
});
if (PORTS) try {
  const { createServer } = await import('node:http');
  const srv = createServer((req, res) => { wakeNow?.(); res.writeHead(204); res.end(); });
  srv.on('error', () => {});
  srv.listen(PORTS.wake, '127.0.0.1');
} catch {}
const rand = (a, b) => a + Math.random() * (b - a);
const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);

const Q = await import(pathToFileURL(path.join(root, 'src', 'control', 'queue.js')).href);
const TAG = SYSTEM ? '[system] ' : logins.ids().length > 1 ? `[${LOGIN}] ` : '';
const say = (s) => Q.log(`${SHADOW ? '[shadow] ' : ''}${TAG}${s}`);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));

// a failing dashboard route is logged and does not end the conductor
process.on('uncaughtException', (e) => say(`error: ${e.stack?.split('\n').slice(0, 3).join(' | ')}`));
process.on('unhandledRejection', (e) => say(`rejection: ${e?.message ?? e}`));

// ---------------------------------------------------------------- modules, refreshed every few minutes (edits apply)
let M = null;
let mAt = 0;
async function mods() {
  if (M && Date.now() - mAt < 5 * 60000) return M;
  const [policy, sched, pace, cp, alw] = await Promise.all([fresh('control/policy.js'), fresh('scheduler.js'), fresh('pacing.js'), fresh('tasks/connect-people.js'), fresh('control/allowances.js')]);
  M = { policy, plan: LOGIN ? sched.plan(LOGIN) : null, pace, cp, alw };
  mAt = Date.now();
  return M;
}

// ---------------------------------------------------------------- what each background kind still has to do
const json = (rel, d = {}) => {
  try {
    return JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
  } catch {
    return d;
  }
};
const PENDING = {
  // each takes the login that would do it: later rules about who reads what live in those functions
  async posts() {
    const names = (json('config/post-searches.json').queries ?? []).map((q) => q.name);
    let done = new Set();
    try {
      const db = new DatabaseSync(path.join(dataDir, 'posts.db'), { readOnly: true });
      done = new Set(db.prepare('SELECT DISTINCT query FROM post_queries WHERE error IS NULL').all().map((x) => x.query));
      db.close();
    } catch {}
    return names.filter((n) => !done.has(n)).length;
  },
  async companies() {
    const cs = await fresh('company-store.js');
    const cpl = await fresh('company-plan.js');
    const cfg = cpl.loadConfig();
    const q = cpl.plan(cs.queryStats(), cfg).filter((x) => x.status === 'pending').length;
    const e = cfg.campaign?.enrich === false ? 0 : (await cs.toEnrich(cfg.defaults?.enrichMinScore ?? 30, 1000)).length;
    return q + e;
  },
  async people() {
    const ps = await fresh('people-store.js');
    return (await ps.toVisit(json('config/people-searches.json'), 100000, LOGIN)).length;
  },
  // account research (Phase B): pool companies whose About / Posts / Jobs research is due
  async assets() {
    return (await (await fresh('tasks/collect-assets.js')).due(1000, LOGIN)).length;
  },
};
const BATCH = {
  posts: { task: 'src/tasks/search-posts.js', args: () => ({ pending: true, max: 6 }), priority: Q.PRIORITY.posts },
  companies: { task: 'src/tasks/search-companies.js', args: () => ({ pending: true }), priority: Q.PRIORITY.batch },
  people: { task: 'src/tasks/search-people.js', args: () => ({ pending: true }), priority: Q.PRIORITY.batch },
  assets: { task: 'src/tasks/collect-assets.js', args: () => ({}), priority: Q.PRIORITY.batch },
};
const kindOf = Q.kindOf;
const clock = LOGIN ? Q.ofLogin(LOGIN) : null; // this login's rests and turns

// ---------------------------------------------------------------- this login's browser connection (broker)
async function status() {
  try {
    return await (await fetch(`${base}/status`, { signal: AbortSignal.timeout(8000) })).json();
  } catch {
    return null;
  }
}
let bridgeStartedAt = 0;
function startBridge() {
  if (Date.now() - bridgeStartedAt < 3 * 60000) return;
  bridgeStartedAt = Date.now();
  const logFile = logins.pathOf(LOGIN, 'bridge.log');
  rotate(logFile);
  const out = openSync(logFile, 'a');
  // the one-tab broker (docs/design/memory-plan.md, Phase C) when data/broker.enabled exists, otherwise the bridge; both answer
  // on the same port. An added login always gets the broker: only that one keeps to its own tab.
  const broker = LOGIN !== logins.FIRST || existsSync(path.join(dataDir, 'broker.enabled'));
  spawn(process.execPath, [...FLAGS.broker, path.join(root, 'src', broker ? 'broker.js' : 'bridge.js')], { cwd: root, env: { ...process.env, AID_LOGIN: LOGIN }, detached: true, stdio: ['ignore', out, out], windowsHide: true }).unref();
  say(`${broker ? 'broker' : 'bridge'} was not running: started it`);
}
let lastNotice = 0;
function notify(text, force = false, title = 'LinkedIn work paused') {
  if (!force && Date.now() - lastNotice < 20 * 60000) return;
  lastNotice = Date.now();
  say('notify: ' + text);
  if (LOGIN && logins.ids().length > 1) title = `${logins.labelOf(LOGIN)}: ${title}`;
  const t = text.replace(/'/g, "''");
  const ti = title.replace(/'/g, "''");
  spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command',
    `Add-Type -AssemblyName System.Windows.Forms; $n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true; $n.ShowBalloonTip(20000, '${ti}', '${t}', 'Info'); Start-Sleep 25; $n.Dispose()`],
    { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}
// ---------------------------------------------------------------- materialise due work
let lastFillPlan = 0;
let lastBatchLook = 0;
async function materialise() {
  const { plan, cp } = await mods();
  // timetable
  for (const { entry, key, time } of plan.dueEntries()) {
    const kind = entry.kind ?? kindOf(entry.task);
    const prio = entry.priority ?? (kind === 'jobs' ? Q.PRIORITY.jobs : Q.PRIORITY.schedule);
    const args = { ...(entry.args ?? {}), ...(kind === 'jobs' ? { ignoreQuiet: true } : {}) };
    if (!SHADOW) {
      Q.enqueue({ login: LOGIN, kind, task: entry.task, args, priority: prio, source: 'schedule', dedupe: `schedule:${entry.name}` });
      plan.markFired(key);
    }
    say(`timetable: ${entry.name} (${time}) queued`);
  }
  // daily fill plan (and the browser's own download folder, see src/browser.js) every 20 minutes
  if (Date.now() - lastFillPlan > 20 * 60000) {
    lastFillPlan = Date.now();
    await fetch(`${base}/api/ops/downloads-default`, { method: 'POST' }).catch(() => null);
    if (!SHADOW) {
      const r = await cp.planFill((s) => say(s), LOGIN).catch((e) => ({ note: 'fill plan failed: ' + e.message }));
      if (!r.planned && r.note && !/already planned/.test(r.note)) say(`fill: ${r.note}`);
    }
  }
  await (await fresh('control/lanes.js')).workerLanes({ Q, say, notify, mods, SHADOW, login: LOGIN });
  // the next due invitation, as its own work item (one open at a time)
  if (!Q.hasOpen('invite', LOGIN)) {
    const n = await cp.nextInvite(LOGIN);
    if (n.person) {
      const button = n.source === 'button';
      const args = { max: button ? Math.min(n.count ?? 1, 8) : 1, source: n.source, ...(button ? { ignoreQuiet: true } : {}) };
      if (!SHADOW) Q.enqueue({ login: LOGIN, kind: 'invite', task: 'src/tasks/connect-people.js', args, priority: button ? Q.PRIORITY.button : Q.PRIORITY.invite, source: n.source === 'fill' ? 'fill' : 'invite', dedupe: 'invite' });
      say(`invite due: ${n.person.name} (${n.source})`);
    }
  }
  // background batches: one queued at a time, in turns (config/pacing.json workMix), after the rest period
  if (Date.now() - lastBatchLook > 4 * 60000 && !Object.keys(BATCH).some((k) => Q.hasOpenBatch(k, LOGIN))) {
    lastBatchLook = Date.now();
    const restUntil = clock.get('batchRestUntil', 0);
    if (Date.now() >= restUntil) {
      const { policy, pace, alw } = await mods();
      const mix = (pace.loadPacing(LOGIN).workMix ?? ['companies', 'people', 'posts']).filter((k) => BATCH[k]);
      const turn = clock.get('batchTurn', 0);
      // a kind whose allowance is behind pace (e.g. the monthly people share after days off) goes first
      const first = await alw.behindKinds(LOGIN).catch(() => []);
      const order = [...first, ...mix.map((_, i) => mix[(turn + i) % mix.length]).filter((k) => !first.includes(k))];
      for (let i = 0; i < order.length; i++) {
        const k = order[i];
        const c = await policy.can(k, { __login: LOGIN });
        if (!c.ok) continue;
        const n = await PENDING[k]().catch(() => 0);
        if (n > 0) {
          if (!SHADOW) {
            Q.enqueue({ login: LOGIN, kind: k, task: BATCH[k].task, args: BATCH[k].args(), priority: BATCH[k].priority, source: 'runner', dedupe: `batch:${k}` });
            if (!first.includes(k)) clock.set('batchTurn', (mix.indexOf(k) + 1) % mix.length);
          }
          say(`batch: ${k} queued (${n} pending)`);
          break;
        }
      }
    }
  }
}

// ---------------------------------------------------------------- follow the running item
let follow = null; // { id, job, from }
const LOG_RE = /^posts[ :]|^jobs:|^assets |^companies |^people |^about[ :]|^search |read \d|seen \d|failed|budget|BLOCKED|stopping|connect |looked at the feed|people seen|accept check|invite tracker|network inventory|^“/;
async function followRunning() {
  const w = Q.running(LOGIN);
  if (!w) return (follow = null);
  if (!follow || follow.id !== w.id) follow = { id: w.id, job: w.bridge_job, from: 0 };
  const j = await fetch(`${base}/job?from=${follow.from}`, { signal: AbortSignal.timeout(10000) }).then((r) => r.json()).catch(() => null);
  if (!j) return;
  if (j.id !== follow.job || (w.instance && j.instance && j.instance !== w.instance)) {
    // the broker moved on (it was restarted, or runs someone else's job): this item is over
    Q.finish(w.id, { ok: false, error: 'interrupted' });
    say(`#${w.id} ${w.kind}: lost track of bridge job ${follow.job}`);
    follow = null;
    return;
  }
  for (const l of j.log) if (LOG_RE.test(l.trim())) say(`  #${w.id} ${l.trim()}`);
  follow.from = j.next;
  if (!j.done) {
    // preempt: something clearly more urgent is due and allowed → stop at the next safe step
    if (!w.preempt && !w.cancel) {
      const { policy } = await mods();
      for (const q of Q.queued(LOGIN)) {
        if (q.priority > w.priority - 20) break;
        if (q.not_before && q.not_before > new Date().toISOString()) continue;
        if ((await policy.can(q.kind, { ...q.args, __login: LOGIN, __override: q.source === 'now' })).ok) {
          if (Q.requestPreempt(w.id, `${q.kind} due (#${q.id})`)) say(`#${w.id} ${w.kind}: asked to stop at its next safe step for #${q.id} ${q.kind}`);
          break;
        }
      }
    }
    return;
  }
  const res = j.result ?? {};
  const cancelled = !!Q.get(w.id)?.cancel;
  Q.finish(w.id, { ok: !!j.ok, summary: res.summary ?? null, error: j.error ?? null, cancelled });
  say(`#${w.id} ${w.kind} ${j.ok ? 'done' : 'FAILED'}: ${res.summary ?? j.error ?? ''}`);
  follow = null;
  await (await fresh('logins/worker.js')).afterJob({ ...j, log: j.log.slice(-30) });
  if (BATCH[w.kind]) await afterBatch(w, j);
}

// rest after a batch that finished by itself; none after a preempted one (it simply continues later). When today's
// page allowance is behind pace (computer was off), rests shrink and long breaks are skipped (allowances.js).
async function afterBatch(w, j) {
  const advice = await (await mods()).alw.restAdvice(LOGIN).catch(() => ({ factor: 1, skipLong: false }));
  const preempted = !!Q.get(w.id)?.preempt;
  const interrupted = !j.ok || (j.result?.results ?? []).some((r) => /closed|disconnected/i.test(r.error ?? ''));
  let rest = 0;
  let why = '';
  if (preempted) why = 'preempted, continues after the urgent item';
  else if (interrupted) [rest, why] = [rand(2, 4), 'interrupted, retrying in'];
  else {
    const pc = json('config/pacing.json');
    let since = clock.get('batchesSinceLong', 0) + 1;
    const every = clock.get('longEvery', Math.round(rand(3, 5)));
    if (since >= every && !advice.skipLong) {
      [rest, why] = [rand(...(pc.longBreakMinutes ?? [40, 90])), 'long break'];
      since = 0;
      clock.set('longEvery', Math.round(rand(...(pc.longBreakEveryBatches ?? [3, 5]))));
    } else [rest, why] = [rand(...(pc.restMinutes?.[w.kind] ?? [10, 25])), since >= every ? 'catching up (long break skipped), resting' : 'resting'];
    clock.set('batchesSinceLong', since);
    if (advice.factor < 1) {
      rest *= advice.factor;
      why += ` (×${advice.factor.toFixed(2)}: today's pages behind pace)`;
    }
  }
  clock.set('batchRestUntil', Date.now() + rest * 60000);
  say(rest ? `${why} ${Math.round(rest)} min` : why);
}

// ---------------------------------------------------------------- start the most urgent allowed item
async function dispatch(st) {
  const { policy } = await mods();
  const nowIso = new Date().toISOString();
  for (const w of Q.queued(LOGIN)) {
    if (w.not_before && w.not_before > nowIso) {
      Q.setWaiting(w.id, `not before ${new Date(w.not_before).toLocaleTimeString()}`);
      continue;
    }
    const override = w.source === 'now';
    const c = await policy.can(w.kind, { ...w.args, __login: LOGIN, __override: override });
    if (!c.ok) {
      Q.setWaiting(w.id, c.reason);
      continue;
    }
    if (SHADOW) {
      say(`would start #${w.id} ${w.kind} ${w.task} (${w.source}, p${w.priority})`);
      return;
    }
    // __open: a linkedin.com address the broker opens in a tab of its own for this job
    const { __open = null, ...own } = w.args;
    const args = { ...own, __login: LOGIN, __work: w.id, ...(override ? { __override: true } : {}) };
    const r = await fetch(`${base}/run`, { method: 'POST', body: JSON.stringify({ login: LOGIN, open: __open, file: w.task, args, trigger: `${w.source}:${w.kind}#${w.id}` }) }).catch(() => null);
    if (r?.status === 202) {
      const { id, instance } = await r.json();
      Q.start(w.id, id, instance ?? null);
      say(`#${w.id} ${w.kind} started (${w.source}, p${w.priority}) ${w.task}`);
    } else Q.setWaiting(w.id, (await r?.json().catch(() => null))?.error ?? `the browser process said ${r?.status ?? 'nothing'}`);
    return;
  }
}

// ---------------------------------------------------------------- the two loops
const every = (ms, f) => { // on a clock of its own, so a long pass does not hold it up; a failure is logged, never the end
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try { await f(); } catch (e) { say(`error: ${e.stack?.split('\n').slice(0, 2).join(' | ') ?? e.message}`); } finally { busy = false; }
  };
  setInterval(run, ms);
  return run();
};
async function loop(tick) {
  while (!existsSync(stopFile)) {
    try {
      await timed('tick', tick);
    } catch (e) {
      say(`error: ${e.stack?.split('\n').slice(0, 2).join(' | ') ?? e.message}`);
    }
    await sleepOrWake(SHADOW ? 60000 : rand(15000, 25000));
  }
  say('stop file found: exiting');
}

async function system() {
  say(`system process started (pid ${process.pid})`);
  startWebHost({ say });
  every(30000, () => Q.kvSet('system:beat', { at: new Date().toISOString(), pid: process.pid }));
  every(20000, async () => (await fresh('logins/system.js')).watch({ say, notify }));
  await loop(async () => (await fresh('control/lanes.js')).systemLanes({ Q, say, notify, mods, SHADOW }));
}

async function worker() {
  say(`worker started for ${LOGIN} (pid ${process.pid})${SHADOW ? ' in shadow mode: nothing is started' : ''}`);
  const ctx = { login: LOGIN, Q, say, notify, base, SHADOW };
  if (!SHADOW) {
    const state = await fresh('logins/state.js');
    state.workerUp(LOGIN, process.pid, startedAt());
    process.on('exit', () => { try { state.set(LOGIN, 'stopped'); } catch {} });
    await (await fresh('logins/worker.js')).sweep(ctx);
    every(20000, async () => (await fresh('logins/state.js')).beat(LOGIN));
    const up = Date.now();
    every(60000, () => {
      const at = Q.kvGet('system:beat')?.at;
      if (Date.now() - Math.max(new Date(at ?? 0), up) > 5 * 60000) notify(`The system process (dashboard, research, backup) has not been heard from since ${at ? new Date(at).toLocaleTimeString() : 'the start'}. Run npm start.`, false, 'Dashboard down');
    });
  }
  await loop(async () => {
    const st = await status();
    if (!st && !SHADOW) startBridge();
    const go = SHADOW ? !!st?.connected : await (await fresh('logins/worker.js')).pass({ ...ctx, st });
    if (st?.connected && !SHADOW) await followRunning();
    if (!go) return;
    if ((await fresh('logins/state.js')).row(LOGIN)?.cleared_at) await materialise(); // an added login first does its first reads
    if (!st.busy && !Q.running(LOGIN)) await dispatch(st);
    else if (SHADOW && st.busy) say('browser busy');
  });
}

await (SYSTEM ? system() : worker());
process.exit(0); // the wake listener and the timers would otherwise keep the process (and its lock) alive after the loop ends
