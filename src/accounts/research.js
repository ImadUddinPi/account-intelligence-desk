// Account research store (data/accounts.db): what the research collectors found per company
// (docs/design/account-coverage.md §3, account-assets-spec.md §4). Each fact keeps its source and evidence.
//   collector_runs  freshness per company × collector (li-about · li-posts · li-jobs · web)
//   signals         dated, weighted evidence (urgency posts, hiring, event launch, ...), unique per evidence
//   editions        the company's events (name, date, city) — the thing they sell
//   orgs            organisations around the company (sponsors, exhibitors, partners)
//   jobs            open roles seen on the Jobs tab
//   facts           single values (followers, employees, posts cadence, prospectus url, ...)
import { db } from './store.js';
import { version, q, tx } from '../db.js';
import { memo } from '../memo.js';
import { codeStamp } from '../stamp.js';

db.exec(`
CREATE TABLE IF NOT EXISTS collector_runs (company_key TEXT, collector TEXT, at TEXT, ok INTEGER, error TEXT, pages INTEGER, summary TEXT, PRIMARY KEY (company_key, collector));
CREATE TABLE IF NOT EXISTS signals (company_key TEXT, type TEXT, at TEXT, seen_at TEXT, weight REAL, evidence TEXT, source TEXT, url TEXT, UNIQUE (company_key, type, evidence));
CREATE INDEX IF NOT EXISTS signals_co ON signals (company_key, at);
CREATE TABLE IF NOT EXISTS editions (company_key TEXT, slug TEXT, name TEXT, starts_on TEXT, precision TEXT, city TEXT, url TEXT, source TEXT, seen_at TEXT, PRIMARY KEY (company_key, slug));
CREATE TABLE IF NOT EXISTS orgs (company_key TEXT, org_key TEXT, org_name TEXT, role TEXT, source TEXT, url TEXT, seen_at TEXT, PRIMARY KEY (company_key, org_key, role));
CREATE TABLE IF NOT EXISTS jobs (company_key TEXT, title TEXT, func TEXT, posted TEXT, seen_at TEXT, PRIMARY KEY (company_key, title));
CREATE TABLE IF NOT EXISTS facts (company_key TEXT, k TEXT, v TEXT, at TEXT, PRIMARY KEY (company_key, k));
`);

const now = () => new Date().toISOString();
export { db };

export function lastRun(company, collector) {
  return q(db, 'SELECT * FROM collector_runs WHERE company_key = ? AND collector = ?').get(company, collector) ?? null;
}
export function fresh(company, collector, ttlDays) {
  const r = lastRun(company, collector);
  return !!r && r.ok === 1 && Date.now() - new Date(r.at).getTime() < ttlDays * 86400000;
}
export function recordRun(company, collector, { ok = true, error = null, pages = 0, summary = null } = {}) {
  q(db, `INSERT INTO collector_runs (company_key, collector, at, ok, error, pages, summary) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(company_key, collector) DO UPDATE SET at = excluded.at, ok = excluded.ok, error = excluded.error, pages = excluded.pages, summary = excluded.summary`).run(company, collector, now(), ok ? 1 : 0, error, pages, summary);
}

