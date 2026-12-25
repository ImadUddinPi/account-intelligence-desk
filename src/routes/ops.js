// Routes: ops. Split out of src/web.js; loaded fresh per request by web.js.
import { fresh, readBody, queueMod, nowMod } from './util.js';
import path from 'node:path';
import { settings, root } from '../settings.js';

// forceStop patches the browser pages, so it must run in the process that holds them (the bridge/broker), not the dashboard's
const forceStopRemote = () => fetch(`http://127.0.0.1:${settings.ports.api}/api/ops/force-stop`, { method: 'POST' }).then((r) => r.json()).then((j) => j.note ?? 'stop requested').catch(() => 'browser process not reachable');

// "Do now" tasks the Operations page may start (scripts/now.js interrupts the background work, runs it, resumes)
const NOW_TASKS = {
  'send-invite': ['src/tasks/connect-people.js', { max: 1 }],
  'invite-tracker': ['src/tasks/invite-tracker.js', {}],
  'network-inventory': ['src/tasks/network-inventory.js', {}],
  'accept-check': ['src/tasks/accept-check.js', {}],
  'people-one': ['src/tasks/search-people.js', { pending: true, max: 1 }],
};
/** last resort for Stop: make the running job's browser calls fail until the bridge is idle again */
async function forceStop() {
  const pw = await import('playwright-core');
  const objs = pw.chromium?._connection?._objects;
  if (!objs) return 'browser connection not reachable';
  const pages = [...objs.values()].filter((o) => o?._type === 'Page' && !o.isClosed?.() && !o.__ccStopped);
  const M = ['goto', 'evaluate', 'reload', 'waitForSelector', 'content'];
  const stop = async () => {
    throw new Error('stopped by you');
  };
  for (const p of pages) {
    p.__ccStopped = true;
    for (const m of M) p[m] = stop;
  }
  const t0 = Date.now();
  const iv = setInterval(async () => {
    const st = await fetch(`http://127.0.0.1:${settings.ports.api}/status`).then((r) => r.json()).catch(() => null);
    if ((st && !st.busy) || Date.now() - t0 > 20 * 60000) {
      clearInterval(iv);
      for (const p of pages) {
        for (const m of M) delete p[m];
        delete p.__ccStopped;
      }
    }
  }, 3000);
  return `forced: ${pages.length} tab(s) blocked until the job ends`;
}

