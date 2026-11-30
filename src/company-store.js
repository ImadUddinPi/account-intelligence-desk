// SQLite store for events-industry companies found by src/tasks/search-companies.js (data/companies.db).
// One row per LinkedIn company page (keyed by its /company/<slug> id), however many searches find it;
// company_hits keeps every query/page/rank that surfaced it. Classification is computed on read
// (src/company-classify.js), so rule changes apply to everything already stored.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync, renameSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from './settings.js';
import { codeStamp } from './stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);

mkdirSync(path.join(root, 'data'), { recursive: true });
export const db = new DatabaseSync(path.join(root, 'data', 'companies.db'));
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS companies (
  company_key TEXT PRIMARY KEY,
  name TEXT, linkedin_url TEXT, website TEXT,
  tagline TEXT, industry TEXT, location TEXT, followers INTEGER,
  description TEXT, specialties TEXT, size TEXT, employees_on_linkedin INTEGER, hq TEXT, founded TEXT, company_type TEXT,
  first_query TEXT, first_seen TEXT, last_seen TEXT, times_seen INTEGER DEFAULT 1,
  enriched_at TEXT, enrich_error TEXT, alias TEXT, note TEXT
);
CREATE TABLE IF NOT EXISTS company_hits (company_key TEXT, query TEXT, run_id TEXT, page INTEGER, rank INTEGER, seen_at TEXT, PRIMARY KEY (company_key, query, run_id));
CREATE TABLE IF NOT EXISTS company_queries (query TEXT, run_id TEXT, at TEXT, pages INTEGER, seen INTEGER, fresh INTEGER, relevant INTEGER, total_results INTEGER, filter_note TEXT, error TEXT, PRIMARY KEY (query, run_id));
CREATE TABLE IF NOT EXISTS page_views (day TEXT PRIMARY KEY, n INTEGER);
`);

/** canonical key + URL from any linkedin company href */
export function canon(href) {
  const m = String(href ?? '').match(/linkedin\.com\/(company|school|showcase)\/([^/?#]+)/i);
  if (!m) return null;
  const id = decodeURIComponent(m[2]).toLowerCase();
  return { key: `${m[1].toLowerCase()}/${id}`, url: `https://www.linkedin.com/${m[1].toLowerCase()}/${m[2]}/` };
}

export function countView(n = 1) {
  const day = new Date().toLocaleDateString('sv-SE');
  db.prepare('INSERT INTO page_views (day, n) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET n = n + ?').run(day, n, n);
}
export const viewsToday = () => db.prepare('SELECT n FROM page_views WHERE day = ?').get(new Date().toLocaleDateString('sv-SE'))?.n ?? 0;

/** from a search result card; returns { key, isNew } */
export function saveHit(c, query, runId, page, rank) {
  const k = canon(c.url);
  if (!k) return null;
  const now = new Date().toISOString();
  const old = db.prepare('SELECT company_key FROM companies WHERE company_key = ? OR alias = ?').get(k.key, k.key);
  const key = old?.company_key ?? k.key;
  if (!old) {
    db.prepare(`INSERT INTO companies (company_key, name, linkedin_url, tagline, industry, location, followers, first_query, first_seen, last_seen)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(key, c.name ?? null, k.url, c.tagline ?? null, c.industry ?? null, c.location ?? null, c.followers ?? null, query, now, now);
  } else {
    db.prepare(`UPDATE companies SET last_seen = ?, times_seen = times_seen + 1, name = coalesce(name, ?), tagline = coalesce(tagline, ?),
      industry = coalesce(industry, ?), location = coalesce(location, ?), followers = coalesce(?, followers) WHERE company_key = ?`).run(
      now, c.name ?? null, c.tagline ?? null, c.industry ?? null, c.location ?? null, c.followers ?? null, key);
  }
  db.prepare('INSERT OR IGNORE INTO company_hits (company_key, query, run_id, page, rank, seen_at) VALUES (?,?,?,?,?,?)').run(key, query, runId, page, rank, now);
  return { key, isNew: !old };
}

/** from the company's About page */
export function saveAbout(key, a) {
  const alias = a.url ? canon(a.url)?.key : null;
  db.prepare(`UPDATE companies SET enriched_at = ?, enrich_error = NULL,
      name = coalesce(?, name), website = coalesce(?, website), description = coalesce(?, description), specialties = coalesce(?, specialties),
      industry = coalesce(?, industry), size = coalesce(?, size), employees_on_linkedin = coalesce(?, employees_on_linkedin), hq = coalesce(?, hq),
      founded = coalesce(?, founded), company_type = coalesce(?, company_type), tagline = coalesce(?, tagline), followers = coalesce(?, followers),
      alias = CASE WHEN ? IS NOT NULL AND ? != company_key THEN ? ELSE alias END
    WHERE company_key = ?`).run(
    new Date().toISOString(), a.name ?? null, a.website ?? null, a.description ?? null, a.specialties ?? null,
    a.industry ?? null, a.size ?? null, a.employees_on_linkedin ?? null, a.hq ?? null, a.founded ?? null, a.company_type ?? null, a.tagline ?? null, a.followers ?? null,
    alias, alias, alias, key);
}
export function enrichFailed(key, error) {
  db.prepare('UPDATE companies SET enrich_error = ?, enriched_at = ? WHERE company_key = ?').run(String(error).slice(0, 200), new Date().toISOString(), key);
}

export function logQuery(r, runId) {
  db.prepare(`INSERT OR REPLACE INTO company_queries (query, run_id, at, pages, seen, fresh, relevant, total_results, filter_note, error) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    r.name, runId, new Date().toISOString(), r.pages ?? 0, r.seen ?? 0, r.fresh ?? 0, r.relevant ?? 0, r.total ?? null, r.filterNote ?? null, r.error ?? null);
}

/** Map name -> { done, seen, fresh, relevant } (sums over successful runs) */
export function queryStats() {
  const m = new Map();
  for (const r of db.prepare('SELECT query, count(*) AS runs, sum(seen) AS seen, sum(fresh) AS fresh, sum(relevant) AS relevant, max(total_results) AS total, max(at) AS at, max(pages) AS pages, max(filter_note) AS note FROM company_queries WHERE error IS NULL GROUP BY query').all())
    m.set(r.query, { done: true, ...r });
  for (const r of db.prepare('SELECT query, max(at) AS at, max(error) AS error FROM company_queries WHERE error IS NOT NULL GROUP BY query').all())
    if (!m.has(r.query)) m.set(r.query, { done: false, seen: 0, fresh: 0, relevant: 0, at: r.at, error: r.error });
  return m;
}

/** companies whose About page has not been read yet, best provisional score first */
export async function toEnrich(minScore = 30, limit = 10) {
  const { classify } = await fresh('company-classify.js');
  const { inTargetRegions } = await fresh('regions.js');
  let regions = null;
  try {
    regions = JSON.parse(readFileSync(path.join(root, 'config', 'company-searches.json'), 'utf8')).campaign?.regions ?? null;
  } catch {}
  return db
    .prepare('SELECT * FROM companies WHERE enriched_at IS NULL')
    .all()
    .filter((c) => !regions?.length || inTargetRegions(c, regions))
    .map((c) => ({ c, s: classify(c).score }))
    .filter((x) => x.s >= minScore)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.c);
}

