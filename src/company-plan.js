// Turns config/company-searches.json into concrete LinkedIn company-search queries (term x geo x filters)
// and decides which are still worth running, using what earlier queries produced:
//   - priority 1 terms run in every campaign geo, priority 2 in the first `pri2Geos`, priority 3 in `pri3Geos`
//   - a term whose finished queries yield mostly irrelevant companies is marked "noisy" and its other geos skipped
//   - a term whose results were almost all already known is marked "redundant" and skipped the same way
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from './settings.js';

export const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function loadConfig() {
  return JSON.parse(readFileSync(path.join(root, 'config', 'company-searches.json'), 'utf8'));
}

export function buildQueries(cfg = loadConfig()) {
  const d = cfg.defaults ?? {};
  const c = cfg.campaign ?? {};
  const geos = (c.geos ?? ['Worldwide']).filter((g) => g in (cfg.geos ?? {}) || g === 'Worldwide');
  const geoCount = { 1: geos.length, 2: c.pri2Geos ?? geos.length, 3: c.pri3Geos ?? 1 };
  const sizes = (c.companySize ?? []).map((s) => cfg.companySizes?.[s] ?? s);
  const out = [];
  for (const t of cfg.terms ?? []) {
    if ((t.pri ?? 1) > (c.maxPriority ?? 2)) continue;
    if (c.categories && !c.categories.includes(t.cat)) continue;
    if (t.adjacent && c.includeAdjacent === false) continue;
    if (c.audience && c.audience !== 'both' && t.audience && t.audience !== c.audience) continue;
    const industryId = t.industry ? cfg.industries?.[t.industry] ?? null : null;
    const term = `${t.cat}-${slug(t.q)}${industryId ? (industryId === '110' ? '-ind' : `-ind${industryId}`) : ''}`;
    for (const [gi, g] of geos.slice(0, geoCount[t.pri ?? 1] ?? 1).entries()) {
      out.push({
        name: `${term}@${slug(g)}`,
        term,
        q: t.q,
        cat: t.cat,
        cat_label: cfg.categories?.[t.cat] ?? t.cat,
        pri: t.pri ?? 1,
        audience: t.audience ?? null,
        adjacent: !!t.adjacent,
        industry: t.industry ?? null,
        industryId,
        geo: g,
        geoId: cfg.geos?.[g] ?? null,
        geoIndex: gi,
        sizes,
        maxPages: t.maxPages ?? (industryId ? d.maxPagesIndustrySweep ?? 5 : d.maxPages ?? 3),
      });
    }
  }
  return out;
}

export function searchUrl(q) {
  const u = new URL('https://www.linkedin.com/search/results/companies/');
  u.searchParams.set('keywords', q.q);
  if (q.geoId) u.searchParams.set('companyHqGeo', JSON.stringify([q.geoId]));
  if (q.industryId) u.searchParams.set('industryCompanyVertical', JSON.stringify([q.industryId]));
  if (q.sizes?.length) u.searchParams.set('companySize', JSON.stringify(q.sizes));
  u.searchParams.set('origin', 'FACETED_SEARCH');
  return u.toString();
}

/**
 * stats: Map query name -> { done, seen, fresh, relevant } from the store.
 * Returns every planned query with a status: done | pending | noisy | redundant, ordered for running.
 */
export function plan(stats, cfg = loadConfig()) {
  const d = cfg.defaults ?? {};
  const qs = buildQueries(cfg);
  const byTerm = new Map();
  for (const q of qs) {
    const s = stats.get(q.name);
    if (!s?.done) continue;
    const t = byTerm.get(q.term) ?? { n: 0, seen: 0, fresh: 0, relevant: 0 };
    t.n++;
    t.seen += s.seen;
    t.fresh += s.fresh;
    t.relevant += s.relevant;
    byTerm.set(q.term, t);
  }
  for (const q of qs) {
    const s = stats.get(q.name);
    const t = byTerm.get(q.term);
    q.stats = s ?? null;
    const ww = stats.get(q.name.replace(/@[^@]+$/, '@worldwide'));
    if (s?.done) q.status = 'done';
    else if (ww?.done && !ww.seen) q.status = 'empty'; // nothing worldwide -> nothing in any one country
    else if (t && t.n >= 2 && !t.seen) q.status = 'empty';
    else if (t && t.n >= (d.noisyAfterQueries ?? 2) && t.seen >= 10 && t.relevant / t.seen < (d.noisyRelevantShare ?? 0.15)) q.status = 'noisy';
    else if (t && t.n >= (d.noisyAfterQueries ?? 2) && t.seen >= 10 && t.fresh / t.seen < 1 - (d.redundantShare ?? 0.9)) q.status = 'redundant';
    else q.status = 'pending';
  }
  // run order: priority, then geo (so every geo gets its best terms early), then a fixed shuffle within
  // (hash of the name, so the order is stable between runs and page refreshes)
  const h = (s) => [...s].reduce((a, c) => (Math.imul(a, 31) + c.charCodeAt(0)) | 0, 7);
  return qs
    .map((q) => ({ q, r: h(q.name) }))
    .sort((a, b) => a.q.pri - b.q.pri || a.q.geoIndex - b.q.geoIndex || a.r - b.r)
    .map((x) => x.q);
}
