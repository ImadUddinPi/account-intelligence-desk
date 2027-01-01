// Long-lived bridge: owns the single Edge connection, runs tasks, hosts the scheduler and the dashboard.
//   dashboard  http://127.0.0.1:<ports.dashboard>/
//   API        http://127.0.0.1:<ports.api>   (same handler on both ports)
//     GET  /status                  -> { connected, busy }
//     GET  /api/state               -> everything the dashboard shows
//     POST /run {file, args}        -> start a task module, returns {id}   (409 if one is running)
//     GET  /job?from=<n>            -> progress of the current/last job
//     POST /api/schedule/toggle {name}
import http from 'node:http';
import path from 'node:path';
import { readFileSync, appendFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { connect } from './browser.js';
import { ownTab } from './tab.js';
import * as h from './human.js';
import { settings, root } from './settings.js';
import * as logins from './logins.js';
import { loadSchedule, saveSchedule, dueEntries, nextRuns, markFired } from './scheduler.js';
import { stats as storeStats, recentJobs } from './store.js';
import { codeStamp } from './stamp.js';

mkdirSync(path.join(root, 'data'), { recursive: true });
const LOGIN = logins.must(null, 'the browser connection');
const PORTS = logins.get(LOGIN).ports;
const historyFile = logins.pathOf(LOGIN, 'history.jsonl');
const stamp = () => new Date().toLocaleString('sv-SE');
const say = (m) => console.log(`${stamp()} [bridge] ${m}`);

// ------------------------------------------------------------------ Edge connection (auto re-attach)
let conn = null;
let attaching = null;
let attachNote = 'not attached yet';

function ensure() {
  if (conn?.browser.isConnected()) return Promise.resolve(conn);
  if (attaching) return attaching;
  attachNote = 'attaching — click "Allow" in the browser if it asks';
  say(attachNote);
  attaching = connect()
    .then((c) => {
      conn = c;
      attachNote = `attached on debug port ${c.port}`;
      say(attachNote);
      c.browser.on('disconnected', () => {
        attachNote = 'browser disconnected';
        say(attachNote);
      });
      return c;
    })
    .catch((e) => {
      attachNote = e.message.split('\n')[0];
      throw e;
    })
    .finally(() => (attaching = null));
  return attaching;
}
const connected = () => !!conn?.browser.isConnected();
setInterval(() => !connected() && ensure().catch(() => {}), 30_000);
ensure().catch((e) => say('attach failed: ' + e.message.split('\n')[0]));

// ------------------------------------------------------------------ jobs (one at a time)
let busy = false;
let job = { id: 0, file: null, log: [], done: true, ok: true, error: null, result: undefined };
const history = existsSync(historyFile)
  ? readFileSync(historyFile, 'utf8').trim().split('\n').filter(Boolean).slice(-30).map((l) => JSON.parse(l))
  : [];

function startJob(file, args = {}, trigger = 'manual') {
  if (busy) return null;
  busy = true;
  const j = (job = { id: job.id + 1, file, args, trigger, started: stamp(), log: [], done: false, ok: null, error: null, result: undefined });
  const log = (...a) => {
    const line = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
    j.log.push(line);
    console.log(`[job ${j.id}] ${line}`);
  };
  (async () => {
    try {
      const { context } = await ensure();
      const page = await ownTab(context);
      const mod = await import(pathToFileURL(path.resolve(root, file)).href + `?t=${codeStamp()}`);
      j.result = await mod.default({ page, h, context, log, args, trigger });
      j.ok = true;
    } catch (e) {
      j.ok = false;
      j.error = e.message.split('\n')[0];
      log('ERROR: ' + j.error);
    } finally {
      j.done = true;
      j.finished = stamp();
      busy = false;
      // tell the conductor the bridge is free, so the next queued item starts at once (it keeps its normal cadence otherwise)
      try { fetch(`http://127.0.0.1:${PORTS.wake}/wake`, { method: 'POST', signal: AbortSignal.timeout(500) }).catch(() => {}); } catch {}
      const rec = { id: j.id, file, args, trigger, started: j.started, finished: j.finished, ok: j.ok, error: j.error, summary: j.result?.summary ?? null };
      history.push(rec);
      if (history.length > 30) history.shift();
      appendFileSync(historyFile, JSON.stringify(rec) + '\n');
    }
  })();
  return j;
}

// ------------------------------------------------------------------ scheduler tick
setInterval(() => {
  for (const { entry, key, time } of dueEntries()) {
    if (!connected()) continue; // stays due until its grace window ends, so it fires once Edge is back
    if (busy) continue;
    markFired(key);
    say(`schedule "${entry.name}" (${time}) -> ${entry.task}`);
    startJob(entry.task, entry.args ?? {}, `schedule:${entry.name}@${time}`);
  }
}, 30_000);

// ------------------------------------------------------------------ http
const body = (req) =>
  new Promise((res) => {
    let d = '';
    req.on('data', (c) => (d += c));
    req.on('end', () => {
      try {
        res(d ? JSON.parse(d) : {});
      } catch {
        res({});
      }
    });
  });

// web.js is re-imported whenever any source file changes (codeStamp; data/deploy.hold freezes it), so pages/routes
// can be edited without restarting the bridge
let web = { stamp: 0, mod: null };
async function loadWeb() {
  const stamp = codeStamp();
  if (stamp !== web.stamp) web = { stamp, mod: await import(pathToFileURL(path.join(root, 'src', 'web.js')).href + `?t=${stamp}`) };
  return web.mod;
}

const handler = async (req, res) => {
  const send = (code, obj) => {
    if (res.headersSent) return res.end(); // a route already answered and then failed: finish, never crash the bridge
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(readFileSync(path.join(root, 'src', 'dashboard.html')));
    }
    if (url.pathname === '/status') return send(200, { connected: connected(), busy });
    if (url.pathname === '/api/state') {
      const searchesFile = path.join(root, 'config', 'searches.json');
      return send(200, {
        connected: connected(),
        attachNote,
        busy,
        now: stamp(),
        job: { id: job.id, file: job.file, trigger: job.trigger, started: job.started, done: job.done, ok: job.ok, error: job.error, log: job.log.slice(-200) },
        schedule: nextRuns(),
        searches: existsSync(searchesFile) ? JSON.parse(readFileSync(searchesFile, 'utf8')).searches : [],
        history: history.slice(-12).reverse(),
        store: storeStats(),
        recentJobs: recentJobs(15),
      });
    }
    if (url.pathname === '/run' && req.method === 'POST') {
      const b = await body(req);
      const j = startJob(b.file, b.args ?? {}, b.trigger ?? 'manual');
      return j ? send(202, { id: j.id }) : send(409, { ok: false, error: `busy with ${job.file}` });
    }
    if (url.pathname === '/job') {
      const from = Number(url.searchParams.get('from') ?? 0);
      return send(200, { id: job.id, file: job.file, done: job.done, ok: job.ok, error: job.error, result: job.result, log: job.log.slice(from), next: job.log.length });
    }
    if (url.pathname === '/api/schedule/toggle' && req.method === 'POST') {
      const { name } = await body(req);
      const s = loadSchedule();
      const e = s.entries.find((x) => x.name === name);
      if (!e) return send(404, { error: 'no such schedule' });
      e.enabled = !e.enabled;
      saveSchedule(s);
      return send(200, { name, enabled: e.enabled });
    }
    if (await (await loadWeb()).handle(req, res, url)) return;
    send(404, { error: 'not found' });
  } catch (e) {
    send(500, { ok: false, error: e.message });
  }
};

// the dashboard port belongs to scripts/web-server.js once data/web.enabled exists (the bridge then serves only the API)
const ports = [['api', PORTS.api]];
if (!existsSync(path.join(root, 'data', 'web.enabled'))) ports.push(['dashboard', settings.ports.dashboard]);
for (const [name, port] of ports) {
  http.createServer(handler).listen(port, '127.0.0.1', () => say(`${name} on http://127.0.0.1:${port}`));
}
