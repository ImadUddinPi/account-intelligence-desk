// The one-tab broker (docs/design/memory-plan.md, Phase C). It holds the single authorised connection to Edge and nothing
// else: no Playwright, no stores, no task code. Each browser job runs in its own child process (src/job-runner.js), which
// connects Playwright to this process's local /cdp endpoint and is shown only the system's own tab (plus, for two named
// tasks, one tab the owner opened). When the job ends the child exits and everything it built goes with it.
//
// Same HTTP paths and answers as src/bridge.js, so the conductor, scripts/run.js and scripts/now.js do not change:
//   GET /status   GET /api/state   POST /run {file,args,trigger}   GET /job?from=n
//   POST /api/ops/force-stop   POST /api/ops/downloads-default   GET /api/diag
//   POST /lookout {expression} | {go: true} | {away: true}   the second tab, parked on the inbox list (src/inbox/lookout.js)
// Started by the conductor instead of the bridge when data/broker.enabled exists. Log: data/bridge.log.
// One broker serves one login (AID_LOGIN, set by that login's worker): its own port, tab file, history and browser.
// It imports only node: modules, settings, logins, cdp-endpoint, ws-server and node-flags: keep it that way, that is what keeps it small.
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { settings, root } from './settings.js';
import * as logins from './logins.js';
import { browserOf, debugEndpoint, liveEndpoint } from './cdp-endpoint.js';
import { acceptWebSocket } from './ws-server.js';
import { FLAGS } from './node-flags.js';

mkdirSync(path.join(root, 'data'), { recursive: true });
const LOGIN = logins.must(null, 'the browser connection');
const PORTS = logins.get(LOGIN).ports;
const INSTANCE = randomUUID().slice(0, 8); // job numbers start again with every broker; this tells one broker's from the next
const historyFile = logins.pathOf(LOGIN, 'history.jsonl');
const tabFile = logins.pathOf(LOGIN, 'tab.json');
const stamp = () => new Date().toLocaleString('sv-SE');
const say = (m) => console.log(`${stamp()} [broker ${LOGIN}] ${m}`);
process.on('uncaughtException', (e) => say(`error: ${e.stack?.split('\n').slice(0, 3).join(' | ')}`));
process.on('unhandledRejection', (e) => say(`rejection: ${e?.message ?? e}`));

// ------------------------------------------------------------------ the connection to Edge (auto re-attach)
let up = null;                 // WebSocket to Edge, or null
let attaching = null;
let attachNote = 'not attached yet';
let nextId = 1e9;              // ids of the broker's own commands; a job's ids start at 1
const waiting = new Map();
let client = null;             // the job child's connection to /cdp
let sessions = new Set();      // sessions opened for the current job
let tabs = new Set();          // targets the current job may see
let poll = null;
const stats = { toJob: 0, toEdge: 0, refused: 0 };

const call = (method, params = {}, sessionId = undefined) => new Promise((ok, no) => {
  if (!up) return no(new Error('the browser is not attached'));
  const id = nextId++;
  waiting.set(id, { ok, no });
  up.send(JSON.stringify({ id, method, params, sessionId }));
});

function onEdgeMessage(data) {
  const m = JSON.parse(data);
  if (m.id !== undefined && waiting.has(m.id)) {
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    return m.error ? w.no(new Error(m.error.message)) : w.ok(m.result);
  }
  // what belongs to the lookout's tab never reaches a job
  if (m.sessionId && m.sessionId === look.session) return;
  if (m.method === 'Target.attachedToTarget' && m.params.targetInfo?.targetId === look.target) return void (look.session = m.params.sessionId);
  if (m.method === 'Target.detachedFromTarget' && m.params.sessionId === look.session) return void Object.assign(look, { session: null, world: null });
  if (!m.sessionId && m.method === 'Target.attachedToTarget') sessions.add(m.params.sessionId);
  if (!m.sessionId && m.method === 'Target.detachedFromTarget') sessions.delete(m.params.sessionId);
  if (client) { stats.toJob++; client.send(data); }
}

