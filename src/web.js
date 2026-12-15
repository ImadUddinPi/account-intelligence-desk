// Web routes that do not need the browser connection. The bridge re-imports this file whenever it changes,
// so pages and data routes can be edited without restarting the bridge (and without a new Edge "Allow").
//   GET /jobs             -> the jobs viewer page
//   GET /api/jobs         -> all stored jobs (JSON)
//   GET /jobs.json        -> the complete JSON mirror, generated live from the store
//   GET /api/export.csv   -> writes data/jobs.csv and returns it as a download
//   POST /api/posts/save  -> stores a post sent by the Tampermonkey userscript (data/posts.db + data/saved-posts/*.md)
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from './settings.js';
import { codeStamp } from './stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);

// "Do now" tasks the Operations page may start (scripts/now.js interrupts the background work, runs it, resumes)
const NOW_TASKS = {
  'send-invite': ['src/tasks/connect-people.js', { max: 1 }],
  'invite-tracker': ['src/tasks/invite-tracker.js', {}],
  'network-inventory': ['src/tasks/network-inventory.js', {}],
  'accept-check': ['src/tasks/accept-check.js', {}],
  'people-one': ['src/tasks/search-people.js', { pending: true, max: 1 }],
};
const readBody = (req) =>
  new Promise((ok) => {
    let d = '';
    req.on('data', (c) => (d += c));
    req.on('end', () => {
      try {
        ok(d ? JSON.parse(d) : {});
      } catch {
        ok({});
      }
    });
  });
// the control plane's queue and the now/hold/resume helpers (one queue connection per bridge process)
const queueMod = () => import(pathToFileURL(path.join(root, 'src', 'control', 'queue.js')).href);
const nowMod = () => import(pathToFileURL(path.join(root, 'scripts', 'now.js')).href + `?t=${codeStamp()}`);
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
    const st = await fetch('http://127.0.0.1:9341/status').then((r) => r.json()).catch(() => null);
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

