// Daily fill loop: keeps today's invitations planned (planFill in src/tasks/connect-people.js) and sends each one
// when its time comes. When the bridge is free it runs connect-people with max 1; when a people batch is running,
// the batch sends it between two companies. Re-plans every ~20 min (new day, leftovers). Detached, like the runner:
//   Start-Process node scripts\connect-fill.js -WindowStyle Hidden        log: data/connect-fill.log
import path from 'node:path';
import { appendFileSync, writeFileSync, existsSync, readFileSync, unlinkSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root } from '../src/settings.js';

const base = 'http://127.0.0.1:9341';
const logFile = path.join(root, 'data', 'connect-fill.log');
const lock = path.join(root, 'data', 'connect-fill.lock');
const log = (s) => appendFileSync(logFile, `${new Date().toLocaleString('sv-SE')} ${s}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${Date.now()}`);

if (existsSync(lock)) {
  const pid = Number(readFileSync(lock, 'utf8'));
  try {
    process.kill(pid, 0);
    console.log(`already running (pid ${pid})`);
    process.exit(0);
  } catch {}
}
writeFileSync(lock, String(process.pid));
process.on('exit', () => {
  try {
    unlinkSync(lock);
  } catch {}
});
log(`fill loop started (pid ${process.pid})`);

let lastPlan = 0;
for (;;) {
  try {
    const cp = await fresh('tasks/connect-people.js');
    if (Date.now() - lastPlan > 20 * 60000) {
      // keep Edge's downloads in Edge's own folder even after the bridge re-attaches (idempotent, no LinkedIn page)
      await fetch(`${base}/api/ops/downloads-default`, { method: 'POST' }).catch(() => null);
      const r = await cp.planFill(log);
      if (!r.planned) log(`fill: ${r.note}`);
      lastPlan = Date.now();
    }
    const [ps, pace] = await Promise.all([fresh('people-store.js'), fresh('pacing.js')]);
    const due = ps.connectQueued(5, { source: 'fill' });
    let blocked = cp.connectBlocked(ps, pace);
    // the daily total (all sources) is the fill target: once reached, the rest moves to tomorrow (planFill)
    const perDay = JSON.parse(readFileSync(path.join(root, 'config', 'people-searches.json'), 'utf8')).fill?.perDay;
    if (!blocked && perDay && ps.connectCounts().today >= perDay) {
      blocked = `today's ${perDay} reached`;
      if (due.length) {
        await cp.planFill(log);
        lastPlan = Date.now();
      }
    }
    // spacing from the last invitation of any kind (Do now, a batch's between-step send, your clicks)
    const gapMin = JSON.parse(readFileSync(path.join(root, 'config', 'people-searches.json'), 'utf8')).fill?.minGapMinutes ?? 8;
    const lastAt = ps.db.prepare(`SELECT max(done_at) t FROM connect_queue WHERE state IN ('sent','pending','accepted','left_sent') AND done_at IS NOT NULL`).get().t;
    const tooSoon = lastAt && Date.now() - new Date(lastAt).getTime() < gapMin * 60000;
    if (due.length && (pace.paused('connect') || tooSoon)) {
      // on hold (scripts/now.js or pause.js): due ones wait
    } else if (due.length && !blocked && !pace.quietNow()) {
      const st = await fetch(`${base}/status`).then((r) => r.json()).catch(() => null);
      if (st?.connected && !st.busy) {
        const res = await fetch(`${base}/run`, { method: 'POST', body: JSON.stringify({ file: 'src/tasks/connect-people.js', args: { max: 1, source: 'fill' }, trigger: 'fill' }) }).catch(() => null);
        log(`due: ${due[0].name} — ${res?.status === 202 ? 'sending now' : `could not start (${res?.status ?? 'no bridge'})`}`);
        // at least minGapMinutes before the next one, so a backlog (after a long batch) doesn't go out in a burst
        const gap = (JSON.parse(readFileSync(path.join(root, 'config', 'people-searches.json'), 'utf8')).fill?.minGapMinutes ?? 8) * 60000;
        await sleep(rand(gap, gap * 1.6));
        continue;
      }
    } else if (due.length && blocked) log(`due ${due.length}, waiting: ${blocked}`);
  } catch (e) {
    log(`error: ${e.message.split('\n')[0]}`);
  }
  await sleep(rand(60000, 120000));
}