function ensure() {
  if (up) return Promise.resolve();
  if (attaching) return attaching;
  const own = ['launch', 'lightpanda'].includes(browserOf().attach);
  attachNote = own ? 'attaching to its browser' : 'attaching — click "Allow" in the browser if it asks';
  say(attachNote);
  attaching = (async () => {
    const live = await liveEndpoint();
    // an added login's browser either answers from its own folder or is closed; nothing else is tried
    if (!live && own) throw new Error('its browser is closed');
    const ws = (live ?? debugEndpoint()).ws;
    const sock = new WebSocket(ws);
    await new Promise((ok, no) => {
      const t = setTimeout(() => { try { sock.close(); } catch {} no(new Error('the browser did not answer within 120 s (Allow not clicked?)')); }, 120000);
      sock.onopen = () => { clearTimeout(t); ok(); };
      sock.onerror = () => { clearTimeout(t); no(new Error('could not open the debugging connection to the browser')); };
    });
    sock.onmessage = (ev) => { try { onEdgeMessage(ev.data); } catch (e) { say(`bad message from Edge: ${e.message}`); } };
    sock.onclose = () => {
      up = null;
      attachNote = 'browser disconnected';
      say(attachNote);
      for (const w of waiting.values()) w.no(new Error('browser disconnected'));
      Object.assign(look, { target: null, session: null, world: null });
      waiting.clear();
      client?.close();
    };
    up = sock;
    // in case an earlier Playwright connection in this Edge session redirected downloads
    await call('Browser.setDownloadBehavior', { behavior: 'default' }).catch(() => {});
    attachNote = `attached on debug port ${new URL(ws).port}`;
    say(attachNote);
  })()
    .catch((e) => { attachNote = e.message.split('\n')[0]; throw e; })
    .finally(() => (attaching = null));
  return attaching;
}
setInterval(() => !up && ensure().catch(() => {}), 30_000);
ensure().catch((e) => say('attach failed: ' + e.message.split('\n')[0]));

// ------------------------------------------------------------------ the system's tab
async function ensureTab() {
  const saved = existsSync(tabFile) ? JSON.parse(readFileSync(tabFile, 'utf8')).targetId : null;
  const { targetInfos } = await call('Target.getTargets');
  if (saved && targetInfos.some((t) => t.type === 'page' && t.targetId === saved)) return saved;
  const { targetId } = await call('Target.createTarget', { url: settings.linkedin.jobsUrl });
  writeFileSync(tabFile, JSON.stringify({ targetId }));
  await new Promise((r) => setTimeout(r, 2200 + Math.random() * 3900)); // the pause src/tab.js took after opening its tab
  return targetId;
}

