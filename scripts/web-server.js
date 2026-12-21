// The dashboard process. Serves the pages and every data route (src/web.js, hot-reloaded on edits) on the dashboard port
// (9340) so a slow page can never stall the bridge that holds the browser. The few paths that need the live browser
// connection (job state, run, job log, schedule toggle) are forwarded to the bridge's API port (9341).
// Started and kept running by the conductor (src/control/lanes.js) once data/web.enabled exists. Lock data/web.lock,
// log data/web.log. By hand:  npm run web
import http from 'node:http';
import path from 'node:path';
import { readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root, settings } from '../src/settings.js';
import { codeStamp } from '../src/stamp.js';

const lock = path.join(root, 'data', 'web.lock');
if (existsSync(lock)) {
  try {
    process.kill(Number(readFileSync(lock, 'utf8')), 0);
    console.log('already running');
    process.exit(0);
  } catch {}
}
writeFileSync(lock, String(process.pid));
process.on('exit', () => {
  try {
    if (Number(readFileSync(lock, 'utf8')) === process.pid) rmSync(lock);
  } catch {}
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
const say = (m) => console.log(`${new Date().toLocaleString('sv-SE')} [web] ${m}`);
process.on('uncaughtException', (e) => say(`error: ${e.stack?.split('\n').slice(0, 3).join(' | ')}`));
process.on('unhandledRejection', (e) => say(`rejection: ${e?.message ?? e}`));

const BRIDGE = settings.ports.api;
const BRIDGE_ONLY = new Set(['/status', '/api/state', '/run', '/job', '/api/schedule/toggle']);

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

function forward(req, res, url) {
  const up = http.request({ host: '127.0.0.1', port: BRIDGE, path: url.pathname + url.search, method: req.method, headers: req.headers, timeout: 60000 }, (r) => {
    res.writeHead(r.statusCode, r.headers);
    r.pipe(res);
  });
  up.on('error', () => {
    // the bridge is not up: the dashboard still loads and says so
    if (url.pathname === '/api/state') return json(res, 200, { connected: false, busy: false, attachNote: 'the bridge is not running (the conductor starts it)', job: { log: [] }, schedule: [], searches: [], history: [], store: {}, recentJobs: [] });
    json(res, 502, { ok: false, error: 'bridge not reachable' });
  });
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
    if (BRIDGE_ONLY.has(url.pathname)) return forward(req, res, url);
    if (await (await loadWeb()).handle(req, res, url)) return;
    json(res, 404, { error: 'not found' });
  } catch (e) {
    json(res, 500, { ok: false, error: e.message });
  }
};

http.createServer(handler).listen(settings.ports.dashboard, '127.0.0.1', () => say(`dashboard on http://127.0.0.1:${settings.ports.dashboard}, bridge at ${BRIDGE}`));
