// Route: GET /api/scans?sort=found|signals|events|orgs|posts|jobs|newest&limit=60
// The latest scan result per company (posts, signals, event dates, organisations, jobs), read from collector_runs so it survives restarts.
import { fresh } from './util.js';

const num = (s, re) => Number((re.exec(s ?? '') ?? [])[1] ?? 0);
export async function handle({ url, sendJson }) {
  if (url.pathname !== '/api/scans') return false;
  const as = await fresh('accounts/store.js');
  const cs = await fresh('company-store.js');
  const byKey = await cs.companiesByKey();
  const rows = new Map();
  for (const r of as.db.prepare("SELECT company_key, collector, at, summary FROM collector_runs WHERE ok = 1 AND collector IN ('li-posts','li-jobs')").all()) {
    const x = rows.get(r.company_key) ?? { company_key: r.company_key, name: byKey.get(r.company_key)?.name ?? r.company_key, posts: 0, signals: 0, events: 0, orgs: 0, jobs: 0, at: '' };
    if (r.collector === 'li-posts') Object.assign(x, { posts: num(r.summary, /(\d+) posts/), signals: num(r.summary, /(\d+) signals/), events: num(r.summary, /(\d+) event dates/), orgs: num(r.summary, /(\d+) organisations/) });
    else x.jobs = num(r.summary, /(\d+) jobs/);
    if (r.at > x.at) x.at = r.at;
    rows.set(r.company_key, x);
  }
  const list = [...rows.values()].map((x) => ({ ...x, found: x.signals + x.events + x.orgs + x.jobs }));
  const sort = url.searchParams.get('sort') ?? 'found';
  const key = { found: 'found', signals: 'signals', events: 'events', orgs: 'orgs', posts: 'posts', jobs: 'jobs' }[sort];
  list.sort(key ? (a, b) => b[key] - a[key] || b.found - a.found : (a, b) => b.at.localeCompare(a.at));
  return sendJson(200, { total: list.length, rows: list.slice(0, Math.min(200, Number(url.searchParams.get('limit')) || 60)) });
}
