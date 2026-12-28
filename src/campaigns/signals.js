// The Signals page: what happened lately at the companies and with the people we know, newest first, each with its source.
//   list({ days, kind, tier }) -> { rows: [{ at, kind, type, company, person, text, url, tier, status }], kinds, runs }
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import { open } from '../db.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
export const KINDS = { news: 'News', selling: 'Selling stands', show: 'New show', sponsors: 'Sponsors changed', hiring: 'Hiring', sold: 'Sold out or record', prices: 'Prices changed', team: 'Team changed', register: 'Company register', person: 'People' };
const kindOf = (t) => (/^news\./.test(t) ? 'news' : /^urgency\./.test(t) ? 'selling' : t === 'event.launch' ? 'show' : /^change\.sponsor/.test(t) ? 'sponsors' : /^hiring\./.test(t) ? 'hiring' : /^momentum\./.test(t) ? 'sold' : t === 'change.pricing' ? 'prices' : t === 'change.team' ? 'team' : /^registry\./.test(t) ? 'register' : null);
const READ_BY = { 'li-posts': 'company posts', 'li-jobs': 'job adverts', web: 'website', changes: 'page changes', search: 'internet news', brave: 'internet news', registry: 'company registers' };

export async function list({ days = 14, kind = null, tier = null } = {}) {
  const [rs, ladder, { saying }] = await Promise.all([fresh('accounts/research.js'), fresh('accounts/ladder.js').then((m) => m.compute({ include: 'all' })), fresh('accounts/quote.js')]);
  const people = open('people.db');
  const since = new Date(Date.now() - Math.min(90, days) * 86400000).toISOString();
  const byKey = new Map(ladder.accounts.map((a) => [a.company_key, a]));
  const whose = new Map(ladder.accounts.flatMap((a) => a.people.map((p) => [p.person_key, { a, p }])));
  const rows = [];
  const seen = new Set();
  for (const s of rs.db.prepare(`SELECT company_key, type, at, seen_at, evidence, url, source, weight FROM signals WHERE at >= ? AND type <> 'change.page' ORDER BY at DESC`).all(since)) {
    const a = byKey.get(s.company_key);
    const k = kindOf(s.type);
    // a "book your stand" button on a website is no news
    if (!a || !k || (s.source === 'web' && ['urgency.selling', 'urgency.delegates'].includes(s.type))) continue;
    if (/^change\.sponsor/.test(s.type) && /^(?:added on|removed from) \S*(?:speaker|agenda|programme|program|team|about|news|blog)/i.test(s.evidence ?? '')) continue; // new pictures, but not of sponsors
    const text = saying(s.type, s.evidence, 240);
    const id = `${s.company_key}|${text.slice(0, 50)}`;
    if (seen.has(id) || text.length < 8) continue;
    seen.add(id);
    rows.push({ at: s.at, kind: k, type: s.type, company: a.name, company_key: a.company_key, tier: a.tier, status: a.where.status, label: a.where.label, text, url: s.url ?? a.linkedin_url, source: READ_BY[s.source] ?? s.source });
  }
  for (const s of people.prepare(`SELECT s.*, p.name FROM person_signals s LEFT JOIN people p USING (person_key) WHERE s.at >= ? ORDER BY s.at DESC`).all(since)) {
    const x = whose.get(s.person_key);
    if (!x || seen.has(s.ref)) continue;
    seen.add(s.ref);
    rows.push({ at: s.at, kind: 'person', type: s.type, company: x.a.name, company_key: x.a.company_key, tier: x.a.tier, status: x.a.where.status, label: x.a.where.label, person: s.name, text: s.evidence, url: s.url, source: s.source });
  }
  rows.sort((a, b) => b.at.localeCompare(a.at));
  const inTier = rows.filter((r) => !tier || r.tier === tier);
  const count = {};
  for (const r of inTier) count[r.kind] = (count[r.kind] ?? 0) + 1;
  // when each kind of reading last worked, so an empty list can be told from one nobody filled
  const runs = rs.db.prepare(`SELECT collector, max(at) at, count(*) n FROM collector_runs WHERE ok = 1 GROUP BY 1 ORDER BY 2 DESC`).all();
  return { at: new Date().toISOString(), days, kinds: KINDS, count, rows: inTier.filter((r) => !kind || r.kind === kind).slice(0, 300), total: inTier.length, runs };
}
