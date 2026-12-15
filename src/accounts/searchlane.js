// Internet signals for the accounts that matter (Focus first, then Watch): Brave Search (news + web snippets) and
// Exa (the content of the pages that answer "next edition / sponsorship / exhibit"). No LinkedIn pages, no browser.
// Findings go through the same store as the other collectors (research.save): signals with a date and the sentence
// that proves them, future editions, scale facts (attendees, exhibitors), and a short news list for the brief.
//   run({say, max})  one round: the next `max` accounts whose search is due. Called by the conductor.
//   usage()          calls this month per provider.
// Keys are in data/secrets.json ({brave, exa}); settings in config/accounts.json "brave". Only public company and
// event names are ever sent out.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import { db as cdb } from '../company-store.js';
import * as as from './store.js';
import * as rs from './research.js';
import { phraseSignals, datesIn, slugOf } from './extract.js';

as.db.exec(`CREATE TABLE IF NOT EXISTS search_usage (month TEXT, provider TEXT, n INTEGER, PRIMARY KEY (month, provider))`);
const json = (rel, d = {}) => {
  try {
    return JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
  } catch {
    return d;
  }
};
const month = () => new Date().toISOString().slice(0, 7);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const usage = () => Object.fromEntries(as.db.prepare('SELECT provider, n FROM search_usage WHERE month = ?').all(month()).map((r) => [r.provider, r.n]));
const count = (p) => as.db.prepare(`INSERT INTO search_usage (month, provider, n) VALUES (?,?,1) ON CONFLICT(month, provider) DO UPDATE SET n = n + 1`).run(month(), p);

