// Routes: ops. Split out of src/web.js; loaded fresh per request by web.js.
import { fresh, readBody, queueMod, nowMod } from './util.js';
import path from 'node:path';
import { root } from '../settings.js';
import { FIRST, all as allLogins, get as loginOf } from '../logins.js';

// forceStop patches the browser pages, so it must run in the process that holds them (the bridge/broker), not the dashboard's
const forceStopRemote = (login) => fetch(`http://127.0.0.1:${loginOf(login).ports.api}/api/ops/force-stop`, { method: 'POST' }).then((r) => r.json()).then((j) => j.note ?? 'stop requested').catch(() => 'browser process not reachable');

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
    const st = await fetch(`http://127.0.0.1:${loginOf(FIRST).ports.api}/status`).then((r) => r.json()).catch(() => null);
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
    // asked without a login (deal-flow-desk does), it is about the first login, whose account that system shares
    const login = url.searchParams.get('login') ?? FIRST;
    const p = (await fresh('pacing.js')).paused('all', login);
    return sendJson(200, { held: !!p, reason: p?.reason ?? null, login });
  }
  // the logins by name, for the filter in the top bar
  if (url.pathname === '/api/ops/logins') return sendJson(200, { logins: allLogins().map((l) => ({ id: l.id, label: l.label })) });
  if (url.pathname === '/api/ops') return sendJson(200, await (await fresh('ops.js')).opsState(url.searchParams.get('login')));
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
    if (!/(bridge|broker)\.js$/.test(process.argv[1] ?? '')) out.bridge = await fetch(`http://127.0.0.1:${loginOf(url.searchParams.get('login') ?? FIRST).ports.api}/api/diag`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json()).catch(() => null);
    return sendJson(200, out);
  }
  if (url.pathname === '/api/ops/hold' && req.method === 'POST') {
    const { login = null } = await readBody(req); // one login alone, or every one
    (await nowMod()).hold(login);
    (await queueMod()).wake(login);
    if (login) return sendJson(200, { ok: true, note: `${login} is paused: its work stops at the next safe step` });
    return sendJson(200, { ok: true, note: 'holding: running work stops at its next safe step; Do now still runs' });
  }
  if (url.pathname === '/api/ops/resume' && req.method === 'POST') {
    const { login = null } = await readBody(req);
    const left = (await nowMod()).resume(login);
    (await queueMod()).wake(login);
    if (login) return sendJson(200, { ok: true, note: left ? `${login} resumed, but everything is still on hold` : `${login} carries on` });
    return sendJson(200, { ok: true, note: left ? `resumed; still paused from before: ${(left.kinds ?? []).join(', ')}` : 'resumed' });
  }
  // one login's card: pause · resume · retry (the person did what was asked) · lift (a rest put on it by another login)
  // · confirm / look (its account) · start (an added login, with what its first reads have so far)
  if (url.pathname === '/api/ops/login' && req.method === 'POST') {
    const { login, action } = await readBody(req);
    const state = await fresh('logins/state.js');
    if (!state.row(login)) return sendJson(404, { ok: false, error: 'no such login' });
    const act = { pause: () => state.pause(login), resume: () => state.resume(login), retry: () => state.tryAgain(login), lift: () => state.liftRest(login),
      // an added login: this is the right account; look again after signing in to another; start before every first read is complete
      confirm: () => state.confirmAccount(login), look: () => state.lookAgain(login), start: async () => (await fresh('logins/first-run.js')).clear(login, 'started by you with what was read') }[action];
    if (!act) return sendJson(400, { ok: false, error: 'unknown action' });
    const done = await act();
    if (done?.ok === false) return sendJson(400, done);
    (await queueMod()).wake(login);
    return sendJson(200, { ok: true, login: state.view(login) });
  }
  // Stop: the running item stops at its next safe step (policy check). If it hasn't after 2 minutes (a task
  // without safe steps in a long loop), its browser calls are made to fail until the bridge is idle (last resort).
  if (url.pathname === '/api/ops/stop' && req.method === 'POST') {
    const b = await readBody(req);
    const Q = await queueMod();
    const w = b.id ? Q.get(b.id) : Q.running(b.login ?? null);
    if (w && Q.cancel(w.id)) {
      Q.wake(w.login);
      const id = w.id;
      setTimeout(async () => {
        if (Q.get(id)?.state === 'running') await forceStopRemote(w.login);
      }, 120000);
      return sendJson(202, { ok: true, note: `#${id} ${w.kind}: stops at its next safe step` });
    }
    if (b.force) return sendJson(202, { ok: true, note: await forceStopRemote(b.login ?? FIRST) });
    return sendJson(404, { ok: false, error: 'nothing running from the queue' });
  }
  if (url.pathname === '/api/queue/add' && req.method === 'POST') {
    const b = await readBody(req);
    if (!/^src\/tasks\/[\w-]+\.js$/.test(b.task ?? '')) return sendJson(400, { ok: false, error: 'unknown task' });
    const kind = /run-searches/.test(b.task) ? 'jobs' : 'adhoc';
    const Q = await queueMod();
    const login = (await fresh('logins/state.js')).acting(b.login);
    if (!login) return sendJson(400, { ok: false, error: 'choose a login first' });
    const r = Q.enqueue({ login, kind, task: b.task, args: { ignoreQuiet: true, ...(b.args ?? {}) }, priority: kind === 'jobs' ? Q.PRIORITY.jobs : Q.PRIORITY.schedule, source: 'dashboard' });
    Q.wake(login);
    return sendJson(202, { ok: true, id: r.id });
  }
  if (url.pathname === '/api/queue') {
    const Q = await queueMod();
    return sendJson(200, { running: Q.running(url.searchParams.get('login')), queued: Q.queued(url.searchParams.get('login')), recent: Q.recent(15, url.searchParams.get('login')) });
  }
  if (url.pathname === '/api/plan/toggle' && req.method === 'POST') {
    const { name } = await readBody(req);
    const t = (await fresh('scheduler.js')).plan(FIRST); // the entries are the same for every login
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
    const login = (await fresh('logins/state.js')).acting(b.login);
    if (!login) return sendJson(400, { ok: false, error: 'choose a login first' });
    const r = (await nowMod()).runNow(t[0], t[1], { keepHold: !!b.keepHold, login });
    return sendJson(202, { ok: true, id: r.id, note: `${b.task}: #${r.id} queued at the top; the running work stops at its next safe step` });
  }
  return false;
}
