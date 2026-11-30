// Unattended, resumable runner for the LinkedIn research: post searches (config/post-searches.json) and
// events-company discovery (config/company-searches.json), taken in turn, one batch at a time through the
// bridge, resting 10–25 minutes between batches. Progress lives in data/posts.db and data/companies.db, so
// after sleep, hibernate, a crash or a restart it simply carries on with what is still pending; a query that
// was interrupted runs again, and what is already stored is skimmed quickly. Company work also stops for the
// day once its daily page budget is used.
//   - starts the bridge if it is not running
//   - starts Edge if it is not running
//   - shows a Windows notification when Edge needs you (Allow prompt, or remote debugging switched off)
//   - one instance at a time (data/post-batches.lock)
// Started at logon by scripts/autostart.ps1. Stop: create data/post-batches.stop, or kill the process.
//   node scripts/post-batches.js [batchSize=6]
import { spawn, execFile } from 'node:child_process';
import { appendFileSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { root, settings, expandEnv } from '../src/settings.js';

const base = `http://127.0.0.1:${settings.ports.api}`;
const batch = Number(process.argv[2] ?? 6);
const dataDir = path.join(root, 'data');
const logFile = path.join(dataDir, 'post-batches.log');
const stopFile = path.join(dataDir, 'post-batches.stop');
const lockFile = path.join(dataDir, 'post-batches.lock');
const log = (...a) => appendFileSync(logFile, `${new Date().toISOString().slice(0, 19).replace('T', ' ')} ${a.join(' ')}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

// ---------------------------------------------------------------- single instance
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
if (existsSync(lockFile)) {
  const pid = Number(readFileSync(lockFile, 'utf8'));
  if (pid && pid !== process.pid && alive(pid)) process.exit(0); // another runner is already working
}
writeFileSync(lockFile, String(process.pid));
const unlock = () => {
  try {
    if (Number(readFileSync(lockFile, 'utf8')) === process.pid) rmSync(lockFile);
  } catch {}
};
process.on('exit', unlock);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));

// ---------------------------------------------------------------- state
function postsPending() {
  const names = JSON.parse(readFileSync(path.join(root, 'config', 'post-searches.json'), 'utf8')).queries.map((q) => q.name);
  let done = new Set();
  try {
    const db = new DatabaseSync(path.join(dataDir, 'posts.db'), { readOnly: true });
    done = new Set(db.prepare('SELECT DISTINCT query FROM post_queries WHERE error IS NULL').all().map((x) => x.query));
    db.close();
  } catch {}
  return names.filter((n) => !done.has(n)).length;
}

// company searches still to run + companies whose About page is still to read; 0 once today's page budget is used
const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${Date.now()}`);
async function companiesPending() {
  try {
    const cs = await fresh('company-store.js');
    const cp = await fresh('company-plan.js');
    const cfg = cp.loadConfig();
    if (cs.viewsToday() >= (cfg.defaults?.dailyPageBudget ?? 300)) return 0;
    const q = cp.plan(cs.queryStats(), cfg).filter((x) => x.status === 'pending').length;
    const e = cfg.campaign?.enrich === false ? 0 : (await cs.toEnrich(cfg.defaults?.enrichMinScore ?? 30, 1000)).length;
    return q + e;
  } catch (e) {
    log('company plan unreadable: ' + e.message);
    return 0;
  }
}

// people at the companies found: relevant companies whose People tab is still to read; 0 once the budget is used
async function peoplePending() {
  try {
    const cfg = JSON.parse(readFileSync(path.join(root, 'config', 'people-searches.json'), 'utf8'));
    const cs = await fresh('company-store.js');
    if (cs.viewsToday() >= (cfg.dailyPageBudget ?? 260)) return 0;
    if ((await fresh('pacing.js')).peopleLimit()) return 0;
    if (!(await fresh('quota.js')).allowed('people')) return 0;
    const ps = await fresh('people-store.js');
    return (await ps.toVisit(cfg, 100000)).length;
  } catch (e) {
    log('people plan unreadable: ' + e.message);
    return 0;
  }
}

// kinds of work, taken in turn while each has something pending
const WORK = [
  { name: 'posts', file: 'src/tasks/search-posts.js', args: () => ({ pending: true, max: batch }), pending: async () => postsPending() },
  { name: 'companies', file: 'src/tasks/search-companies.js', args: () => ({ pending: true }), pending: companiesPending },
  { name: 'people', file: 'src/tasks/search-people.js', args: () => ({ pending: true }), pending: peoplePending },
];
let turn = 0;
// the order kinds take turns in: config/pacing.json "workMix" (a kind listed twice gets twice the turns), read
// fresh each time so it can be changed without a restart
async function mix() {
  try {
    const m = (await fresh('pacing.js')).loadPacing().workMix;
    const seq = (m ?? []).map((n) => WORK.find((w) => w.name === n)).filter(Boolean);
    return seq.length ? seq : WORK;
  } catch {
    return WORK;
  }
}
async function isPaused(kind) {
  try {
    return !!(await fresh('pacing.js')).paused(kind);
  } catch {
    return false;
  }
}
async function nextWork() {
  const seq = await mix();
  for (let i = 0; i < seq.length; i++) {
    const w = seq[(turn + i) % seq.length];
    if (await isPaused(w.name)) continue; // data/pause.json: leave this kind alone until unpaused
    const n = await w.pending();
    if (n > 0) {
      turn = (turn + i + 1) % seq.length;
      return { w, n };
    }
  }
  return null;
}
async function anyPending() {
  for (const w of WORK) if ((await w.pending()) > 0) return true;
  return false;
}

async function status() {
  try {
    return await (await fetch(`${base}/status`, { signal: AbortSignal.timeout(8000) })).json();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- bridge / Edge / notifications
function startBridge() {
  const out = openSync(path.join(dataDir, 'bridge.log'), 'a');
  spawn(process.execPath, [path.join(root, 'src', 'bridge.js')], { cwd: root, detached: true, stdio: ['ignore', out, out], windowsHide: true }).unref();
  log('bridge was not running: started it');
}

const ps = (cmd) => new Promise((r) => execFile('powershell.exe', ['-NoProfile', '-Command', cmd], { windowsHide: true }, (e, out) => r(e ? '' : out.trim())));
const edgeRunning = async () => (await ps('(Get-Process msedge -ErrorAction SilentlyContinue | Measure-Object).Count')) !== '0';

function debugPortOpen() {
  try {
    const file = path.join(expandEnv(settings.browser.userDataDir), 'DevToolsActivePort');
    const port = Number(readFileSync(file, 'utf8').split('\n')[0]);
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
function notify(text, force = false) {
  if (!force && Date.now() - lastNotice < 20 * 60000) return; // at most every 20 minutes
  lastNotice = Date.now();
  log('notify: ' + text);
  const t = text.replace(/'/g, "''");
  spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command',
    `Add-Type -AssemblyName System.Windows.Forms; $n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true; $n.ShowBalloonTip(20000, 'LinkedIn research paused', '${t}', 'Info'); Start-Sleep 25; $n.Dispose()`],
    { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

let disconnectedSince = null;
async function handleDisconnected() {
  disconnectedSince ??= Date.now();
  const mins = (Date.now() - disconnectedSince) / 60000;
  if (mins < 2) return;
  if (!(await edgeRunning())) {
    log('Edge is not running: starting it');
    spawn('cmd.exe', ['/c', 'start', '', 'msedge'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    disconnectedSince = Date.now();
    return;
  }
  if (await debugPortOpen()) notify('Edge is asking to allow remote debugging: click Allow in Edge to resume.');
  else notify('Edge remote debugging is off: open edge://inspect/#remote-debugging and switch it on to resume.');
}

// ---------------------------------------------------------------- main loop
log(`runner started (pid ${process.pid}, ${os.hostname()}), batch ${batch}, posts pending ${postsPending()}, companies pending ${await companiesPending()}, people (companies to read) ${await peoplePending()}`);
let idleLogged = false;
let cooldownLogged = false;
let batchesSinceLong = 0;
let longEvery = Math.round(rand(3, 5));
// wall-clock wait in short steps, so sleep/hibernate does not stretch it and a stop file is noticed
async function waitUntil(t) {
  while (Date.now() < t.getTime() && !existsSync(stopFile)) await sleep(Math.min(5 * 60000, Math.max(1000, t.getTime() - Date.now())));
}
for (;;) {
  if (existsSync(stopFile)) {
    rmSync(stopFile);
    log('stop file found: exiting');
    break;
  }
  const st = await status();
  if (!st) {
    startBridge();
    await sleep(45000);
    continue;
  }
  const next = await nextWork();
  if (!next) {
    // nothing left (or today's company page budget is used up): look again in 30 minutes, so new
    // queries/terms added to the config, or the next day's budget, are picked up without a restart
    const p = await isPaused('all');
    if (!idleLogged) log(p ? 'paused (data/pause.json): checking every 2 min' : 'nothing pending right now: checking every 30 min');
    idleLogged = true;
    await waitUntil(new Date(Date.now() + (p || existsSync(path.join(dataDir, 'pause.json')) ? 2 : 30) * 60000));
    continue;
  }
  idleLogged = false;
  const { w, n: left } = next;
  // pacing: LinkedIn cooldown, quiet windows (night / lunch / evening), long breaks every few batches
  const pace = await fresh('pacing.js');
  const cd = pace.cooldown();
  if (cd) {
    if (!cooldownLogged) {
      log(`cooldown until ${new Date(cd.until).toLocaleString()} (${cd.reason})`);
      notify(`LinkedIn showed a check/limit page (${cd.reason}). Paused until ${new Date(cd.until).toLocaleTimeString()}. Open Edge to see it; the runner resumes by itself.`, true);
    }
    cooldownLogged = true;
    await waitUntil(new Date(cd.until));
    continue;
  }
  cooldownLogged = false;
  const q = pace.quietNow();
  if (q) {
    const until = new Date(q.until.getTime() + rand(0, 12) * 60000);
    log(`quiet window (${q.label}): waiting until ${until.toLocaleTimeString()}`);
    await waitUntil(until);
    continue;
  }
  if (!st.connected) {
    await handleDisconnected();
    await sleep(30000);
    continue;
  }
  disconnectedSince = null;
  if (st.busy) {
    await sleep(60000);
    continue;
  }
  const res = await fetch(`${base}/run`, { method: 'POST', body: JSON.stringify({ file: w.file, args: w.args(), trigger: 'runner' }) }).catch(() => null);
  if (res?.status !== 202) {
    log(`could not start ${w.name} batch (${res?.status ?? 'no response'})`);
    await sleep(120000);
    continue;
  }
  log(`${w.name} batch started, ${left} pending`);
  let from = 0;
  let job = null;
  for (;;) {
    await sleep(15000);
    const j = await fetch(`${base}/job?from=${from}`, { signal: AbortSignal.timeout(10000) }).then((r) => r.json()).catch(() => null);
    if (!j) {
      log('bridge stopped responding during batch');
      break;
    }
    job = j;
    for (const l of j.log) if (/^posts |^companies |^people |^about |read \d|seen \d|failed|budget|BLOCKED|stopping for|looked at the feed|opened .* from the results|people seen|^“/.test(l.trim())) log('  ' + l.trim());
    from = j.next;
    if (j.done) break;
  }
  const interrupted = !job?.done || !job.ok || (job.result?.results ?? []).some((r) => /closed|disconnected/i.test(r.error ?? ''));
  log(job?.done && job.ok ? `${w.name} batch done: ${job.result?.summary ?? ''}` : `${w.name} batch ended early: ${job?.error ?? 'connection lost'}`);
  if (w.name === 'people' || w.name === 'companies') {
    // team pages on the websites found so far (own headless browser, not LinkedIn): a few companies per batch
    await new Promise((r) => {
      const p = spawn(process.execPath, [path.join(root, 'scripts', 'website-people.js'), '12'], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      const kill = setTimeout(() => p.kill(), 15 * 60000);
      p.on('exit', () => {
        clearTimeout(kill);
        const lines = out.trim().split('\n').filter((l) => /: \d+ people/.test(l));
        if (lines.length) log(`websites: ${lines.length} read, ${lines.reduce((n, l) => n + Number(l.match(/: (\d+) people/)[1]), 0)} people`);
        r();
      });
    });
  }
  let allPaused = true;
  for (const k of WORK) if (!(await isPaused(k.name))) allPaused = false;
  if (!(await anyPending()) || allPaused) continue;
  const pc = pace.loadPacing();
  let rest;
  let why;
  if (interrupted) {
    rest = rand(2, 4);
    why = 'interrupted, retrying in';
  } else if (++batchesSinceLong >= longEvery) {
    rest = rand(...(pc.longBreakMinutes ?? [40, 90]));
    why = 'long break';
    batchesSinceLong = 0;
    longEvery = Math.round(rand(...(pc.longBreakEveryBatches ?? [3, 5])));
  } else {
    rest = rand(...(pc.restMinutes?.[w.name] ?? [10, 25]));
    why = 'resting';
  }
  log(`${why} ${Math.round(rest)} min`);
  await waitUntil(new Date(Date.now() + rest * 60000));
}
