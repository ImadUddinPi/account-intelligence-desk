// Prototype of the one-tab broker (docs/design/memory-plan.md, Phase C), run against a throwaway headless Edge with its
// own temporary profile. It never touches the owner's browser, LinkedIn or this project's data.
//   node scripts/dev/broker-spike/run.mjs
// Prints: what Playwright sees through the relay and directly, memory of the relay and of a job, and what is refused.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startRelay } from './relay.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(path.join(tmpdir(), 'broker-spike-'));
const exe = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean).map((d) => path.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find((p) => existsSync(p));
const edge = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });

/** run job.mjs; resolves to its JSON line. onMessage gets what the job sends over IPC. */
const job = (endpoint, { flags = [], args = [], onMessage = null } = {}) => new Promise((ok, no) => {
  const ch = spawn(process.execPath, [...flags, path.join(here, 'job.mjs'), endpoint, ...args], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let out = '';
  let err = '';
  ch.stdout.on('data', (d) => (out += d));
  ch.stderr.on('data', (d) => (err += d));
  if (onMessage) ch.on('message', onMessage);
  ch.on('exit', () => { try { ok(JSON.parse(out.trim().split('\n').pop())); } catch { no(new Error(err.split('\n').filter((l) => /Error|Timeout/.test(l)).slice(0, 3).join(' | ') || 'job printed nothing')); } });
});

try {
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
  const [port, wsPath] = readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
  const browserWs = `ws://127.0.0.1:${port}${wsPath}`;

  // a plain connection with Node's own WebSocket: make three ordinary tabs and one that stands for the system's tab
  const raw = new WebSocket(browserWs);
  await new Promise((ok, no) => { raw.onopen = ok; raw.onerror = () => no(new Error('built-in WebSocket could not connect')); });
  let id = 1;
  const pend = new Map();
  raw.onmessage = (e) => { const m = JSON.parse(e.data); pend.get(m.id)?.(m.result ?? m.error); };
  const cdp = (method, params = {}) => new Promise((ok) => { pend.set(id, ok); raw.send(JSON.stringify({ id: id++, method, params })); });
  const pages = async () => (await cdp('Target.getTargets')).targetInfos.filter((t) => t.type === 'page');
  for (const u of ['https://example.com/', 'https://example.org/']) await cdp('Target.createTarget', { url: u });
  const ours = (await cdp('Target.createTarget', { url: 'about:blank#spike-tab' })).targetId;
  await sleep(1500);
  console.log(`built-in WebSocket to Edge: connected; tabs open in the browser: ${(await pages()).length}`);

  const relay = await startRelay({ browserWs, targetId: ours });
  console.log('job 1 through the relay      ', JSON.stringify(await job(relay.url)));
  await sleep(300);
  console.log(`tabs still attached after job 1: ${(await pages()).filter((t) => t.attached).length}`);
  console.log('job 2, --max-semi-space-size=1', JSON.stringify(await job(relay.url, { flags: ['--max-semi-space-size=1'] })));
  const m = process.memoryUsage();
  console.log(`relay process: rss ${Math.round(m.rss / 1048576)} MB, heap ${Math.round(m.heapUsed / 1048576)} MB; messages to the job ${relay.stats.toClient}, to Edge ${relay.stats.toEdge}; events by domain ${JSON.stringify(relay.stats.events)}`);
  relay.close();

  console.log('directly, as the bridge does  ', JSON.stringify(await job(browserWs)));

  // a job allowed one extra tab (as fill-chat is), what it is refused, and its tab closed from outside half-way
  const relay2 = await startRelay({ browserWs, targetId: ours, expose: (u) => /example\.org/.test(u) });
  console.log('job with one allowed extra tab', JSON.stringify(await job(relay2.url, { args: ['--extra'], onMessage: async () => { await sleep(500); await cdp('Target.closeTarget', { targetId: ours }); } })));
  await sleep(400);
  console.log(`tabs still attached at the end: ${(await pages()).filter((t) => t.attached).length}; commands refused: ${relay2.stats.refused}`);
  relay2.close();
  raw.close();
} finally {
  edge.kill();
  await sleep(800);
  spawn('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' }).on('exit', () => { try { rmSync(profile, { recursive: true, force: true }); } catch {} });
}