async function retry(fn) {
  try {
    return await fn();
  } catch (e) {
    if (!/fetch failed|timeout|aborted/i.test(e.message)) throw e;
    await sleep(3000);
    return fn();
  }
}
async function brave(kind, q, { count: n = 10, fresh = null } = {}) {
  const key = json('data/secrets.json').brave;
  if (!key) throw new Error('no Brave key');
  const u = new URL(`https://api.search.brave.com/res/v1/${kind}/search`);
  u.searchParams.set('q', q);
  u.searchParams.set('count', String(n));
  if (fresh) u.searchParams.set('freshness', fresh);
  u.searchParams.set('extra_snippets', 'true');
  const r = await fetch(u, { headers: { 'X-Subscription-Token': key, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
  count('brave');
  if (!r.ok) throw new Error(`Brave ${r.status}`);
  const j = await r.json();
  const list = kind === 'news' ? j.results : j.web?.results;
  return (list ?? []).map((x) => ({
    title: x.title ?? '',
    url: x.url,
    source: x.profile?.name ?? x.meta_url?.hostname ?? '',
    date: x.page_age ? new Date(x.page_age).toISOString() : null,
    text: [x.title, x.description, ...(x.extra_snippets ?? [])].filter(Boolean).join('. '),
  }));
}

async function exa(q, { n = 5 } = {}) {
  const key = json('data/secrets.json').exa;
  if (!key) return [];
  const r = await fetch('https://api.exa.ai/search', {
    method: 'POST',
    headers: { 'x-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ query: q, numResults: n, contents: { highlights: { numSentences: 3, highlightsPerUrl: 3 } } }),
    signal: AbortSignal.timeout(30000),
  });
  count('exa');
  if (!r.ok) throw new Error(`Exa ${r.status}`);
  const j = await r.json();
  return (j.results ?? []).map((x) => ({
    title: x.title ?? '',
    url: x.url,
    source: (() => { try { return new URL(x.url).hostname.replace(/^www\./, ''); } catch { return ''; } })(),
    date: x.publishedDate ? new Date(x.publishedDate).toISOString() : null,
    text: [x.title, ...(x.highlights ?? [])].join('. ').replace(/\s+/g, ' '),
  }));
}

const SUFFIX = /\b(ltd|limited|llc|inc|gmbh|plc|sa|bv|ag|co|corp|the)\b\.?/gi;
const norm = (s) => String(s ?? '').toLowerCase().replace(SUFFIX, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
const mentions = (text, name) => norm(text).includes(norm(name));

const SCALE = /(\d[\d,.]*\+?)\s+(attendees|visitors|delegates|exhibitors|sponsors|speakers|participants)\b/gi;

/** turn the results for one company into research findings */
function findings(company, results, cfg, { fromQuery }) {
  const out = { signals: [], editions: [], scale: [], news: [], pages: [] };
  const maxAge = (cfg.newsMaxAgeDays ?? 365) * 86400000;
  const seen = new Set();
  for (const r of results) {
    if (!r.url || seen.has(r.url) || !mentions(r.text, company.name)) continue;
    seen.add(r.url);
    const at = r.date;
    if (at && Date.now() - new Date(at).getTime() > maxAge) continue;
    if (fromQuery === 'selling') out.pages.push({ title: r.title.slice(0, 120), url: r.url });
    if (fromQuery === 'news') out.news.push({ title: r.title.slice(0, 160), url: r.url, source: r.source, at });
    const acfg = json('config/accounts.json');
    // what counts: news/launch/momentum/real-urgency phrases, and only when the sentence itself names the company.
    // Plain 'book a stand' / 'register now' text is website boilerplate (the website lane reads it from the source).
    const SKIP = new Set(['urgency.selling', 'urgency.delegates', 'event.launch']);
    const fresh = at && Date.now() - new Date(at).getTime() < 120 * 86400000;
    for (const s of [...phraseSignals(r.text, acfg, 'brave'), ...phraseSignals(r.text, acfg, null)]) {
      if (SKIP.has(s.type) || !mentions(s.evidence, company.name)) continue;
      if (!s.type.startsWith('news.') && fromQuery !== 'selling' && !fresh) continue; // evergreen page text is not a signal
      out.signals.push({ ...s, at: fromQuery === 'selling' ? null : at, url: r.url });
    }
    // next edition dates: only when the sentence names the event or says it returns
    for (const d of datesIn(r.text)) {
      if (!(mentions(d.evidence, company.name) || /\b(will return|returns|next edition|takes place|will be held|scheduled)\b/i.test(d.evidence))) continue;
      out.editions.push({ slug: slugOf(company.name, d.date), name: company.name, starts_on: d.date, precision: d.precision, url: r.url });
    }
    for (const m of r.text.matchAll(SCALE)) out.scale.push(`${m[1]} ${m[2].toLowerCase()}`);
  }
  return out;
}

const uniq = (a) => [...new Set(a)];

/** search one account; returns a short summary */
async function one(company, tier, cfg) {
  const name = company.name;
  const qs = tier === 'focus' ? cfg.queriesFocus : cfg.queriesWatch;
  const all = { signals: [], editions: [], scale: [], news: [], pages: [] };
  const merge = (f) => {
    for (const k of Object.keys(all)) all[k].push(...f[k]);
  };
  const cap = cfg.monthlyCap ?? 1800;
  const u = usage();
  if (qs.includes('news') && (u.brave ?? 0) < cap) {
    merge(findings(company, await retry(() => brave('news', `"${name}"`, { count: 10, fresh: 'py' })), cfg, { fromQuery: 'news' }));
    await sleep(1100);
  }
  if (qs.includes('edition') && (u.brave ?? 0) < cap) {
    merge(findings(company, await retry(() => brave('web', `"${name}" next edition dates exhibitors sponsors`, { count: 10 })), cfg, { fromQuery: 'edition' }));
    await sleep(1100);
  }
  if (qs.includes('selling') && (u.exa ?? 0) < (cfg.exaMonthlyCap ?? 600)) {
    merge(findings(company, await retry(() => exa(`${name} sponsorship exhibit opportunities next edition`)), cfg, { fromQuery: 'selling' }));
  }
  const news = [...new Map(all.news.map((n) => [n.url, n])).values()].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '')).slice(0, cfg.keepNews ?? 6);
  const editions = [...new Map(all.editions.map((e) => [e.slug, e])).values()];
  const facts = {};
  if (news.length) facts.search_news = news;
  if (all.pages.length) facts.search_pages = all.pages.slice(0, 4);
  if (all.scale.length) facts.search_scale = uniq(all.scale).slice(0, 8);
  rs.save(company.company_key, 'brave', { signals: all.signals, editions, facts });
  rs.recordRun(company.company_key, 'brave', { ok: true, pages: 0, summary: `${news.length} news, ${all.signals.length} signals, ${editions.length} dates` });
  return `${name}: ${news.length} news, ${all.signals.length} signals, ${editions.length} edition dates`;
}

/** one round: the next accounts whose search is due (Focus by rank, then Watch by rank) */
export async function run({ say = () => {}, max, only = null } = {}) {
  const cfg = json('config/accounts.json').brave ?? {};
  if (!cfg.enabled) return { done: 0 };
  const rows = only ? only.map((k) => ({ company_key: k, tier: 'focus' })) : as.db.prepare(`SELECT company_key, tier, rank FROM accounts WHERE tier IN ('focus','watch') AND status = 'active' ORDER BY CASE tier WHEN 'focus' THEN 0 ELSE 1 END, coalesce(rank, 9999)`).all();
  const todo = [];
  for (const a of rows) {
    const ttl = cfg.ttlDays?.[a.tier] ?? 14;
    if (only || !rs.fresh(a.company_key, 'brave', ttl)) todo.push(a);
    if (todo.length >= (max ?? cfg.perRun ?? 8)) break;
  }
  let done = 0;
  for (const a of todo) {
    const c = cdb.prepare('SELECT company_key, name FROM companies WHERE company_key = ?').get(a.company_key);
    if (!c?.name) continue;
    try {
      say(`search: ${a.tier} #${a.rank ?? '-'} ${await one(c, a.tier, cfg)}`);
      done++;
    } catch (e) {
      say(`search failed for ${c.name}: ${e.message.split('\n')[0]}`);
      rs.recordRun(c.company_key, 'brave', { ok: false, error: e.message.slice(0, 200) });
      if (/ 429| 401| 402| 403/.test(e.message)) break;
    }
    await sleep(1500);
  }
  return { done, left: todo.length - done };
}