export async function handle(req, res, url) {
  const sendJson = (code, obj) => {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(obj));
    return true;
  };
  if (url.pathname === '/nav.js') {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'src', 'nav.js')));
    return true;
  }
  // ---------------------------------------------------------------- control plane (docs/design/control-plane.md)
  // Hold / Resume / Do now / Stop all act on the work queue; only scripts/conductor.js starts browser work.
  if (url.pathname === '/api/ops/hold-state') {
    const p = (await fresh('pacing.js')).paused('all');
    return sendJson(200, { held: !!p, reason: p?.reason ?? null });
  }
  if (url.pathname === '/api/ops') return sendJson(200, await (await fresh('ops.js')).opsState());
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
      const id = w.id;
      setTimeout(async () => {
        if (Q.get(id)?.state === 'running') await forceStop();
      }, 120000);
      return sendJson(202, { ok: true, note: `#${id} ${w.kind}: stops at its next safe step` });
    }
    if (b.force) return sendJson(202, { ok: true, note: await forceStop() });
    return sendJson(404, { ok: false, error: 'nothing running from the queue' });
  }
  if (url.pathname === '/api/queue/add' && req.method === 'POST') {
    const b = await readBody(req);
    if (!/^src\/tasks\/[\w-]+\.js$/.test(b.task ?? '')) return sendJson(400, { ok: false, error: 'unknown task' });
    const kind = /run-searches/.test(b.task) ? 'jobs' : 'adhoc';
    const Q = await queueMod();
    const r = Q.enqueue({ kind, task: b.task, args: { ignoreQuiet: true, ...(b.args ?? {}) }, priority: kind === 'jobs' ? Q.PRIORITY.jobs : Q.PRIORITY.schedule, source: 'dashboard' });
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
  // accounts: coverage ladder per events company (docs/design/account-coverage.md), computed on read
  if (url.pathname === '/accounts') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'src', 'accounts.html')));
    return true;
  }
  // Focus 50 (Phase C): the approval queue, team actions (approve, reject, owner, pause, …) and a re-rank
  if (url.pathname === '/api/accounts' && url.searchParams.get('include') === 'queue') return sendJson(200, await (await fresh('accounts/focus.js')).queue());
  if (url.pathname === '/api/accounts/act' && req.method === 'POST') {
    const b = await readBody(req);
    const r = await (await fresh('accounts/focus.js')).act(String(b.key ?? ''), String(b.action ?? ''), { by: b.by ? String(b.by).slice(0, 40) : null, reason: b.reason ?? null, owner: b.owner ?? null, note: b.note != null ? String(b.note).slice(0, 2000) : null });
    return sendJson(r.ok ? 200 : 400, r);
  }
  // the weekly review: acceptance by role, tier, wave and experiment arm (src/accounts/review.js)
  if (url.pathname === '/accounts/review') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(await (await fresh('accounts/review.js')).html());
    return true;
  }
  // the morning digest, live (src/accounts/digest.js; the conductor also writes data/digests/<day>.md each morning)
  if (url.pathname === '/accounts/digest') {
    const { text } = await (await fresh('accounts/digest.js')).markdown();
    const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    const body = esc(text).split('\n').map((l) => l.startsWith('# ') ? `<h1>${l.slice(2)}</h1>` : l.startsWith('## ') ? `<h2>${l.slice(3)}</h2>` : l.startsWith('  - ') ? `<li class="sub">${l.slice(4)}</li>` : l.startsWith('- ') ? `<li>${l.slice(2)}</li>` : l ? `<p>${l}</p>` : '').join('\n').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Morning digest</title><style>
:root { --bg:#f4f5f7; --card:#fff; --ink:#18202c; --mute:#5d6878; --line:#e1e5eb; --accent:#0a66c2; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg:#0f1217; --card:#181d25; --ink:#e7eaf0; --mute:#9aa5b5; --line:#29303b; --accent:#62acff; } }
:root[data-theme="dark"] { --bg:#0f1217; --card:#181d25; --ink:#e7eaf0; --mute:#9aa5b5; --line:#29303b; --accent:#62acff; }
body { margin:0; background:var(--bg); color:var(--ink); font:15px/1.6 "Segoe UI", system-ui, sans-serif; } main { max-width:820px; margin:0 auto; padding:20px 16px 60px; }
h1 { font-size:22px; } h2 { font-size:12px; text-transform:uppercase; letter-spacing:.06em; color:var(--mute); margin:22px 0 6px; } li { margin:3px 0; } li.sub { margin-left:22px; color:var(--mute); font-size:13px; } a { color:var(--accent); } p { color:var(--mute); font-size:13px; }
</style></head><body><main><a href="/accounts">← Accounts</a>${body}</main><script src="/nav.js" defer></script></body></html>`);
    return true;
  }
  // the market view: selling windows and shared buyers (src/accounts/market.js)
  if (url.pathname === '/accounts/market') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(await (await fresh('accounts/market.js')).html());
    return true;
  }
  // the account brief: one printable page per account (src/accounts/brief.js)
  if (url.pathname === '/accounts/brief') {
    const page = await (await fresh('accounts/brief.js')).html(url.searchParams.get('key') ?? '');
    res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(page ?? 'unknown account');
    return true;
  }
  if (url.pathname === '/api/accounts/refresh' && req.method === 'POST') return sendJson(200, await (await fresh('accounts/focus.js')).refresh());
  if (url.pathname === '/api/accounts') {
    const r = await (await fresh('accounts/ladder.js')).compute({ include: url.searchParams.get('include') ?? 'touched' });
    if (!url.searchParams.get('people')) for (const a of r.accounts) a.people = a.people.filter((p) => p.state !== 'known').slice(0, 6);
    return sendJson(200, r);
  }
  if (url.pathname === '/api/accounts/one') {
    const key = url.searchParams.get('key');
    const r = await (await fresh('accounts/ladder.js')).compute({ include: 'all' });
    const a = r.accounts.find((x) => x.company_key === key);
    if (!a) return sendJson(404, { error: 'unknown account' });
    const as = await fresh('accounts/store.js');
    // timeline: invitations sent / accepted, outreach messages, account events
    const tl = [];
    for (const p of a.people) {
      if (p.invited_at) tl.push({ at: p.invited_at, kind: 'invited', text: `Invited ${p.name} (${p.slot})${p.source ? ` · ${p.source}` : ''}` });
      if (p.accepted_at) tl.push({ at: p.accepted_at, kind: 'accepted', text: `${p.name} accepted` });
    }
    try {
      const pst = await fresh('people-store.js');
      const keys = a.people.map((p) => p.person_key);
      if (keys.length) for (const e of pst.db.prepare(`SELECT e.*, p.name FROM outreach_events e LEFT JOIN people p USING (person_key) WHERE e.person_key IN (${keys.map(() => '?').join(',')}) AND e.kind IN ('sent','replied','meeting','client','closed')`).all(...keys))
        tl.push({ at: e.at, kind: `message-${e.kind}`, text: `${e.kind === 'sent' ? 'Message sent to' : e.kind === 'closed' ? 'Closed:' : e.kind[0].toUpperCase() + e.kind.slice(1) + ':'} ${e.name ?? e.person_key}` });
    } catch {}
    for (const e of as.events(key)) tl.push({ at: e.at, kind: `account-${e.kind}`, text: `${e.kind}: ${e.detail ?? ''}` });
    // research findings (Phase B): signals, events, organisations, jobs, facts
    const research = (await fresh('accounts/research.js')).dossier(key);
    for (const s of research.signals) tl.push({ at: s.at, kind: 'signal', text: `Signal ${s.type}: “${s.evidence.slice(0, 140)}”` });
    tl.sort((x, y) => String(y.at).localeCompare(String(x.at)));
    const F = (await fresh('accounts/pool.js')).config().focus ?? {};
    return sendJson(200, { ...a, research, timeline: tl.slice(0, 80), stages: r.stages, team: { owners: F.owners ?? [], rejectReasons: Object.keys(F.rejectReasons ?? {}), cap: F.cap } });
  }
  // the Focus 50 campaign: list, research hook and written copy per account (src/outreach/campaign.js)
  if (url.pathname === '/campaign') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(await (await fresh('outreach/campaign.js')).html());
    return true;
  }
  if (url.pathname === '/campaign.csv') {
    res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="focus-50-copy-${new Date().toLocaleDateString('sv-SE')}.csv"`, 'cache-control': 'no-store' });
    res.end(await (await fresh('outreach/campaign.js')).csv());
    return true;
  }
  // outreach desk (docs/design/outreach-desk.md): drafts and tracking only, you send every message yourself
  if (url.pathname === '/outreach') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'src', 'outreach.html')));
    return true;
  }
  if (url.pathname === '/api/outreach/count') {
    const o = await fresh('outreach/store.js');
    o.sync();
    return sendJson(200, { toMessage: o.stats().toMessage });
  }
  if (url.pathname === '/api/outreach') return sendJson(200, await (await fresh('outreach/store.js')).list());
  if (url.pathname === '/api/outreach/act' && req.method === 'POST') {
    const b = await readBody(req);
    const r = await (await fresh('outreach/store.js')).act(String(b.key ?? ''), String(b.action ?? ''), b);
    return sendJson(r.ok ? 200 : 400, r);
  }
  if (url.pathname === '/jobs') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'src', 'jobs.html')));
    return true;
  }
  if (url.pathname === '/api/jobs') {
    const { allJobs } = await fresh('export.js');
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ at: new Date().toISOString(), jobs: allJobs() }));
    return true;
  }
  if (url.pathname === '/jobs.json') {
    const { snapshot } = await fresh('export.js');
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(snapshot(), null, 2));
    return true;
  }
  if (url.pathname === '/posts') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'src', 'posts.html')));
    return true;
  }
  if (url.pathname === '/api/posts') {
    // every stored post + the query plan with progress, for the posts explorer
    const ps = await fresh('post-store.js');
    const cfg = JSON.parse(readFileSync(path.join(root, 'config', 'post-searches.json'), 'utf8'));
    const runs = new Map();
    for (const r of ps.db.prepare('SELECT query, max(at) AS at, sum(error IS NULL) AS ok, max(read) AS read FROM post_queries GROUP BY query').all()) runs.set(r.query, r);
    const queries = cfg.queries.map((q) => {
      const r = runs.get(q.name);
      return { name: q.name, cv_area: q.cv_area ?? q.category ?? '', q: q.q, done: !!r?.ok, last_run: r?.at ?? null, read: r?.read ?? 0 };
    });
    const posts = ps.allPosts().map(({ metrics, ...p }) => ({ ...p, metrics }));
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ at: new Date().toISOString(), posts, queries }));
    return true;
  }
  if (url.pathname === '/companies') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'src', 'companies.html')));
    return true;
  }
  if (url.pathname === '/api/companies') {
    // every stored company (classified) + the generated search plan with per-search results
    const cs = await fresh('company-store.js');
    const cp = await fresh('company-plan.js');
    const cfg = cp.loadConfig();
    const queries = cp.plan(cs.queryStats(), cfg);
    const companies = await cs.allCompanies({ minScore: cfg.campaign?.minScore });
    // rough finish estimate: a company batch (searches + About pages + rest + its share of long breaks) takes
    // about an hour, only outside the quiet windows; measured from finished batches once there are some
    const d = cfg.defaults ?? {};
    const pendingQ = queries.filter((q) => q.status === 'pending').length;
    const pendingAbout = (await cs.toEnrich(d.enrichMinScore ?? 30, 100000)).length;
    const batches = Math.max(Math.ceil(pendingQ / (d.queriesPerBatch ?? 6)), Math.ceil(pendingAbout / (d.enrichPerBatch ?? 14)));
    const pc = await fresh('pacing.js');
    const quietH = (pc.loadPacing().quietWindows ?? []).reduce((n, w) => {
      const m = (s) => Number(s.split(':')[0]) * 60 + Number(s.split(':')[1]);
      return n + (((m(w.to) - m(w.from)) + 1440) % 1440) / 60;
    }, 0);
    const perDay = Math.max(1, Math.floor((24 - quietH) / 1.1));
    const cd = pc.cooldown();
    const quiet = pc.quietNow();
    const estimate = { pendingQueries: pendingQ, pendingAbout, batches, batchesPerDay: perDay, days: +(batches / perDay).toFixed(1), cooldown: cd, quiet: quiet ? { label: quiet.label, until: quiet.until } : null };
    // people at each company (compact), for the hover card and the detail panel
    const people = {};
    try {
      const pst = await fresh('people-store.js');
      const all = await pst.allPeople(new Map(companies.map((c) => [c.company_key, c])));
      for (const p of all) {
        if (!p.company_key) continue;
        (people[p.company_key] ??= []).push({ key: p.person_key, name: p.name, title: p.title || p.headline, headline: p.headline, fit: p.fit, standing: p.standing, seniority: p.seniority_label, fn: p.function_label, angle: p.angle, score: p.score, rank: p.rank_in_company, url: p.profile_url, degree: p.degree, status: p.status, note: p.note, source: p.source, msg: p.message_url, direct: !!p.member_id });
      }
      for (const list of Object.values(people)) list.sort((a, b) => a.rank - b.rank);
      const runs = pst.runs();
      for (const c of companies) {
        const r = runs.get(c.company_key);
        c.people_read = r ? (r.error ? `failed: ${r.error}` : r.at) : null;
        c.people_hidden = r?.hidden ?? null;
      }
    } catch {}
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ at: new Date().toISOString(), campaign: cfg.campaign, viewsToday: cs.viewsToday(), budget: d.dailyPageBudget ?? null, estimate, companies, queries, people }));
    return true;
  }
  if (url.pathname === '/people') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'src', 'people.html')));
    return true;
  }
  if (url.pathname === '/api/people') {
    const cs = await fresh('company-store.js');
    const pst = await fresh('people-store.js');
    const companies = await cs.allCompanies();
    const people = await pst.allPeople(new Map(companies.map((c) => [c.company_key, c])));
    const pcfg = JSON.parse(readFileSync(path.join(root, 'config', 'people-searches.json'), 'utf8'));
    const left = (await pst.toVisit(pcfg, 100000)).length;
    const pc = await fresh('pacing.js');
    const pause = pc.paused('people');
    const q = pc.quietNow();
    const qt = await fresh('quota.js');
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({
      at: new Date().toISOString(),
      people,
      statuses: pst.STATUSES,
      progress: { ...pst.progress(), quota: qt.summary(), companiesLeft: left, viewsToday: cs.viewsToday(), budget: pcfg.dailyPageBudget, paused: !!pause, limit: pc.peopleLimit(), cooldown: pc.cooldown(), quiet: q ? { label: q.label, until: q.until } : null },
    }));
    return true;
  }
  if (url.pathname === '/api/people/status' && req.method === 'POST') {
    let raw = '';
    for await (const c of req) raw += c;
    const b = JSON.parse(raw || '{}');
    const pst = await fresh('people-store.js');
    const row = pst.setStatus(b.key, b.status ?? null, b.note ?? null);
    res.writeHead(row ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: !!row, ...row }));
    return true;
  }
  if (url.pathname === '/api/people/connect' && req.method === 'POST') {
    // Connect button: queue the person, then send now if the browser is free; otherwise a running people batch
    // sends it between companies (tasks/connect-people.js)
    let raw = '';
    for await (const c of req) raw += c;
    const b = JSON.parse(raw || '{}');
    const pst = await fresh('people-store.js');
    const pc = await fresh('pacing.js');
    const cp = await fresh('tasks/connect-people.js');
    const reply = (code, o) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(o));
    };
    if (b.cancel) {
      pst.db.prepare(`DELETE FROM connect_queue WHERE person_key = ? AND state IN ${pst.inv.sql(pst.inv.CANCELABLE)}`).run(b.key);
      return reply(200, { ok: true, state: null }), true;
    }
    const q = pst.queueConnect(b.key);
    if (!q.ok) return reply(400, q), true;
    if (q.state !== 'queued') return reply(200, { ...q, note: `already ${q.state}` }), true;
    // your click goes to the top of the work queue; the conductor sends it as soon as the running work reaches a
    // safe step (no separate path: same rules, same log)
    const blocked = cp.connectBlocked(pst, pc);
    let note = blocked ? `queued — ${blocked}` : 'queued';
    if (!blocked) {
      const Q = await queueMod();
      const r = Q.enqueue({ kind: 'invite', task: 'src/tasks/connect-people.js', args: { max: 8, source: 'button', ignoreQuiet: true }, priority: Q.PRIORITY.button, source: 'button', dedupe: 'invite-button' });
      note = Q.running() ? 'queued — goes out when the running work reaches a safe step' : `sending shortly (#${r.id})`;
    }
    return reply(200, { ...q, note }), true;
  }
  if (url.pathname === '/api/people/connect-state') {
    const pst = await fresh('people-store.js');
    const pc = await fresh('pacing.js');
    const cp = await fresh('tasks/connect-people.js');
    const states = Object.fromEntries([...pst.connectStates()].map(([k, v]) => [k, { state: v.state, at: v.done_at ?? v.requested_at, error: v.error }]));
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ states, counts: pst.connectCounts(), blocked: cp.connectBlocked(pst, pc) }));
    return true;
  }
  // ---------------------------------------------------------------- connect strategy (Network view)
  if (url.pathname.startsWith('/api/network/')) {
    const reply = (code, o) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(o));
      return true;
    };
    const readBody = async () => {
      let raw = '';
      for await (const c of req) raw += c;
      return JSON.parse(raw || '{}');
    };
    const ns = await fresh('network-score.js');
    const pst = await fresh('people-store.js');
    const qt = await fresh('quota.js');
    const sub = url.pathname.slice('/api/network/'.length);
    if (sub === 'candidates') return reply(200, await ns.candidates({ limit: Number(url.searchParams.get('limit') ?? 60) }));
    if (sub === 'kpis') return reply(200, await ns.kpis());
    if (sub === 'quota') return reply(200, qt.summary());
    if (sub === 'plan') {
      const cp = await fresh('tasks/connect-people.js');
      const pc = await fresh('pacing.js');
      const t = await cp.todayTarget();
      return reply(200, { target: t.target, guard: t.guard, sentToday: { ...pst.sentToday(), companies: undefined }, counts: pst.connectCounts(), blocked: cp.connectBlocked(pst, pc), networkBlocked: await cp.networkBlocked(pst, null, true), quota: qt.summary() });
    }
    if (sub === 'approve' && req.method === 'POST') {
      const b = await readBody();
      const cands = new Map((await ns.candidates({ limit: 100000 })).list.map((c) => [c.person_key, c]));
      const out = [];
      for (const key of b.keys ?? []) {
        const c = cands.get(key);
        if (!c) {
          out.push({ key, ok: false, error: 'not a current candidate' });
          continue;
        }
        // people seen only on a card (not among the 5 saved per company) get a people row first
        if (!pst.db.prepare('SELECT 1 FROM people WHERE person_key = ?').get(key)) {
          pst.upsertBare(key, c.name, c.headline);
          pst.db.prepare('UPDATE people SET location = coalesce(location, ?), degree = coalesce(degree, ?) WHERE person_key = ?').run(c.location ?? null, c.degree ?? null, key);
          if (c.company) pst.db.prepare(`INSERT OR IGNORE INTO people_links (person_key, company_key, source, seen_at) VALUES (?,?, 'network', ?)`).run(key, c.company, new Date().toISOString());
        }
        const cohort = ((qt.loadVisibility().experiment?.cohort) ?? []).includes(c.company) ? 1 : 0;
        const q = pst.queueConnect(key, { source: 'network', archetype: c.archetype, score: c.score, reason: c.reason, company_key: c.company, cohort });
        out.push({ key, ok: q.ok, state: q.state, error: q.error });
      }
      return reply(200, { ok: true, results: out });
    }
    if (sub === 'unapprove' && req.method === 'POST') {
      const b = await readBody();
      pst.db.prepare(`DELETE FROM connect_queue WHERE person_key = ? AND state = 'queued' AND source = 'network'`).run(b.key);
      return reply(200, { ok: true });
    }
    if (sub === 'skip' && req.method === 'POST') {
      const b = await readBody();
      pst.upsertBare(b.key, b.name ?? null, b.headline ?? null);
      return reply(200, { ok: true, ...pst.setStatus(b.key, 'skip') });
    }
    if (sub === 'cohort') {
      const v = qt.loadVisibility();
      return reply(200, { experiment: v.experiment, preview: v.experiment?.cohort?.length ? null : await ns.pickCohort() });
    }
    if (sub === 'cohort/freeze' && req.method === 'POST') {
      const file = path.join(root, 'config', 'visibility.json');
      const v = JSON.parse(readFileSync(file, 'utf8'));
      if (v.experiment?.cohort?.length) return reply(409, { ok: false, error: 'cohort already fixed' });
      const { picked } = await ns.pickCohort();
      v.experiment = { ...(v.experiment ?? {}), cohort: picked.map((p) => p.key), startedAt: new Date().toISOString() };
      const { writeFileSync } = await import('node:fs');
      writeFileSync(file, JSON.stringify(v, null, 2) + '\n');
      return reply(200, { ok: true, cohort: picked });
    }
    if (sub === 'groups-joined' && req.method === 'POST') {
      const file = path.join(root, 'config', 'visibility.json');
      const v = JSON.parse(readFileSync(file, 'utf8'));
      v.experiment.groupsTest = { ...(v.experiment.groupsTest ?? {}), joinedAt: new Date().toISOString() };
      const { writeFileSync } = await import('node:fs');
      writeFileSync(file, JSON.stringify(v, null, 2) + '\n');
      return reply(200, { ok: true });
    }
    return reply(404, { ok: false, error: 'unknown' });
  }
  if (url.pathname === '/linkedin-save-post.user.js') {
    // opening this URL with Tampermonkey installed offers to install/update the userscript
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'tools', 'linkedin-save-post.user.js')));
    return true;
  }
  if (url.pathname === '/api/posts/save' && req.method === 'POST') {
    // from the Tampermonkey userscript (tools/linkedin-save-post.user.js)
    let raw = '';
    for await (const c of req) raw += c;
    const p = JSON.parse(raw || '{}');
    if (!p.text) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'no post text' }));
      return true;
    }
    const ps = await fresh('post-store.js');
    const st = ps.saveManual(p);
    ps.exportPosts();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, key: st.key, isNew: st.isNew, file: st.file, numbers: st.metrics.length }));
    return true;
  }
  if (url.pathname === '/api/export.csv') {
    const { writeCsv } = await fresh('export.js');
    const { csv, count, file } = writeCsv();
    res.writeHead(200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="jobs-${new Date().toLocaleDateString('sv-SE')}.csv"`,
      'x-job-count': String(count),
      'x-saved-to': encodeURIComponent(file),
      'cache-control': 'no-store',
    });
    res.end(csv);
    return true;
  }
  return false;
}
