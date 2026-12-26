// SQLite store for events-industry companies found by src/tasks/search-companies.js (data/companies.db).
// One row per LinkedIn company page (keyed by its /company/<slug> id), however many searches find it;
// company_hits keeps every query/page/rank that surfaced it. Classification is computed on read
// (src/company-classify.js), so rule changes apply to everything already stored.
import { open, version, q, tx } from './db.js';
import { createHash } from 'node:crypto';
import { state } from './state.js';
import { memo, tagOf } from './memo.js';
import { mkdirSync, writeFileSync, renameSync, readFileSync, existsSync, openSync, writeSync, closeSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from './settings.js';
import { codeStamp } from './stamp.js';
import * as logins from './logins.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);

mkdirSync(path.join(root, 'data'), { recursive: true });
export const db = open('companies.db');
db.exec(`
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
CREATE TABLE IF NOT EXISTS page_views (day TEXT PRIMARY KEY, n INTEGER); -- from before the logins: kept, no longer used
CREATE TABLE IF NOT EXISTS login_page_views (login TEXT NOT NULL, day TEXT NOT NULL, n INTEGER, PRIMARY KEY (login, day));
-- the answer to "what kind of company is this", kept once instead of recomputed in every process (docs/design/memory-plan.md, Phase D)
CREATE TABLE IF NOT EXISTS company_class (
  company_key TEXT PRIMARY KEY,
  rules TEXT NOT NULL,          -- which version of the classification code made this row
  type TEXT, type_label TEXT, audience TEXT, score INTEGER, confidence TEXT,
  specializations TEXT, evidence TEXT, negatives TEXT, adjacent TEXT,   -- JSON arrays
  region TEXT,                  -- regions.companyRegion(); NULL means unknown
  vertical TEXT                 -- verticalOf() from accounts/pool.js
);
CREATE INDEX IF NOT EXISTS company_class_score ON company_class (score);
-- a company's row goes whenever one of the inputs of its classification changes, whichever process made the change
CREATE TRIGGER IF NOT EXISTS company_class_stale_u AFTER UPDATE OF name, tagline, industry, description, specialties, enriched_at, location, hq ON companies
WHEN OLD.name IS NOT NEW.name OR OLD.tagline IS NOT NEW.tagline OR OLD.industry IS NOT NEW.industry OR OLD.description IS NOT NEW.description
  OR OLD.specialties IS NOT NEW.specialties OR (OLD.enriched_at IS NULL) IS NOT (NEW.enriched_at IS NULL) OR OLD.location IS NOT NEW.location OR OLD.hq IS NOT NEW.hq
BEGIN DELETE FROM company_class WHERE company_key = OLD.company_key; END;
CREATE TRIGGER IF NOT EXISTS company_class_stale_d AFTER DELETE ON companies
BEGIN DELETE FROM company_class WHERE company_key = OLD.company_key; END;
`);

/** canonical key + URL from any linkedin company href */
export function canon(href) {
  const m = String(href ?? '').match(/linkedin\.com\/(company|school|showcase)\/([^/?#]+)/i);
  if (!m) return null;
  const id = decodeURIComponent(m[2]).toLowerCase();
  return { key: `${m[1].toLowerCase()}/${id}`, url: `https://www.linkedin.com/${m[1].toLowerCase()}/${m[2]}/` };
}

/** LinkedIn pages opened today, per login: each has its own daily page budget */
export function countView(n = 1, login = null) {
  const day = new Date().toLocaleDateString('sv-SE');
  db.prepare('INSERT INTO login_page_views (login, day, n) VALUES (?, ?, ?) ON CONFLICT(login, day) DO UPDATE SET n = n + ?').run(logins.must(login, 'a page view'), day, n, n);
}
export const viewsOn = (day, login = null) => db.prepare('SELECT sum(n) n FROM login_page_views WHERE day = ? AND (? IS NULL OR login = ?)').get(day, login, login).n ?? 0;
/** today's pages of one login (this process's when none is passed); of all logins in a process that has none */
export const viewsToday = (login = logins.current()) => viewsOn(new Date().toLocaleDateString('sv-SE'), login);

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

// ---------------------------------------------------------------- stored classification
// classify() is a pure function of a company's text, so its answer is stored in company_class and recomputed only for
// companies whose inputs changed (triggers delete their row) or when the rules change (rules = hash of the rule files).
function rulesHash() {
  const k = codeStamp();
  if (state.rulesAt !== k) {
    const h = createHash('sha1');
    for (const f of ['company-classify.js', 'regions.js', 'accounts/pool.js']) h.update(readFileSync(path.join(root, 'src', f)));
    state.rules = h.digest('hex').slice(0, 12);
    state.rulesAt = k;
  }
  return state.rules;
}
/** classify every company that has no current row; returns how many. Cheap when nothing changed. */
export async function refreshClasses() {
  const rules = rulesHash();
  const v = version(db);
  if (state.classesAt === `${v}|${rules}`) return 0;
  const todo = q(db, 'SELECT c.* FROM companies c LEFT JOIN company_class k ON k.company_key = c.company_key WHERE k.company_key IS NULL OR k.rules <> ?').all(rules);
  if (todo.length) {
    const [{ classify }, { companyRegion }, { verticalOf }] = await Promise.all([fresh('company-classify.js'), fresh('regions.js'), fresh('accounts/pool.js')]);
    const put = q(db, 'INSERT OR REPLACE INTO company_class (company_key, rules, type, type_label, audience, score, confidence, specializations, evidence, negatives, adjacent, region, vertical) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
    for (let n = 0; n < todo.length; n += 500) {
      tx(db, () => {
        for (const c of todo.slice(n, n + 500)) {
          const cl = classify(c);
          put.run(c.company_key, rules, cl.type ?? null, cl.type_label ?? null, cl.audience ?? null, cl.score, cl.confidence ?? null,
            JSON.stringify(cl.specializations ?? []), JSON.stringify(cl.evidence ?? []), JSON.stringify(cl.negatives ?? []), JSON.stringify(cl.adjacent ?? []),
            companyRegion(c), verticalOf(c));
        }
      });
    }
  }
  state.classesAt = `${version(db)}|${rules}`;
  return todo.length;
}

/** rows in the same shape allCompanies() always returned, for the companies the WHERE clause selects (columns of c = companies, k = company_class) */
export async function companiesWhere(where, params = [], opts = {}) {
  await refreshClasses();
  const { tierOf } = await fresh('company-classify.js');
  const { buildQueries } = await fresh('company-plan.js');
  const meta = new Map(buildQueries().map((x) => [x.name, x]));
  const rows = db.prepare(`SELECT c.*, k.type, k.type_label, k.audience, k.score, k.confidence, k.specializations AS _sp, k.evidence AS _ev, k.negatives AS _ng, k.adjacent AS _ad
    FROM companies c JOIN company_class k ON k.company_key = c.company_key WHERE ${where}`).all(...params);
  const keys = rows.map((r) => r.company_key);
  const hits = new Map();
  const hitSql = 'SELECT company_key, query, min(page) AS page, min(rank) AS rank FROM company_hits';
  const hitRows = keys.length > 1000 || where === '1'
    ? q(db, hitSql + ' GROUP BY company_key, query').all().filter((r) => where === '1' || keys.includes(r.company_key))
    : keys.length ? db.prepare(`${hitSql} WHERE company_key IN (${keys.map(() => '?').join(',')}) GROUP BY company_key, query`).all(...keys) : [];
  for (const r of hitRows) {
    if (!hits.has(r.company_key)) hits.set(r.company_key, []);
    hits.get(r.company_key).push(r);
  }
  return rows.map(({ _sp, _ev, _ng, _ad, ...c }) => {
    const h = hits.get(c.company_key) ?? [];
    const queries = h.map((x) => x.query);
    const qm = queries.map((n) => meta.get(n)).filter(Boolean);
    return {
      ...c,
      specializations: JSON.parse(_sp), tier: tierOf(c.score, opts.minScore), evidence: JSON.parse(_ev), negatives: JSON.parse(_ng), adjacent: JSON.parse(_ad),
      queries,
      matched_terms: [...new Set(qm.map((x) => x.q))],
      categories: [...new Set(qm.map((x) => x.cat_label))],
      search_geos: [...new Set(qm.map((x) => x.geo))],
      best_rank: h.length ? Math.min(...h.map((x) => (x.page - 1) * 10 + x.rank)) : null,
      domain: c.website ? c.website.replace(/^https?:\/\/(www\.)?/i, '').split(/[/?#]/)[0].toLowerCase() : null,
    };
  });
}

/** just these companies, not cached: for processes that need a few (a browser job, a lane child) and must not hold them all */
export async function companiesFor(keys, opts = {}) {
  if (!keys?.length) return [];
  return companiesWhere(`c.company_key IN (${keys.map(() => '?').join(',')})`, keys, opts);
}

/** companies whose About page has not been read yet, best provisional score first */
export async function toEnrich(minScore = 30, limit = 10) {
  const all = await memo('toEnrich', `${codeStamp()}|${version(db)}|${minScore}`, () => toEnrichAll(minScore));
  return all.slice(0, limit);
}
async function toEnrichAll(minScore) {
  await refreshClasses();
  const { inTargetRegions } = await fresh('regions.js');
  let regions = null;
  try {
    regions = JSON.parse(readFileSync(path.join(root, 'config', 'company-searches.json'), 'utf8')).campaign?.regions ?? null;
  } catch {}
  return db
    .prepare('SELECT c.* FROM companies c JOIN company_class k ON k.company_key = c.company_key WHERE c.enriched_at IS NULL AND k.score >= ? ORDER BY k.score DESC')
    .all(minScore)
    .filter((c) => !regions?.length || inTargetRegions(c, regions));
}

// the result is shared between callers: nothing may write to it or sort it in place
export function allCompanies(opts = {}) {
  return memo(`companies:${opts.minScore ?? ''}`, `${codeStamp()}|${version(db)}`, async () =>
    (await companiesWhere('1', [], opts)).sort((a, b) => b.score - a.score || (b.followers ?? 0) - (a.followers ?? 0)));
}
/** company_key -> company, built once per allCompanies() result and shared */
export async function companiesByKey(opts = {}) {
  const list = await allCompanies(opts);
  const tag = tagOf(list);
  const build = () => new Map(list.map((c) => [c.company_key, c]));
  return tag ? memo(`companiesByKey:${opts.minScore ?? ''}`, tag, build) : build();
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
  const sig = tagOf(list); // unchanged since the last export: nothing to rewrite
  if (sig && state.exportedCompanies?.sig === sig && existsSync(path.join(root, 'data', 'companies.json'))) return state.exportedCompanies.out;
  const out = exportCompanies1(list);
  if (sig) state.exportedCompanies = { sig, out };
  return out;
}
function exportCompanies1(list) {
  const file = path.join(root, 'data', 'companies.json');
  const tiers = Object.fromEntries(['target', 'secondary', 'review', 'excluded'].map((t) => [t, list.filter((c) => c.tier === t).length]));
  // row by row, so the whole file is never one string in memory (same content as JSON.stringify(..., null, 2))
  const fd = openSync(file + '.tmp', 'w');
  writeSync(fd, `{\n  "generated_at": ${JSON.stringify(new Date().toISOString())},\n  "count": ${list.length},\n  "tiers": ${JSON.stringify(tiers, null, 2).replace(/\n/g, '\n  ')},\n  "companies": [`);
  list.forEach((c, i) => writeSync(fd, `${i ? ',' : ''}\n    ${JSON.stringify(c, null, 2).replace(/\n/g, '\n    ')}`));
  writeSync(fd, list.length ? '\n  ]\n}' : ']\n}');
  closeSync(fd);
  renameSync(file + '.tmp', file);
  writeFileSync(path.join(root, 'data', 'companies.csv'), toCsv(list));
  return { file, count: list.length, tiers };
}
