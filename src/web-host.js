// The dashboard server, as a function: started inside the system process (scripts/conductor.js --system) or alone (scripts/web-server.js).
// Serves the dashboard page and every data route (src/web.js, hot-reloaded on edits) on the dashboard port. The few paths that
// need the live browser connection (job state, run, job log, force stop) are forwarded to the browser process of the login in
// the address (?login=L2). Without one they mean the first login: the deal-flow-desk system, which shares it, asks that way.
import http from 'node:http';
import path from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root, settings } from './settings.js';
import * as logins from './logins.js';
import { codeStamp } from './stamp.js';

const apiOf = (url) => logins.get(url.searchParams.get('login') || logins.FIRST).ports?.api;
const BRIDGE_ONLY = new Set(['/status', '/run', '/job', '/api/schedule/toggle', '/api/ops/force-stop', '/api/ops/downloads-default']);

let web = { stamp: 0, mod: null };
async function loadWeb() {
  const stamp = codeStamp();
  if (stamp !== web.stamp) web = { stamp, mod: await import(pathToFileURL(path.join(root, 'src', 'web.js')).href + `?t=${stamp}`) };
  return web.mod;
}

const json = (res, code, obj) => {
  if (res.headersSent) return res.end();
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
};

const DOWN = { connected: false, busy: false, attachNote: 'the browser process is not running (the worker of that login starts it)', job: { log: [] }, schedule: [], searches: [], history: [], store: {}, recentJobs: [] };

/** /api/state: the browser process's answer, plus what only needs the databases (the broker leaves these out) */
async function state(res, url) {
  let s;
  try {
    s = await (await fetch(`http://127.0.0.1:${apiOf(url)}/api/state`, { signal: AbortSignal.timeout(10000) })).json();
  } catch {
    return json(res, 200, DOWN);
  }
  if (!s.searches) {
    const file = path.join(root, 'config', 'searches.json');
    s.searches = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).searches : [];
    try {
      const store = await import(pathToFileURL(path.join(root, 'src', 'store.js')).href + `?t=${codeStamp()}`);
      s.store = store.stats();
      s.recentJobs = store.recentJobs(15);
    } catch { s.store ??= {}; s.recentJobs ??= []; }
  }
  json(res, 200, s);
}

function forward(req, res, url) {
  const up = http.request({ host: '127.0.0.1', port: apiOf(url), path: url.pathname + url.search, method: req.method, headers: req.headers, timeout: 60000 }, (r) => {
    res.writeHead(r.statusCode, r.headers);
    r.pipe(res);
  });
  up.on('error', () => json(res, 502, { ok: false, error: 'browser process not reachable' }));
  up.on('timeout', () => up.destroy());
  req.pipe(up);
}

const handler = async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(readFileSync(path.join(root, 'src', 'dashboard.html')));
    }
    if (url.pathname === '/api/state') return state(res, url);
    if (BRIDGE_ONLY.has(url.pathname)) return forward(req, res, url);
    if (await (await loadWeb()).handle(req, res, url)) return;
    json(res, 404, { error: 'not found' });
  } catch (e) {
    json(res, 500, { ok: false, error: e.message });
  }
};

/** Listens on the dashboard port. When the port is still held (an old web-server process), logs it and tries again every minute. */
export function startWebHost({ say }) {
  const server = http.createServer(handler);
  const listen = () => server.listen(settings.ports.dashboard, '127.0.0.1');
  server.on('listening', () => say(`dashboard on http://127.0.0.1:${settings.ports.dashboard}`));
  server.on('error', (e) => {
    say(`dashboard port ${settings.ports.dashboard}: ${e.code ?? e.message}; trying again in 60 s`);
    setTimeout(listen, 60000);
  });
  listen();
  return server;
}