/** write one collector's findings in one transaction */
export function save(company, source, { signals = [], editions = [], orgs = [], jobs = [], facts = {} } = {}) {
  tx(db, () => {
    for (const s of signals) {
      q(db, `INSERT INTO signals (company_key, type, at, seen_at, weight, evidence, source, url) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(company_key, type, evidence) DO UPDATE SET seen_at = excluded.seen_at, weight = excluded.weight`).run(company, s.type, s.at ?? now(), now(), s.weight ?? 0, String(s.evidence ?? '').slice(0, 400), source, s.url ?? null);
    }
    for (const e of editions) {
      q(db, `INSERT INTO editions (company_key, slug, name, starts_on, precision, city, url, source, seen_at) VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(company_key, slug) DO UPDATE SET name = excluded.name, starts_on = coalesce(excluded.starts_on, starts_on), precision = coalesce(excluded.precision, precision),
          city = coalesce(excluded.city, city), url = coalesce(excluded.url, url), seen_at = excluded.seen_at`).run(company, e.slug, e.name, e.starts_on ?? null, e.precision ?? null, e.city ?? null, e.url ?? null, source, now());
    }
    for (const o of orgs) {
      q(db, `INSERT INTO orgs (company_key, org_key, org_name, role, source, url, seen_at) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(company_key, org_key, role) DO UPDATE SET seen_at = excluded.seen_at, org_name = coalesce(excluded.org_name, org_name)`).run(company, o.org_key, o.org_name ?? null, o.role ?? 'mentioned', source, o.url ?? null, now());
    }
    for (const j of jobs) {
      q(db, `INSERT INTO jobs (company_key, title, func, posted, seen_at) VALUES (?,?,?,?,?)
        ON CONFLICT(company_key, title) DO UPDATE SET seen_at = excluded.seen_at, posted = excluded.posted, func = excluded.func`).run(company, j.title, j.func ?? null, j.posted ?? null, now());
    }
    for (const [k, v] of Object.entries(facts)) {
      if (v == null) continue;
      q(db, `INSERT INTO facts (company_key, k, v, at) VALUES (?,?,?,?) ON CONFLICT(company_key, k) DO UPDATE SET v = excluded.v, at = excluded.at`).run(company, k, typeof v === 'string' ? v : JSON.stringify(v), now());
    }
  });
}

/** everything known about a company */
export function dossier(company) {
  return {
    runs: q(db, 'SELECT * FROM collector_runs WHERE company_key = ?').all(company),
    signals: q(db, 'SELECT * FROM signals WHERE company_key = ? ORDER BY at DESC').all(company),
    editions: q(db, 'SELECT * FROM editions WHERE company_key = ? ORDER BY starts_on').all(company),
    orgs: q(db, 'SELECT * FROM orgs WHERE company_key = ? ORDER BY role, org_name').all(company),
    jobs: q(db, 'SELECT * FROM jobs WHERE company_key = ? ORDER BY seen_at DESC').all(company),
    facts: Object.fromEntries(q(db, 'SELECT k, v FROM facts WHERE company_key = ?').all(company).map((r) => [r.k, (() => { try { return JSON.parse(r.v); } catch { return r.v; } })()])),
  };
}
/** all of it at once, keyed by company (for the list and the need score) */
export function everything() {
  return memo('research.everything', `${codeStamp()}|${version(db)}`, buildEverything);
}
function buildEverything() {
  const by = new Map();
  const get = (k) => {
    if (!by.has(k)) by.set(k, { runs: [], signals: [], editions: [], orgs: [], jobs: [], facts: {} });
    return by.get(k);
  };
  for (const r of db.prepare('SELECT * FROM collector_runs').all()) get(r.company_key).runs.push(r);
  for (const r of db.prepare('SELECT * FROM signals ORDER BY at DESC').all()) get(r.company_key).signals.push(r);
  for (const r of db.prepare('SELECT * FROM editions ORDER BY starts_on').all()) get(r.company_key).editions.push(r);
  for (const r of db.prepare('SELECT company_key, role, count(*) n FROM orgs GROUP BY 1, 2').all()) get(r.company_key).orgs.push(r);
  for (const r of db.prepare('SELECT * FROM jobs').all()) get(r.company_key).jobs.push(r);
  // only the facts the need score and the Focus warnings read (need.js: employeesRange, prices, followers; focus.js: posts_read, last_post_at);
  // the account brief loads one account in full with dossier(key)
  for (const r of db.prepare("SELECT * FROM facts WHERE k IN ('employeesRange', 'prices', 'followers', 'posts_read', 'last_post_at')").all()) get(r.company_key).facts[r.k] = (() => { try { return JSON.parse(r.v); } catch { return r.v; } })();
  return by;
}