// ------------------------------------------------------------------ the lookout: a second tab, parked on the inbox list
// LinkedIn shows every new message there by itself, and no conversation is open, so nothing is marked as read. It is looked at
// while jobs run too, through a session of its own that no job is shown. What it means is worked out in src/inbox/lookout.js.
const LOOKOUT = 'https://www.linkedin.com/messaging/compose/';
const lookFile = logins.pathOf(LOGIN, 'lookout.json');
const look = { target: null, session: null, world: null };
const soon = (p, ms = 12000) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('the lookout tab does not answer')), ms))]);
const inLook = (method, params) => soon(call(method, params, look.session));
/** the tab, attached and awake; made in the background when it is not there. true when it was made now */
async function lookTab() {
  if (look.session) return false;
  const saved = existsSync(lookFile) ? JSON.parse(readFileSync(lookFile, 'utf8')).targetId : null;
  const { targetInfos } = await soon(call('Target.getTargets'));
  let made = false;
  look.target = saved && targetInfos.some((t) => t.type === 'page' && t.targetId === saved) ? saved : null;
  if (!look.target) {
    look.target = (await soon(call('Target.createTarget', { url: LOOKOUT, background: true }))).targetId;
    writeFileSync(lookFile, JSON.stringify({ targetId: look.target }));
    made = true;
  }
  look.session = (await soon(call('Target.attachToTarget', { targetId: look.target, flatten: true }))).sessionId;
  look.world = null;
  // behind other tabs it would fall asleep, and LinkedIn would stop telling it anything
  await inLook('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  await inLook('Page.setWebLifecycleState', { state: 'active' }).catch(() => {});
  return made;
}
/** the value of an expression, worked out beside the page's own scripts and not among them */
async function lookFor(expression) {
  for (const again of [true, false]) {
    if (!look.world) {
      const { frameTree } = await inLook('Page.getFrameTree', {});
      look.world = (await inLook('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'lookout' })).executionContextId;
    }
    try {
      const r = await inLook('Runtime.evaluate', { expression, contextId: look.world, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split('\n')[0] ?? 'the look failed');
      return r.result.value;
    } catch (e) {
      look.world = null; // the page has moved on: its old world is gone
      if (!again || !/context|world/i.test(e.message)) throw e;
    }
  }
}
async function lookout({ expression = null, go = false, away = false }) {
  if (!up) return { ok: false, why: 'the browser is not attached' };
  if (away) {
    if (look.target) await soon(call('Target.closeTarget', { targetId: look.target })).catch(() => {});
    Object.assign(look, { target: null, session: null, world: null });
    rmSync(lookFile, { force: true });
    return { ok: true };
  }
  try {
    const made = await lookTab();
    if (go && !made) { look.world = null; await inLook('Page.navigate', { url: LOOKOUT }); }
    return { ok: true, made: made || go, value: expression && !made && !go ? await lookFor(String(expression)) : null };
  } catch (e) {
    if (/does not answer|session|target/i.test(e.message)) Object.assign(look, { session: null, world: null });
    return { ok: false, why: e.message.split('\n')[0] };
  }
}

// Tasks that work on a tab the owner opened: they may see that one tab too. Every other task sees only the system's tab.
const EXPOSE = {
  'src/tasks/fill-chat.js': (url, args) => /linkedin\.com\/messaging\//.test(url) || url.split('?')[0] === String(args.url ?? '').split('?')[0],
  'src/tasks/ch-key.js': (url) => /developer\.company-information\.service\.gov\.uk/.test(url),
};

// ------------------------------------------------------------------ the relay (follows Playwright's own single-tab relay, cdpRelay.ts)
const attachTab = async (targetId) => { tabs.add(targetId); await call('Target.attachToTarget', { targetId, flatten: true }); };

async function fromJob(text, ctx) {
  const c = JSON.parse(text);
  const reply = (result) => client?.send(JSON.stringify({ id: c.id, result }));
  const refuse = (why) => { stats.refused++; client?.send(JSON.stringify({ id: c.id, error: { message: why } })); };
  if (!c.sessionId) {
    switch (c.method) {
      case 'Target.setAutoAttach': // never browser-wide: the system's tab first, the task's allowed extras after it
        reply({});
        await attachTab(ctx.targetId).catch(() => {});
        if (ctx.tab) await attachTab(ctx.tab).catch(() => {});
        if (ctx.expose) poll = setInterval(async () => {
          const all = await call('Target.getTargets').catch(() => null);
          for (const t of all?.targetInfos ?? []) if (t.type === 'page' && t.targetId !== look.target && !tabs.has(t.targetId) && ctx.expose(t.url)) await attachTab(t.targetId).catch(() => {});
        }, 700);
        return;
      case 'Browser.setDownloadBehavior': return reply({}); // Edge's own download setting is left alone
      case 'Browser.close': return reply({});               // never close the owner's browser
      case 'Browser.getVersion': case 'Target.getTargetInfo': break; // forwarded
      case 'Target.closeTarget': case 'Target.activateTarget':
        if (!tabs.has(c.params?.targetId)) return refuse('not a tab this job may touch');
        break;
      default: return refuse(`${c.method} is not available through the broker`);
    }
  }
  stats.toEdge++;
  up?.send(text);
}

async function endClient() {
  client = null;
  clearInterval(poll);
  for (const s of sessions) await call('Target.detachFromTarget', { sessionId: s }).catch(() => {});
  sessions = new Set();
  tabs = new Set();
}

// ------------------------------------------------------------------ jobs (one at a time, each in its own process)
let busy = false;
let child = null;
let job = { id: 0, file: null, log: [], done: true, ok: true, error: null, result: undefined };
let lastJob = null;
const history = existsSync(historyFile)
  ? readFileSync(historyFile, 'utf8').trim().split('\n').filter(Boolean).slice(-30).map((l) => JSON.parse(l))
  : [];

// The first login's browser is shared with the deal-flow-desk system. While a job of ours runs there, this file says so in
// this system's name; its guard stays out while a living process holds it.
const OWNER = 'account-intelligence-desk';
const sharedLock = path.join(os.homedir(), '.linkedin-browser.lock');
const holder = () => {
  try {
    const l = JSON.parse(readFileSync(sharedLock, 'utf8'));
    try { process.kill(l.pid, 0); } catch (e) { if (e.code !== 'EPERM') return null; }
    return l;
  } catch {
    return null;
  }
};
const takeShared = () => LOGIN !== logins.FIRST || ((holder()?.owner ?? OWNER) === OWNER && (writeFileSync(sharedLock, JSON.stringify({ owner: OWNER, pid: process.pid, at: new Date().toISOString() })), true));
const giveShared = () => { if (LOGIN === logins.FIRST && holder()?.pid === process.pid) rmSync(sharedLock, { force: true }); };
process.on('exit', giveShared);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));

/** open: a linkedin.com address to open in a tab of its own; the job then sees that tab and the system's, and no other */
function startJob(file, args = {}, trigger = 'manual', open = null) {
  if (busy) return null;
  busy = true;
  const j = (job = { id: job.id + 1, file, args, trigger, started: stamp(), log: [], done: false, ok: null, error: null, result: undefined });
  const log = (line) => { j.log.push(line); console.log(`[job ${j.id}] ${line}`); };
  let peak = 0;
  let stopped = false;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    j.done = true;
    j.finished = stamp();
    busy = false;
    giveShared();
    child = null;
    lastJob = { file, peakRssMB: Math.round(peak / 1048576) };
    try { fetch(`http://127.0.0.1:${PORTS.wake}/wake`, { method: 'POST', signal: AbortSignal.timeout(500) }).catch(() => {}); } catch {}
    const rec = { id: j.id, file, args, trigger, started: j.started, finished: j.finished, ok: j.ok, error: j.error, summary: j.result?.summary ?? null };
    history.push(rec);
    if (history.length > 30) history.shift();
    appendFileSync(historyFile, JSON.stringify(rec) + '\n');
  };
  (async () => {
    let err = '';
    try {
      await ensure();
      const targetId = await ensureTab();
      const norm = String(file).replace(/\\/g, '/');
      if (open) {
        j.tab = (await call('Target.createTarget', { url: open })).targetId;
        log('opened a tab for this job');
      }
      const ctx = { targetId, tab: j.tab ?? null, expose: !open && EXPOSE[norm] ? (url) => EXPOSE[norm](url, args) : null };
      relayCtx = ctx;
      child = fork(path.join(root, 'src', 'job-runner.js'), [], { cwd: root, execArgv: FLAGS.job, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
      child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
      child.stdout.on('data', () => {});
      child.on('message', (m) => {
        if (m.log !== undefined) log(m.log);
        if (m.mem) peak = Math.max(peak, m.mem);
        if (m.done) {
          j.ok = m.ok;
          j.result = m.result;
          j.error = m.error;
        }
      });
      child.on('exit', (code) => {
        if (j.ok === null) {
          j.ok = false;
          j.error = stopped ? 'stopped by you' : /heap out of memory/i.test(err) || code === 134 ? 'job ran out of memory (256 MB ceiling)' : `job process ended (code ${code})`;
          log('ERROR: ' + j.error);
        }
        endClient();
        finish();
      });
      child.send({ file, args, trigger, login: LOGIN, tab: !!j.tab, endpoint: `ws://127.0.0.1:${PORTS.api}/cdp` });
      j.stop = () => { stopped = true; child?.kill(); };
    } catch (e) {
      j.ok = false;
      j.error = e.message.split('\n')[0];
      log('ERROR: ' + j.error);
      finish();
    }
  })();
  return j;
}
let relayCtx = null;

// ------------------------------------------------------------------ http
const body = (req) => new Promise((res) => {
  let d = '';
  req.on('data', (c) => (d += c));
  req.on('end', () => { try { res(d ? JSON.parse(d) : {}); } catch { res({}); } });
});

const handler = async (req, res) => {
  const send = (code, obj) => {
    if (res.headersSent) return res.end();
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/status') return send(200, { connected: !!up, busy, login: LOGIN, instance: INSTANCE, attachNote, lookout: true });
    if (url.pathname === '/api/state') {
      return send(200, {
        login: LOGIN,
        connected: !!up,
        attachNote,
        busy,
        now: stamp(),
        job: { id: job.id, file: job.file, trigger: job.trigger, started: job.started, done: job.done, ok: job.ok, error: job.error, log: job.log.slice(-200) },
        schedule: [],
        history: history.slice(-12).reverse(),
      });
    }
    if (url.pathname === '/run' && req.method === 'POST') {
      const b = await body(req);
      if (b.login && b.login !== LOGIN) return send(400, { ok: false, error: `this is the browser of ${LOGIN}, not of ${b.login}` });
      if (b.open && !/^https:\/\/www\.linkedin\.com\//.test(b.open)) return send(400, { ok: false, error: 'only a www.linkedin.com address can be opened' });
      if (busy) return send(409, { ok: false, error: `busy with ${job.file}` });
      if (!takeShared()) return send(409, { ok: false, error: `browser locked by ${holder()?.owner}` });
      const j = startJob(b.file, b.args ?? {}, b.trigger ?? 'manual', b.open ?? null);
      return send(202, { id: j.id, instance: INSTANCE });
    }
    if (url.pathname === '/lookout' && req.method === 'POST') return send(200, await lookout(await body(req)));
    if (url.pathname === '/job') {
      const from = Number(url.searchParams.get('from') ?? 0);
      return send(200, { id: job.id, instance: INSTANCE, tab: job.tab ?? null, file: job.file, done: job.done, ok: job.ok, error: job.error, result: job.result, log: job.log.slice(from), next: job.log.length });
    }
    if (url.pathname === '/api/ops/force-stop' && req.method === 'POST') {
      if (!busy || !job.stop) return send(200, { ok: true, note: 'nothing running' });
      job.stop();
      return send(200, { ok: true, note: 'job process ended' });
    }
    if (url.pathname === '/api/ops/downloads-default' && req.method === 'POST') return send(200, { ok: true }); // the relay never lets Playwright change Edge's download setting
    if (url.pathname === '/api/schedule/toggle') return send(404, { error: 'no schedule here' });
    if (url.pathname === '/api/diag') {
      let attachedTabs = null;
      if (up) attachedTabs = (await call('Target.getTargets').catch(() => ({ targetInfos: [] }))).targetInfos.filter((t) => t.type === 'page' && t.attached).length;
      const m = process.memoryUsage();
      return send(200, {
        login: LOGIN,
        pid: process.pid,
        uptimeMin: Math.round(process.uptime() / 60),
        memory: { rss: Math.round(m.rss / 1048576), heapUsed: Math.round(m.heapUsed / 1048576), external: Math.round(m.external / 1048576) },
        attached: !!up,
        attachedTabs,
        relay: { ...stats },
        lastJob,
      });
    }
    send(404, { error: 'not found' });
  } catch (e) {
    send(500, { ok: false, error: e.message });
  }
};

const server = http.createServer(handler);
server.on('upgrade', (req, socket, head) => {
  if (new URL(req.url, 'http://x').pathname !== '/cdp' || client || !child || !relayCtx) return socket.destroy(); // one job child at a time, only while a job runs
  const conn = acceptWebSocket(req, socket, head);
  if (!conn) return;
  client = conn;
  const ctx = relayCtx;
  conn.onmessage = (t) => fromJob(t, ctx).catch(() => {});
  conn.onclose = () => { endClient(); };
});
server.on('error', (e) => { // another broker already has the port: leave, or two of them stay attached to Edge
  say(`error: ${e.message}`);
  if (e.code === 'EADDRINUSE') process.exit(1);
});
server.listen(PORTS.api, '127.0.0.1', () => say(`API on http://127.0.0.1:${PORTS.api} (dashboard: the system process serves it)`));
