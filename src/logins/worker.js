// What one login's worker (scripts/conductor.js --login) does besides the queue: keep its browser up, work out the state it
// is in, and settle what a stop left half done. Loaded with fresh() every pass, so it can change without a restart; what
// must outlive a reload is kept in src/state.js.
import { spawn } from 'node:child_process';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import { state as kept } from '../state.js';
import { powershell } from '../proc.js';
import { WINDOWS, folderInUse } from '../machine.js';
import { browserOf, debugEndpoint, liveEndpoint } from '../cdp-endpoint.js';
import { serverOn } from '../lightpanda.js';
import * as logins from '../logins.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const W = (kept.worker ??= { disconnectedSince: null, startedBrowserAt: 0, running: { at: 0, v: null }, online: { at: 0, v: true } });

// ---------------------------------------------------------------- the browser
const STABLE_EDGE = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean).map((d) => path.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find((p) => existsSync(p)) ?? 'msedge.exe';
/** the program of this login's browser; null when none is named and this is not Windows, where it is stable Edge */
const programOf = (login) => browserOf(login).program ?? (WINDOWS ? STABLE_EDGE : null);

/** is this login's own browser open? On Windows told apart by the data folder on its command line; the owner's own has none. */
export async function browserRunning(login) {
  if (Date.now() - W.running.at < 15000) return W.running.v;
  if (browserOf(login).attach === 'lightpanda') return (W.running = { at: Date.now(), v: !!(await liveEndpoint(login)) }).v;
  if (!WINDOWS) return (W.running = { at: Date.now(), v: folderInUse(browserOf(login).folder) }).v;
  const exe = path.basename(programOf(login)).replace(/'/g, '');
  // an answer that did not come, or processes whose command lines are not shown, say nothing: then it counts as open, so
  // no second browser is ever started on a guess
  const answer = await powershell(`$p = @(Get-CimInstance Win32_Process -Filter "Name='${exe}'" -ErrorAction Stop); 'seen ' + $p.Count + ' ' + @($p | Where-Object { $_.CommandLine }).Count; $p | Where-Object { $_.CommandLine -and $_.CommandLine -notmatch '--type=' } | ForEach-Object { $_.CommandLine }`);
  const [, all, shown] = answer.match(/^seen (\d+) (\d+)/) ?? [];
  if (all == null || (Number(all) > 0 && Number(shown) === 0)) return true;
  const lines = answer.toLowerCase().split(/\r?\n/).slice(1).filter(Boolean);
  const own = (l) => browserOf(l).folder.toLowerCase();
  const v = login === logins.FIRST && browserOf(login).attach !== 'launch'
    ? lines.some((x) => !/--headless/.test(x) && !logins.workable().some((l) => l.id !== login && x.includes(own(l.id))) && (!/--user-data-dir/.test(x) || x.includes(own(login))))
    : lines.some((x) => x.includes(own(login)));
  W.running = { at: Date.now(), v };
  return v;
}
function openBrowser(login, say) {
  W.running = { at: 0, v: null };
  W.startedBrowserAt = Date.now();
  const b = browserOf(login);
  const program = programOf(login);
  if (!program) return say(`its browser is closed, and no program is named for it (data/logins.json, ${login}, browser.program): open it by hand`);
  // L1: stable Edge by full path on the main profile (never `start msedge`: that resolves through App Paths, which can point
  // at Edge Beta). An added login: its own folder and a port of its own; three keep a covered window working, and the
  // last two keep Edge from signing itself in to the Windows user's Microsoft account and syncing that person's data into it.
  if (b.attach === 'lightpanda') {
    // stylesheets are loaded: without them a list shows only its first rows. The jar is read now and written when the broker leaves
    const args = ['serve', '--host', '127.0.0.1', '--port', String(b.port), '--cookie', b.jar, '--cookie-jar', b.jar, '--load-resources', 'stylesheet', ...(b.args ?? [])];
    return void spawn(program, args, { detached: true, stdio: 'ignore' }).on('error', (e) => say(`its browser could not be started: ${e.message}`)).unref();
  }
  const args = b.attach === 'launch'
    ? [`--user-data-dir=${b.folder}`, ...(b.profileDirectory ? [`--profile-directory=${b.profileDirectory}`] : []), '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-sync', '--disable-features=msImplicitSignin']
    : [`--profile-directory=${b.profileDirectory ?? 'Default'}`, ...(login === logins.FIRST ? [] : [`--user-data-dir=${b.folder}`])];
  spawn(program, [...args, ...(b.args ?? [])], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', (e) => say(`its browser could not be started: ${e.message}`)).unref();
}
const portOpen = (port) => new Promise((r) => {
  const s = net.connect({ host: '127.0.0.1', port }, () => (s.destroy(), r(true)));
  s.on('error', () => r(false));
  s.setTimeout(3000, () => (s.destroy(), r(false)));
});
async function accepts(login) {
  try {
    return !!(await liveEndpoint(login)) || (login === logins.FIRST && (await portOpen(debugEndpoint(login).port)));
  } catch {
    return false; // no port was ever opened
  }
}

/** a Lightpanda server grows while it runs: past browser.maxMB (1500; a fresh one holds about 800 after one job) it is ended between two jobs, and started anew by the
 *  next pass. Ending it writes the session's jar. Looked at once a minute, ended at most every ten. true = it was just ended */
function trim(login, say) {
  const b = browserOf(login);
  if (b.attach !== 'lightpanda' || Date.now() - (W.trimLooked ?? 0) < 60000 || Date.now() - (W.trimmed ?? 0) < 10 * 60000) return false;
  W.trimLooked = Date.now();
  const s = serverOn(b.port);
  if (!s || s.mb <= (b.maxMB ?? 1500)) return false;
  say(`Lightpanda holds ${s.mb} MB: restarting it`);
  try { process.kill(s.pid, 'SIGTERM'); } catch { return false; }
  Object.assign(W, { trimmed: Date.now(), running: { at: 0, v: null }, startedBrowserAt: 0 });
  return true;
}

/** the broker is not connected: say why, and open the browser when it is closed */
async function disconnected({ login, st, say, notify, state }) {
  W.disconnectedSince ??= Date.now();
  const mins = (Date.now() - W.disconnectedSince) / 60000;
  const launch = ['launch', 'lightpanda'].includes(browserOf(login).attach);
  if (!(await browserRunning(login))) {
    state.set(login, 'browser_closed');
    // an added login's browser belongs to the system and opens at once; the owner's Edge gets two minutes
    if ((launch || mins >= 2) && Date.now() - W.startedBrowserAt > 2 * 60000) {
      say('the browser is not running: starting it');
      openBrowser(login, say);
      W.disconnectedSince = Date.now();
    }
    return;
  }
  const open = await accepts(login);
  if (mins < 0.5 || (launch && open)) return state.set(login, 'starting');
  const cause = open ? 'allow' : launch ? 'opened_by_hand' : 'debugging_off';
  state.set(login, 'waiting_for_person', cause);
  if (mins >= 2) notify(`${state.CAUSES[cause][0]}: ${state.CAUSES[cause][1]}.`);
}

// ---------------------------------------------------------------- the internet
const NETWORK = /ERR_NAME_NOT_RESOLVED|ERR_INTERNET|ERR_NETWORK_CHANGED|ERR_ADDRESS_UNREACHABLE|ERR_CONNECTION_(?:RESET|TIMED_OUT|CLOSED)|ERR_PROXY|no internet/i;
/** does LinkedIn's address resolve, or answer? Asked at most once a minute, and at once after a job failed on the network. */
export async function online(force = false) {
  if (!force && Date.now() - W.online.at < 60000) return W.online.v;
  const wait = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('no answer')), ms).unref())]);
  const v = await wait(new dns.Resolver().resolve4('www.linkedin.com'), 5000).then(() => true, () => wait(new Promise((ok, no) => {
    const s = net.connect({ host: 'www.linkedin.com', port: 443 }, () => (s.destroy(), ok(true)));
    s.on('error', no);
  }), 5000).then(() => true, () => false));
  W.online = { at: Date.now(), v };
  return v;
}
/** a job ended: when the network was the reason, look at once */
export async function afterJob(j) {
  if (NETWORK.test(`${j.error ?? ''} ${(j.log ?? []).join(' ')} ${JSON.stringify(j.result?.results ?? '')}`)) await online(true);
}