export async function handle({ req, res, url, sendJson }) {
  if (url.pathname === '/api/diag/heap' && req.method === 'POST') { // a heap snapshot of this process: blocks it for a few seconds, the file can exceed 100 MB; for investigating, never on a timer
    const v8 = await import('node:v8');
    return sendJson(200, { ok: true, file: v8.writeHeapSnapshot(path.join(root, 'data')) });
  }
  if (url.pathname === '/api/ops/force-stop' && req.method === 'POST') return sendJson(200, { ok: true, note: await forceStop() });
  // ---------------------------------------------------------------- control plane (docs/design/control-plane.md)
  // Hold / Resume / Do now / Stop all act on the work queue; only scripts/conductor.js starts browser work.
  if (url.pathname === '/api/ops/hold-state') {
    const p = (await fresh('pacing.js')).paused('all');
    return sendJson(200, { held: !!p, reason: p?.reason ?? null });
  }
  if (url.pathname === '/api/ops') return sendJson(200, await (await fresh('ops.js')).opsState());
  if (url.pathname === '/api/diag') {
    // live counters of this process (npm run diag); ?reset=1 starts the timings again
    const { snapshot, reset } = await import('../diag.js');
    const out = snapshot();
    if (url.searchParams.get('reset')) reset();
    try {
      // only the process that holds the browser connection has Playwright objects to count; do not load the library elsewhere
      const objs = /bridge\.js$/.test(process.argv[1] ?? '') ? (await import('playwright-core')).chromium?._connection?._objects : null;
      if (objs) {
        out.playwright = {};
        for (const o of objs.values()) out.playwright[o?._type ?? '?'] = (out.playwright[o?._type ?? '?'] ?? 0) + 1;
      }
    } catch {}
    // the dashboard runs inside the conductor, so these are the control process's own figures; the browser process's come beside them
    if (!/(bridge|broker)\.js$/.test(process.argv[1] ?? '')) out.bridge = await fetch(`http://127.0.0.1:${settings.ports.api}/api/diag`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json()).catch(() => null);
    return sendJson(200, out);
  }
  if (url.pathname === '/api/ops/hold' && req.method === 'POST') {
    (await nowMod()).hold();
    return sendJson(200, { ok: true, note: 'holding: running work stops at its next safe step; Do now still runs' });
  }
  if (url.pathname === '/api/ops/resume' && req.method === 'POST') {
    const left = (await nowMod()).resume();
    return sendJson(200, { ok: true, note: left ? `resumed; still paused from before: ${(left.kinds ?? []).join(', ')}` : 'resumed' });
  }
  // Stop: the running item stops at its next safe step (policy check). If it hasn't after 2 minutes (a task
  // without safe steps in a long loop), its browser calls are made to fail until the bridge is idle (last resort).
  if (url.pathname === '/api/ops/stop' && req.method === 'POST') {
    const b = await readBody(req);
    const Q = await queueMod();
    const w = b.id ? Q.get(b.id) : Q.running();
    if (w && Q.cancel(w.id)) {
      Q.wake?.();
      const id = w.id;
      setTimeout(async () => {
        if (Q.get(id)?.state === 'running') await forceStopRemote();
      }, 120000);
      return sendJson(202, { ok: true, note: `#${id} ${w.kind}: stops at its next safe step` });
    }
    if (b.force) return sendJson(202, { ok: true, note: await forceStopRemote() });
    return sendJson(404, { ok: false, error: 'nothing running from the queue' });
  }
  if (url.pathname === '/api/queue/add' && req.method === 'POST') {
    const b = await readBody(req);
    if (!/^src\/tasks\/[\w-]+\.js$/.test(b.task ?? '')) return sendJson(400, { ok: false, error: 'unknown task' });
    const kind = /run-searches/.test(b.task) ? 'jobs' : 'adhoc';
    const Q = await queueMod();
    const r = Q.enqueue({ kind, task: b.task, args: { ignoreQuiet: true, ...(b.args ?? {}) }, priority: kind === 'jobs' ? Q.PRIORITY.jobs : Q.PRIORITY.schedule, source: 'dashboard' });
    Q.wake?.();
    return sendJson(202, { ok: true, id: r.id });
  }
  if (url.pathname === '/api/queue') {
    const Q = await queueMod();
    return sendJson(200, { running: Q.running(), queued: Q.queued(), recent: Q.recent(15) });
  }
  if (url.pathname === '/api/plan/toggle' && req.method === 'POST') {
    const { name } = await readBody(req);
    const t = (await fresh('scheduler.js')).plan();
    const s = t.load();
    const e = s.entries.find((x) => x.name === name);
    if (!e) return sendJson(404, { error: 'no such entry' });
    e.enabled = !e.enabled;
    t.save(s);
    return sendJson(200, { name, enabled: e.enabled });
  }
  // give Edge's downloads back to Edge's own folder on the live connection (browser.js does it on every new attach)
  if (url.pathname === '/api/ops/downloads-default' && req.method === 'POST') {
    const pw = await import('playwright-core');
    const objs = pw.chromium?._connection?._objects;
    const browsers = objs ? [...objs.values()].filter((o) => o?._type === 'Browser') : [];
    if (!browsers.length) return sendJson(500, { ok: false, error: 'browser connection not reachable' });
    const { restoreDownloads } = await fresh('browser.js');
    const done = [];
    for (const b of browsers) done.push(await restoreDownloads(b));
    return sendJson(200, { ok: done.some(Boolean), browsers: browsers.length, restored: done });
  }
  if (url.pathname === '/api/ops/now' && req.method === 'POST') {
    const b = await readBody(req);
    const t = NOW_TASKS[b.task];
    if (!t) return sendJson(400, { ok: false, error: 'unknown task' });
    const r = (await nowMod()).runNow(t[0], t[1], { keepHold: !!b.keepHold });
    return sendJson(202, { ok: true, id: r.id, note: `${b.task}: #${r.id} queued at the top; the running work stops at its next safe step` });
  }
  return false;
}
