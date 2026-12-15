// The conductor: the only process that starts work in the browser (docs/design/control-plane.md).
// Every ~20 s it
//   1. follows the running work item (bridge /job), records its result, and asks it to stop at its next safe step
//      when something clearly more urgent is due (preempt) — the task returns with its progress stored
//   2. materialises due work into the queue (data/control.db):
//        timetable  config/plan.json entries                       priority 30 (job sweeps 40)
//        invites    the next due invitation (your clicks, network plan, daily fill)    10 / 20
//        batches    companies / people / posts with something pending, in turns, with rests   50 (posts 90)
//        Do now     scripts/now.js and the dashboard enqueue directly                       10
//   3. starts the most urgent queued item the policy allows (src/control/policy.js)
// It also keeps the bridge and Edge up (as the old runner did) and re-plans the daily fill every 20 minutes.
// Replaces scripts/post-batches.js, scripts/connect-fill.js and the bridge's own scheduler.
//   node scripts/conductor.js [--shadow]      (--shadow: decide and log, start nothing)
// Stop: create data/conductor.stop, or kill the process. Log: data/control.log
import { spawn, execFile } from 'node:child_process';
import { existsSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { root, settings, expandEnv } from '../src/settings.js';
import { codeStamp } from '../src/stamp.js';

const SHADOW = process.argv.includes('--shadow');
const base = `http://127.0.0.1:${settings.ports.api}`;
const dataDir = path.join(root, 'data');
const lockFile = path.join(dataDir, SHADOW ? 'conductor-shadow.lock' : 'conductor.lock');
const stopFile = path.join(dataDir, 'conductor.stop');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);

const Q = await import(pathToFileURL(path.join(root, 'src', 'control', 'queue.js')).href);
const say = (s) => Q.log(`${SHADOW ? '[shadow] ' : ''}${s}`);

// ---------------------------------------------------------------- single instance
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
if (existsSync(lockFile)) {
  const pid = Number(readFileSync(lockFile, 'utf8'));
  if (pid && pid !== process.pid && alive(pid)) {
    console.log(`already running (pid ${pid})`);
    process.exit(0);
  }
}
writeFileSync(lockFile, String(process.pid));
process.on('exit', () => {
  try {
    if (Number(readFileSync(lockFile, 'utf8')) === process.pid) rmSync(lockFile);
  } catch {}
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));

// ---------------------------------------------------------------- modules, refreshed every few minutes (edits apply)
let M = null;
let mAt = 0;
async function mods() {
  if (M && Date.now() - mAt < 5 * 60000) return M;
  const [policy, sched, pace, cp, alw] = await Promise.all([fresh('control/policy.js'), fresh('scheduler.js'), fresh('pacing.js'), fresh('tasks/connect-people.js'), fresh('control/allowances.js')]);
  M = { policy, plan: sched.plan(), pace, cp, alw };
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
    return (await ps.toVisit(json('config/people-searches.json'), 100000)).length;
  },
  // account research (Phase B): pool companies whose About / Posts / Jobs research is due
  async assets() {
    return (await (await fresh('tasks/collect-assets.js')).due()).length;
  },
};
const BATCH = {
  posts: { task: 'src/tasks/search-posts.js', args: () => ({ pending: true, max: 6 }), priority: Q.PRIORITY.posts },
  companies: { task: 'src/tasks/search-companies.js', args: () => ({ pending: true }), priority: Q.PRIORITY.batch },
  people: { task: 'src/tasks/search-people.js', args: () => ({ pending: true }), priority: Q.PRIORITY.batch },
  assets: { task: 'src/tasks/collect-assets.js', args: () => ({}), priority: Q.PRIORITY.batch },
};
const KIND_OF_TASK = [
  [/run-searches/, 'jobs'], [/connect-people/, 'invite'], [/invite-tracker|network-inventory|accept-check/, 'network'],
  [/visibility-recheck|search-people/, 'people'], [/search-companies/, 'companies'], [/search-posts/, 'posts'], [/collect-assets/, 'assets'],
];
const kindOf = (task) => KIND_OF_TASK.find(([re]) => re.test(task))?.[1] ?? 'adhoc';