// ---------------------------------------------------------------- every pass
/** works out and writes the login's state. true = this pass may plan and start work */
export async function pass(ctx) {
  const { login, st } = ctx;
  // with several logins every notice says whose it is
  const notify = logins.ids().length > 1 ? (text, ...more) => ctx.notify(`${logins.labelOf(login)}: ${text}`, ...more) : ctx.notify;
  const [state, pace] = await Promise.all([fresh('logins/state.js'), fresh('pacing.js')]);
  if (!st) return state.set(login, 'starting'), false;
  if (!st.connected) return await disconnected({ ...ctx, notify, state }), false;
  if (!st.busy && trim(login, ctx.say)) return false;
  if (W.disconnectedSince && login !== logins.FIRST) state.lookAgain(login); // the browser was away: it may be signed in to another account
  W.disconnectedSince = null;
  const cd = pace.cooldown(login);
  const person = ['signed_out', 'security_check'].includes(cd?.cause);
  if (cd && W.cooldownSeen !== cd.until) {
    W.cooldownSeen = cd.until;
    ctx.say(`cooldown until ${new Date(cd.until).toLocaleString()} (${cd.reason})`);
    notify(person ? `${state.CAUSES[cd.cause][0]}: ${state.CAUSES[cd.cause][1]}.` : `LinkedIn showed a check/limit page (${cd.reason}). Paused until ${new Date(cd.until).toLocaleTimeString()}. Open the browser to see it; work resumes by itself.`, true);
  }
  if (!(await online())) return state.set(login, 'offline'), false;
  if (person) state.set(login, 'waiting_for_person', cd.cause);
  else if (cd) state.set(login, 'cooling', cd.cause ?? 'limit');
  else if (state.resting(login)) state.set(login, 'cooling', 'rest');
  else if (!state.row(login).cleared_at) return await (await fresh('logins/first-run.js')).step({ ...ctx, state }), true;
  else if (login !== logins.FIRST && !(await (await fresh('logins/first-run.js')).account({ ...ctx, state }))) return true; // only the look at the account may run
  else state.set(login, 'ready');
  return true;
}

/** at start: what this login's last worker left running is over, unless the broker is still at it (then it is followed) */
export async function sweep({ login, Q, say, base }) {
  const w = Q.running(login);
  if (!w) return;
  const j = await fetch(`${base}/job`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json()).catch(() => null);
  if (j && j.id === w.bridge_job && (!w.instance || !j.instance || w.instance === j.instance)) return say(`#${w.id} ${w.kind}: ${j.done ? 'ended' : 'still running'}, following it`);
  Q.finish(w.id, { ok: false, error: 'interrupted' });
  say(`#${w.id} ${w.kind}: interrupted by a stop; it is planned again`);
}
