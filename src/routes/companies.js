// Routes: companies. Split out of src/web.js; loaded fresh per request by web.js.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import { fresh } from './util.js';
import { unchanged } from './etag.js';

export async function handle({ req, res, url, sendJson }) {
  if (url.pathname === '/companies') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'src', 'companies.html')));
    return true;
  }
  if (url.pathname === '/api/companies') {
    if (await unchanged(req, res, url)) return true;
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
    const st = await fresh('logins/state.js');
    const login = st.acting(url.searchParams.get('login')) ?? st.cleared()[0]; // whose limits the page shows
    const cd = pc.cooldown(login);
    const quiet = pc.quietNow(undefined, null, login);
    const estimate = { pendingQueries: pendingQ, pendingAbout, batches, batchesPerDay: perDay, days: +(batches / perDay).toFixed(1), cooldown: cd, quiet: quiet ? { label: quiet.label, until: quiet.until } : null };
    // people at each company (compact), for the hover card and the detail panel
    const people = {};
    let rows = companies; // allCompanies() is shared: rows are copied before they are changed
    try {
      const pst = await fresh('people-store.js');
      const all = await pst.allPeople(await cs.companiesByKey());
      for (const p of all) {
        if (!p.company_key) continue;
        (people[p.company_key] ??= []).push({ key: p.person_key, name: p.name, title: p.title || p.headline, headline: p.headline, fit: p.fit, standing: p.standing, seniority: p.seniority_label, fn: p.function_label, angle: p.angle, score: p.score, rank: p.rank_in_company, url: p.profile_url, degree: p.degree, status: p.status, note: p.note, source: p.source, msg: p.message_url, direct: !!p.member_id });
      }
      for (const list of Object.values(people)) list.sort((a, b) => a.rank - b.rank);
      const runs = pst.runs();
      rows = companies.map((c) => {
        const r = runs.get(c.company_key);
        return { ...c, people_read: r ? (r.error ? `failed: ${r.error}` : r.at) : null, people_hidden: r?.hidden ?? null };
      });
    } catch {}
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ at: new Date().toISOString(), campaign: cfg.campaign, viewsToday: cs.viewsToday(login), budget: d.dailyPageBudget ?? null, estimate, companies: rows, queries, people }));
    return true;
  }
  return false;
}