// ---------------------------------------------------------------- bridge / Edge (kept from the old runner)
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
  const out = openSync(path.join(dataDir, 'bridge.log'), 'a');
  spawn(process.execPath, [path.join(root, 'src', 'bridge.js')], { cwd: root, detached: true, stdio: ['ignore', out, out], windowsHide: true }).unref();
  say('bridge was not running: started it');
}
const psh = (cmd) => new Promise((r) => execFile('powershell.exe', ['-NoProfile', '-Command', cmd], { windowsHide: true }, (e, out) => r(e ? '' : out.trim())));
const edgeRunning = async () => (await psh('(Get-Process msedge -ErrorAction SilentlyContinue | Measure-Object).Count')) !== '0';
async function debugPortOpen() {
  try {
    if (await (await import(pathToFileURL(path.join(root, 'src', 'browser.js')).href + `?t=${codeStamp()}`)).liveEndpoint()) return true;
  } catch { /* fall through to the file check */ }
  try {
    const port = Number(readFileSync(path.join(expandEnv(settings.browser.userDataDir), 'DevToolsActivePort'), 'utf8').split('\n')[0]);
    if (!port) return Promise.resolve(false);
    return new Promise((r) => {
      const s = net.connect({ host: '127.0.0.1', port }, () => (s.destroy(), r(true)));
      s.on('error', () => r(false));
      s.setTimeout(3000, () => (s.destroy(), r(false)));
    });
  } catch {
    return Promise.resolve(false);
  }
}
let lastNotice = 0;
function notify(text, force = false, title = 'LinkedIn work paused') {
  if (!force && Date.now() - lastNotice < 20 * 60000) return;
  lastNotice = Date.now();
  say('notify: ' + text);
  const t = text.replace(/'/g, "''");
  const ti = title.replace(/'/g, "''");
  spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command',
    `Add-Type -AssemblyName System.Windows.Forms; $n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true; $n.ShowBalloonTip(20000, '${ti}', '${t}', 'Info'); Start-Sleep 25; $n.Dispose()`],
    { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}
const EDGE_STABLE_EXE = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean).map((d) => path.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find((p) => existsSync(p)) ?? 'msedge.exe';
let disconnectedSince = null;
async function handleDisconnected() {
  disconnectedSince ??= Date.now();
  if ((Date.now() - disconnectedSince) / 60000 < 2) return;
  if (!(await edgeRunning())) {
    say('Edge is not running: starting it');
    // launch STABLE Edge by full path on the main profile (never `start msedge`: that resolves through App Paths, which can point at Edge Beta)
    spawn(EDGE_STABLE_EXE, [`--profile-directory=${settings.browser.profileDirectory ?? 'Default'}`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    disconnectedSince = Date.now();
    return;
  }
  if (await debugPortOpen()) notify('Edge is asking to allow remote debugging: click Allow in Edge to resume.');
  else notify('Edge remote debugging is off: open edge://inspect/#remote-debugging and switch it on to resume.');
}

// ---------------------------------------------------------------- materialise due work
let lastFillPlan = 0;
let lastBatchLook = 0;
let lastWebCheck = 0;
let cooldownSeen = null;
async function materialise() {
  const { plan, cp, pace } = await mods();
  const cd = pace.cooldown();
  if (cd && cooldownSeen !== cd.until) {
    cooldownSeen = cd.until;
    say(`cooldown until ${new Date(cd.until).toLocaleString()} (${cd.reason})`);
    notify(`LinkedIn showed a check/limit page (${cd.reason}). Paused until ${new Date(cd.until).toLocaleTimeString()}. Open Edge to see it; work resumes by itself.`, true);
  }
  // timetable
  for (const { entry, key, time } of plan.dueEntries()) {
    const kind = entry.kind ?? kindOf(entry.task);
    const prio = entry.priority ?? (kind === 'jobs' ? Q.PRIORITY.jobs : Q.PRIORITY.schedule);
    const args = { ...(entry.args ?? {}), ...(kind === 'jobs' ? { ignoreQuiet: true } : {}) };
    if (!SHADOW) {
      Q.enqueue({ kind, task: entry.task, args, priority: prio, source: 'schedule', dedupe: `schedule:${entry.name}` });
      plan.markFired(key);
    }
    say(`timetable: ${entry.name} (${time}) queued`);
  }
  // daily fill plan (and Edge's own download folder, see src/browser.js) every 20 minutes
  if (Date.now() - lastFillPlan > 20 * 60000) {
    lastFillPlan = Date.now();
    await fetch(`${base}/api/ops/downloads-default`, { method: 'POST' }).catch(() => null);
    if (!SHADOW) {
      const r = await cp.planFill((s) => say(s)).catch((e) => ({ note: 'fill plan failed: ' + e.message }));
      if (!r.planned && r.note && !/already planned/.test(r.note)) say(`fill: ${r.note}`);
    }
  }
  // account coverage: one snapshot per day (stage history for trends; stage changes become account events)
  const today = new Date().toLocaleDateString('sv-SE');
  if (!SHADOW && Q.kvGet('accountsSnapshot') !== today && new Date().getHours() >= 6) {
    try {
      const [ladder, as] = await Promise.all([fresh('accounts/ladder.js'), fresh('accounts/store.js')]);
      const r = await ladder.compute({ include: 'all' });
      const changes = as.snapshot(r.accounts);
      Q.kvSet('accountsSnapshot', today);
      say(`accounts: snapshot of ${r.accounts.length} accounts${changes.length ? `, ${changes.length} changed stage` : ''}`);
    } catch (e) {
      say(`accounts snapshot failed: ${e.message.split('\n')[0]}`);
    }
  }
  // the morning digest: once a day after 08:00, written to data/digests/<day>.md, with a notification
  if (!SHADOW && Q.kvGet('digestDay') !== today && new Date().getHours() >= 8) {
    Q.kvSet('digestDay', today);
    try {
      const { text, d } = await (await fresh('accounts/digest.js')).markdown();
      const dir = path.join(root, 'data', 'digests');
      (await import('node:fs')).mkdirSync(dir, { recursive: true });
      (await import('node:fs')).writeFileSync(path.join(dir, `${today}.md`), text);
      const todo = d.desk.filter((c) => !c.hold).length;
      say(`digest: data/digests/${today}.md (${todo} to message, ${d.accepted.length} accepted, ${d.planned.n} invitations planned)`);
      notify(`${todo} to message · ${d.accepted.length} accepted in 24 h · ${d.planned.n} invitations planned today. Open http://127.0.0.1:9340/accounts/digest`, true, 'Morning digest');
    } catch (e) {
      say(`digest failed: ${e.message.split('\n')[0]}`);
    }
  }
  // Focus 50 (Phase C): re-rank the pool every hour as research arrives (no pages; team decisions re-rank at once)
  if (!SHADOW && Date.now() - Number(Q.kvGet('focusRefresh') ?? 0) > 60 * 60000) {
    Q.kvSet('focusRefresh', String(Date.now()));
    try {
      await (await fresh('accounts/focus.js')).refresh({ say });
    } catch (e) {
      say(`focus re-rank failed: ${e.message.split('\n')[0]}`);
    }
  }
  // internet signals (Brave news + web, Exa pages) for Focus and Watch: no browser, no LinkedIn; respects Hold
  {
    const bc = JSON.parse(readFileSync(path.join(root, 'config', 'accounts.json'), 'utf8')).brave ?? {};
    if (!SHADOW && bc.enabled && Date.now() - Number(Q.kvGet('searchLane') ?? 0) > (bc.everyMinutes ?? 15) * 60000) {
      Q.kvSet('searchLane', String(Date.now()));
      try {
        if ((await (await mods()).policy.can('web')).ok) {
          const r = await (await fresh('accounts/searchlane.js')).run({ say: (t) => say(t) });
          if (r.done) say(`search lane: ${r.done} accounts${r.left ? `, ${r.left} failed` : ''}`);
        }
      } catch (e) {
        say(`search lane failed: ${String(e.message).split('\n')[0]}`);
      }
    }
  }
  // edge lane (docs/research/overlooked-intel.md): technology set-up, page changes and company registers; no LinkedIn pages
  if (!SHADOW && Date.now() - Number(Q.kvGet('edgeLane') ?? 0) > 6 * 60000) {
    Q.kvSet('edgeLane', String(Date.now()));
    try {
      if ((await (await mods()).policy.can('web')).ok) {
        const r = await (await fresh('accounts/edgelane.js')).run({ say: (t) => say(t), max: 4 });
        if (r.done) say(`edge lane: ${r.done} accounts`);
      }
    } catch (e) {
      say(`edge lane failed: ${String(e.message).split('\n')[0]}`);
    }
  }
  // the website research lane (scripts/web-assets.js) runs as its own process; keep it running
  if (!SHADOW && Date.now() - lastWebCheck > 10 * 60000) {
    lastWebCheck = Date.now();
    let alive = false;
    try {
      process.kill(Number(readFileSync(path.join(dataDir, 'web-assets.lock'), 'utf8')), 0);
      alive = true;
    } catch {}
    if (!alive) {
      spawn(process.execPath, [path.join(root, 'scripts', 'web-assets.js')], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true }).unref();
      say('web research lane started');
    }
  }
  // the next due invitation, as its own work item (one open at a time)
  if (!Q.hasOpen('invite')) {
    const n = await cp.nextInvite();
    if (n.person) {
      const button = n.source === 'button';
      const args = { max: button ? Math.min(n.count ?? 1, 8) : 1, source: n.source, ...(button ? { ignoreQuiet: true } : {}) };
      if (!SHADOW) Q.enqueue({ kind: 'invite', task: 'src/tasks/connect-people.js', args, priority: button ? Q.PRIORITY.button : Q.PRIORITY.invite, source: n.source === 'fill' ? 'fill' : 'invite', dedupe: 'invite' });
      say(`invite due: ${n.person.name} (${n.source})`);
    }
  }
  // background batches: one queued at a time, in turns (config/pacing.json workMix), after the rest period
  if (Date.now() - lastBatchLook > 4 * 60000 && !Object.keys(BATCH).some((k) => Q.hasOpenBatch(k))) {
    lastBatchLook = Date.now();
    const restUntil = Q.kvGet('batchRestUntil', 0);
    if (Date.now() >= restUntil) {
      const { policy, pace, alw } = await mods();
      const mix = (pace.loadPacing().workMix ?? ['companies', 'people', 'posts']).filter((k) => BATCH[k]);
      const turn = Q.kvGet('batchTurn', 0);
      // a kind whose allowance is behind pace (e.g. the monthly people share after days off) goes first
      const first = await alw.behindKinds().catch(() => []);
      const order = [...first, ...mix.map((_, i) => mix[(turn + i) % mix.length]).filter((k) => !first.includes(k))];
      for (let i = 0; i < order.length; i++) {
        const k = order[i];
        const c = await policy.can(k);
        if (!c.ok) continue;
        const n = await PENDING[k]().catch(() => 0);
        if (n > 0) {
          if (!SHADOW) {
            Q.enqueue({ kind: k, task: BATCH[k].task, args: BATCH[k].args(), priority: BATCH[k].priority, source: 'runner', dedupe: `batch:${k}` });
            if (!first.includes(k)) Q.kvSet('batchTurn', (mix.indexOf(k) + 1) % mix.length);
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
  const w = Q.running();
  if (!w) return (follow = null);
  if (!follow || follow.id !== w.id) follow = { id: w.id, job: w.bridge_job, from: 0 };
  const j = await fetch(`${base}/job?from=${follow.from}`, { signal: AbortSignal.timeout(10000) }).then((r) => r.json()).catch(() => null);
  if (!j) return;
  if (j.id !== follow.job) {
    // the bridge moved on (restart, or someone else's job): this item is over
    Q.finish(w.id, { ok: false, error: 'bridge job lost' });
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
      for (const q of Q.queued()) {
        if (q.priority > w.priority - 20) break;
        if (q.not_before && q.not_before > new Date().toISOString()) continue;
        if ((await policy.can(q.kind, { ...q.args, __override: q.source === 'now' })).ok) {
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
  if (BATCH[w.kind]) await afterBatch(w, j);
}

// rest after a batch that finished by itself; none after a preempted one (it simply continues later). When today's
// page allowance is behind pace (computer was off), rests shrink and long breaks are skipped (allowances.js).
async function afterBatch(w, j) {
  const advice = await (await mods()).alw.restAdvice().catch(() => ({ factor: 1, skipLong: false }));
  const preempted = !!Q.get(w.id)?.preempt;
  const interrupted = !j.ok || (j.result?.results ?? []).some((r) => /closed|disconnected/i.test(r.error ?? ''));
  let rest = 0;
  let why = '';
  if (preempted) why = 'preempted, continues after the urgent item';
  else if (interrupted) [rest, why] = [rand(2, 4), 'interrupted, retrying in'];
  else {
    const pc = json('config/pacing.json');
    let since = Q.kvGet('batchesSinceLong', 0) + 1;
    const every = Q.kvGet('longEvery', Math.round(rand(3, 5)));
    if (since >= every && !advice.skipLong) {
      [rest, why] = [rand(...(pc.longBreakMinutes ?? [40, 90])), 'long break'];
      since = 0;
      Q.kvSet('longEvery', Math.round(rand(...(pc.longBreakEveryBatches ?? [3, 5]))));
    } else [rest, why] = [rand(...(pc.restMinutes?.[w.kind] ?? [10, 25])), since >= every ? 'catching up (long break skipped), resting' : 'resting'];
    Q.kvSet('batchesSinceLong', since);
    if (advice.factor < 1) {
      rest *= advice.factor;
      why += ` (×${advice.factor.toFixed(2)}: today's pages behind pace)`;
    }
  }
  Q.kvSet('batchRestUntil', Date.now() + rest * 60000);
  say(rest ? `${why} ${Math.round(rest)} min` : why);
  // team pages on the companies' websites (own headless browser, not LinkedIn)
  if (!preempted && ['companies', 'people'].includes(w.kind)) {
    const p = spawn(process.execPath, [path.join(root, 'scripts', 'website-people.js'), '12'], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    const kill = setTimeout(() => p.kill(), 15 * 60000);
    p.on('exit', () => {
      clearTimeout(kill);
      const lines = out.trim().split('\n').filter((l) => /: \d+ people/.test(l));
      if (lines.length) say(`websites: ${lines.length} read, ${lines.reduce((n, l) => n + Number(l.match(/: (\d+) people/)[1]), 0)} people`);
    });
  }
}

// ---------------------------------------------------------------- start the most urgent allowed item
async function dispatch(st) {
  const { policy } = await mods();
  const nowIso = new Date().toISOString();
  for (const w of Q.queued()) {
    if (w.not_before && w.not_before > nowIso) {
      Q.setWaiting(w.id, `not before ${new Date(w.not_before).toLocaleTimeString()}`);
      continue;
    }
    const override = w.source === 'now';
    const c = await policy.can(w.kind, { ...w.args, __override: override });
    if (!c.ok) {
      Q.setWaiting(w.id, c.reason);
      continue;
    }
    if (SHADOW) {
      say(`would start #${w.id} ${w.kind} ${w.task} (${w.source}, p${w.priority})`);
      return;
    }
    const args = { ...w.args, __work: w.id, ...(override ? { __override: true } : {}) };
    const r = await fetch(`${base}/run`, { method: 'POST', body: JSON.stringify({ file: w.task, args, trigger: `${w.source}:${w.kind}#${w.id}` }) }).catch(() => null);
    if (r?.status === 202) {
      const { id } = await r.json();
      Q.start(w.id, id);
      say(`#${w.id} ${w.kind} started (${w.source}, p${w.priority}) ${w.task}`);
    } else Q.setWaiting(w.id, `bridge said ${r?.status ?? 'nothing'}`);
    return;
  }
}

// ---------------------------------------------------------------- main loop
say(`conductor started (pid ${process.pid})${SHADOW ? ' in shadow mode: nothing is started' : ''}`);
// a run left 'running' by a previous conductor: pick up following it (or close it if the bridge moved on)
for (;;) {
  if (existsSync(stopFile)) {
    rmSync(stopFile);
    say('stop file found: exiting');
    break;
  }
  try {
    const st = await status();
    if (!st) {
      if (!SHADOW) startBridge();
    } else if (!st.connected) {
      if (!SHADOW) await handleDisconnected();
    } else {
      disconnectedSince = null;
      if (!SHADOW) await followRunning();
      await materialise();
      if (!st.busy && !Q.running()) await dispatch(st);
      else if (SHADOW && st.busy) say(`bridge busy (${(await fetch(`${base}/api/state`).then((r) => r.json()).catch(() => ({})))?.job?.file ?? '?'})`);
    }
  } catch (e) {
    say(`error: ${e.stack?.split('\n').slice(0, 2).join(' | ') ?? e.message}`);
  }
  await sleep(SHADOW ? 60000 : rand(15000, 25000));
}