export async function allCompanies(opts = {}) {
  const { classify } = await fresh('company-classify.js');
  const { buildQueries } = await fresh('company-plan.js');
  const meta = new Map(buildQueries().map((q) => [q.name, q]));
  const hits = new Map();
  for (const r of db.prepare('SELECT company_key, query, min(page) AS page, min(rank) AS rank FROM company_hits GROUP BY company_key, query').all()) {
    if (!hits.has(r.company_key)) hits.set(r.company_key, []);
    hits.get(r.company_key).push(r);
  }
  return db
    .prepare('SELECT * FROM companies')
    .all()
    .map((c) => {
      const h = hits.get(c.company_key) ?? [];
      const queries = h.map((x) => x.query);
      const qm = queries.map((n) => meta.get(n)).filter(Boolean);
      const cl = classify(c, opts);
      return {
        ...c,
        ...cl,
        queries,
        matched_terms: [...new Set(qm.map((q) => q.q))],
        categories: [...new Set(qm.map((q) => q.cat_label))],
        search_geos: [...new Set(qm.map((q) => q.geo))],
        best_rank: h.length ? Math.min(...h.map((x) => (x.page - 1) * 10 + x.rank)) : null,
        domain: c.website ? c.website.replace(/^https?:\/\/(www\.)?/i, '').split(/[/?#]/)[0].toLowerCase() : null,
      };
    })
    .sort((a, b) => b.score - a.score || (b.followers ?? 0) - (a.followers ?? 0));
}

const COLS = ['tier', 'score', 'confidence', 'name', 'linkedin_url', 'website', 'domain', 'type_label', 'audience', 'specializations', 'industry', 'hq', 'location', 'size', 'employees_on_linkedin', 'followers', 'founded', 'tagline', 'description', 'specialties', 'evidence', 'matched_terms', 'categories', 'search_geos', 'queries', 'first_seen', 'enriched_at', 'note'];

export function toCsv(list) {
  const cell = (v) => (v == null || v === '' ? '' : `"${String(Array.isArray(v) ? v.join('; ') : v).replace(/"/g, '""')}"`);
  return '﻿' + [COLS.join(','), ...list.map((c) => COLS.map((k) => cell(c[k])).join(','))].join('\r\n') + '\r\n';
}

/** data/companies.json (atomic) + data/companies.csv */
export async function exportCompanies() {
  const { loadConfig } = await fresh('company-plan.js');
  const list = await allCompanies({ minScore: loadConfig().campaign?.minScore });
  const file = path.join(root, 'data', 'companies.json');
  const tiers = Object.fromEntries(['target', 'secondary', 'review', 'excluded'].map((t) => [t, list.filter((c) => c.tier === t).length]));
  writeFileSync(file + '.tmp', JSON.stringify({ generated_at: new Date().toISOString(), count: list.length, tiers, companies: list }, null, 2));
  renameSync(file + '.tmp', file);
  writeFileSync(path.join(root, 'data', 'companies.csv'), toCsv(list));
  return { file, count: list.length, tiers };
}
