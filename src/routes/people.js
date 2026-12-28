// Routes: people. Split out of src/web.js; loaded fresh per request by web.js.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import { fresh, readBody, queueMod } from './util.js';
import { unchanged } from './etag.js';
import { FIRST, labelOf } from '../logins.js';

/** the login a page acts or looks as: the one it names, else the only one that may act. show: any will do to look at figures */
const loginOf = async (chosen, show = false) => {
  const st = await fresh('logins/state.js');
  return st.acting(chosen) ?? (show ? st.cleared()[0] : null);
};

export async function handle({ req, res, url, sendJson }) {
  if (url.pathname === '/people') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'src', 'people.html')));
    return true;
  }
  if (url.pathname === '/api/people') {
    if (await unchanged(req, res, url)) return true;
    const cs = await fresh('company-store.js');
    const pst = await fresh('people-store.js');
    const companies = await cs.allCompanies();
    let people = await pst.allPeople(await cs.companiesByKey());
    const pcfg = JSON.parse(readFileSync(path.join(root, 'config', 'people-searches.json'), 'utf8'));
    const left = (await pst.toVisit(pcfg, 100000)).length;
    const pc = await fresh('pacing.js');
    const login = await loginOf(url.searchParams.get('login'), true); // whose limits the page shows
    // people another login holds are shown with who holds them and why, and without buttons (src/outreach/gate.js lock)
    const { ids } = await fresh('logins.js');
    const view = await loginOf(url.searchParams.get('login'));
    if (ids().length > 1) {
      const { lock } = await fresh('outreach/gate.js');
      const facts = pst.owner.locker();
      const flags = pst.owner.flagsFor();
      people = people.map((p) => { // copies: the list is shared between requests
        const f = facts(p.person_key, view);
        return { ...p, holder: f.holder && { ...f.holder, contested: !!f.contested }, flags: (flags.get(p.person_key) ?? []).map(pst.owner.flagText), lock: view || f.contested ? lock(f) : null };
      });
    }
    const pause = pc.paused('people');
    const q = pc.quietNow(undefined, null, login);
    const qt = await fresh('quota.js');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      at: new Date().toISOString(),
      people,
      statuses: pst.STATUSES,
      progress: { ...pst.progress(), quota: qt.summary(login), companiesLeft: left, viewsToday: cs.viewsToday(login), budget: pcfg.dailyPageBudget, paused: !!pause, limit: pc.peopleLimit(login), cooldown: pc.cooldown(login), quiet: q ? { label: q.label, until: q.until } : null },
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
      const of = pst.db.prepare('SELECT login FROM connect_queue WHERE person_key = ?').get(b.key)?.login;
      if (b.login && of && of !== b.login) return reply(400, { ok: false, error: `${labelOf(of)} planned this invitation: choose that login to cancel it` }), true;
      if (of) pst.cancelConnect(b.key, of);
      return reply(200, { ok: true, state: null }), true;
    }
    // the login chosen on screen, else the one that holds them, else the one that works their company, else the only one there is
    const at = pst.db.prepare('SELECT company_key FROM people_links WHERE person_key = ? ORDER BY seen_at DESC').all(b.key).map((r) => pst.owner.workingLogin(r.company_key)).find(Boolean);
    const login = await loginOf(b.login ?? pst.owner.ownerOf(b.key)?.login ?? at);
    if (!login) return reply(400, { ok: false, error: 'choose a login first' }), true;
    const q = pst.queueConnect(b.key, { login });
    if (!q.ok) return reply(400, q), true;
    if (q.state !== 'queued') return reply(200, { ...q, note: `already ${q.state}` }), true;
    // your click goes to the top of the work queue; the conductor sends it as soon as the running work reaches a
    // safe step (no separate path: same rules, same log)
    const blocked = cp.connectBlocked(pst, pc, login);
    let note = blocked ? `queued — ${blocked}` : 'queued';
    if (!blocked) {
      const Q = await queueMod();
      const r = Q.enqueue({ login, kind: 'invite', task: 'src/tasks/connect-people.js', args: { max: 8, source: 'button', ignoreQuiet: true }, priority: Q.PRIORITY.button, source: 'button', dedupe: 'invite-button' });
      Q.wake(login);
      note = Q.running(login) ? 'queued — goes out when the running work reaches a safe step' : `sending shortly (#${r.id})`;
    }
    return reply(200, { ...q, note }), true;
  }
  if (url.pathname === '/api/people/connect-state') {
    const pst = await fresh('people-store.js');
    const pc = await fresh('pacing.js');
    const cp = await fresh('tasks/connect-people.js');
    const login = await loginOf(url.searchParams.get('login'), true);
    const states = Object.fromEntries([...pst.connectStates()].map(([k, v]) => [k, { state: v.state, at: v.done_at ?? v.requested_at, error: v.error }]));
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ states, counts: pst.connectCounts(login), blocked: cp.connectBlocked(pst, pc, login) }));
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
    if (sub === 'candidates') return reply(200, await ns.candidates({ limit: Number(url.searchParams.get('limit') ?? 60), login: url.searchParams.get('login') }));
    if (sub === 'kpis') return reply(200, await ns.kpis());
    if (sub === 'quota') return reply(200, qt.summary(await loginOf(url.searchParams.get('login'), true)));
    if (sub === 'plan') {
      const cp = await fresh('tasks/connect-people.js');
      const pc = await fresh('pacing.js');
      const login = await loginOf(url.searchParams.get('login'), true);
      const t = await cp.todayTarget(login);
      return reply(200, { target: t.target, guard: t.guard, sentToday: { ...pst.sentToday(login), companies: undefined }, counts: pst.connectCounts(login), blocked: cp.connectBlocked(pst, pc, login), networkBlocked: await cp.networkBlocked(pst, null, true, login), quota: qt.summary(login) });
    }
    if (sub === 'approve' && req.method === 'POST') {
      const b = await readBody();
      const login = await loginOf(b.login);
      if (!login) return reply(400, { ok: false, error: 'choose a login first' });
      const cands = new Map((await ns.candidates({ limit: 100000, login })).list.map((c) => [c.person_key, c]));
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
          pst.db.prepare('UPDATE people SET location = coalesce(location, ?), degree = coalesce(degree, ?) WHERE person_key = ?').run(c.location ?? null, login === FIRST ? c.degree ?? null : null, key);
          if (c.company) pst.db.prepare(`INSERT OR IGNORE INTO people_links (person_key, company_key, source, seen_at) VALUES (?,?, 'network', ?)`).run(key, c.company, new Date().toISOString());
        }
        const cohort = ((qt.loadVisibility().experiment?.cohort) ?? []).includes(c.company) ? 1 : 0;
        const q = pst.queueConnect(key, { source: 'network', archetype: c.archetype, score: c.score, reason: c.reason, company_key: c.company, cohort, login });
        out.push({ key, ok: q.ok, state: q.state, error: q.error });
      }
      return reply(200, { ok: true, results: out });
    }
    if (sub === 'unapprove' && req.method === 'POST') {
      const b = await readBody();
      const of = pst.db.prepare('SELECT login FROM connect_queue WHERE person_key = ?').get(b.key)?.login;
      if (of) pst.cancelConnect(b.key, of, { states: ['queued'], source: 'network' });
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
  return false;
}
