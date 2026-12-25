// Stops every process of this system cleanly:  npm run stop
//   1. the running browser job stops at its next safe step (a hold, taken away again at the end)
//   2. the conductor and the dashboard end, then the process that holds the browser connection
// Nothing is lost: queued work, pauses and limits are in the databases and carry on at the next start. The browser itself
// stays open. Uses only files and the local ports, so it also works when the databases wait for a migration.
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { root, settings } from '../src/settings.js';

const data = (...f) => path.join(root, 'data', ...f);
const json = (f) => {
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (port, p, method = 'GET') => fetch(`http://127.0.0.1:${port}${p}`, { method, signal: AbortSignal.timeout(4000) }).then((r) => r.json()).catch(() => null);
const alive = (f) => {
  try {
    const t = readFileSync(f, 'utf8').trim();
    const pid = Number(t.startsWith('{') ? JSON.parse(t).pid : t);
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
};

const ports = [{ api: settings.ports.api, wake: settings.ports.spare }, ...(json(data('logins.json'))?.logins ?? []).map((l) => l.ports).filter(Boolean)];
const locks = () => [data('conductor.lock'), data('system.lock'), data('web.lock'), ...(existsSync(data('logins')) ? readdirSync(data('logins')).map((id) => data('logins', id, 'conductor.lock')) : [])].filter(alive);

const pause = data('pause.json');
const was = existsSync(pause) ? readFileSync(pause, 'utf8') : null;
const mine = JSON.parse(was ?? 'null')?.reason !== 'hold';
if (mine) writeFileSync(pause, JSON.stringify({ kinds: ['all'], since: new Date().toISOString(), reason: 'hold', before: was ? JSON.parse(was) : null }, null, 2));
let stopped = true;
try {
  for (const p of ports) {
    for (let i = 0; ; i++) {
      const s = await get(p.api, '/status');
      if (!s?.busy) break;
      if (i === 0) console.log(`port ${p.api}: waiting for the running job to reach a safe step`);
      if (i > 100) { // over five minutes: it is not listening
        console.log(`port ${p.api}: the job did not stop by itself, ending it`);
        await get(p.api, '/api/ops/force-stop', 'POST');
        break;
      }
      await sleep(3000);
    }
  }
  await sleep(locks().length ? 4000 : 0); // the conductor writes down how the job ended
  if (locks().length) writeFileSync(data('conductor.stop'), new Date().toISOString());
  for (let i = 0; i < 25 && locks().length; i++) {
    for (const p of ports) if (p.wake) fetch(`http://127.0.0.1:${p.wake}/wake`, { method: 'POST', signal: AbortSignal.timeout(500) }).catch(() => {});
    await sleep(2000);
  }
  for (const f of locks()) {
    console.log(`ending process ${alive(f)} (${path.relative(root, f)})`);
    try { process.kill(alive(f)); } catch {}
  }
  for (const p of ports) {
    const pid = (await get(p.api, '/api/diag'))?.pid;
    if (pid) {
      process.kill(pid);
      console.log(`browser connection process ${pid} ended (port ${p.api})`);
    }
  }
  await sleep(1000);
  for (const f of locks()) { stopped = false; console.log(`still running: ${path.relative(root, f)}`); }
  for (const p of [settings.ports.dashboard, ...ports.map((x) => x.api)]) if (await get(p, '/api/diag')) { stopped = false; console.log(`something still answers on port ${p}`); }
} finally {
  if (existsSync(data('conductor.stop'))) rmSync(data('conductor.stop'));
  if (mine) {
    if (was) writeFileSync(pause, was);
    else rmSync(pause, { force: true });
  }
}
console.log(stopped ? 'Everything is stopped.' : 'Not everything stopped, see above.');
process.exit(stopped ? 0 : 1);
