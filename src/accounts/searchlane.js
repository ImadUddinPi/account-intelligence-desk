// Internet signals for the accounts that matter (Focus first, then Watch): Serper (Google news + web snippets) and
// Exa (the content of the pages that answer "next edition / sponsorship / exhibit"). No LinkedIn pages, no browser.
// Findings go through the same store as the other collectors (research.save): signals with a date and the sentence
// that proves them, future editions, scale facts (attendees, exhibitors), and a short news list for the brief.
//   run({say, max})  one round: the next `max` accounts whose search is due. Called by the conductor.
//   usage()          calls this month per provider.
// Keys are in data/secrets.json ({serper, exa}); settings in config/accounts.json "search". Only public company and
// event names are ever sent out.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import { db as cdb } from '../company-store.js';
import * as as from './store.js';
import * as rs from './research.js';
import { exaPost, hasExa } from '../exa.js';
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
/** Google-style relative or absolute dates from Serper ("3 days ago", "Dec 1, 2026") to ISO, or null */
function serperDate(d) {
  if (!d) return null;
  const rel = String(d).match(/^(\d+)\s+(minute|hour|day|week|month|year)s?\s+ago$/i);
  if (rel) {
    const unit = { minute: 6e4, hour: 36e5, day: 864e5, week: 6048e5, month: 2592e6, year: 31536e6 }[rel[2].toLowerCase()];
    return new Date(Date.now() - Number(rel[1]) * unit).toISOString();
  }
  const t = Date.parse(d);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}
// Serper: one POST per query, the key in X-API-KEY. Exact-name queries with autocorrect off (event names are not
// typos), results limited to the past year by tbs, and the credits each request cost are summed (the balance is on the Serper dashboard).
let creditsUsed = 0;
export const credits = () => creditsUsed;
async function serper(kind, q, { count: n = 10, fresh = null } = {}) {
  const key = json('data/secrets.json').serper;
  if (!key) throw new Error('no Serper key');
  const r = await fetch(`https://google.serper.dev/${kind === 'news' ? 'news' : 'search'}`, {
    method: 'POST',
    headers: { 'X-API-KEY': key, 'content-type': 'application/json' },
    body: JSON.stringify({ q, num: n, autocorrect: false, ...(fresh ? { tbs: `qdr:${fresh}` } : {}) }),
    signal: AbortSignal.timeout(20000),
  });
  count('serper');
  if (!r.ok) throw new Error(`Serper ${r.status}`);
  const j = await r.json();
  if (typeof j.credits === 'number') creditsUsed += j.credits; // credits this request cost (not the balance)
  const list = kind === 'news' ? j.news : j.organic;
  return (list ?? []).map((x) => ({
    title: x.title ?? '',
    url: x.link,
    source: x.source ?? (() => { try { return new URL(x.link).hostname.replace(/^www\./, ''); } catch { return ''; } })(),
    date: serperDate(x.date),
    text: [x.title, x.snippet, ...(x.sitelinks ?? []).map((l) => l.title)].filter(Boolean).join('. '),
  }));
}

async function exa(q, { n = 5 } = {}) {
  if (!hasExa()) return [];
  const r = await exaPost('search', { query: q, type: 'auto', numResults: n, contents: { highlights: { query: 'next edition dates, sponsorship, exhibit, attendee numbers', numSentences: 3, highlightsPerUrl: 3 } } });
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
    for (const s of [...phraseSignals(r.text, acfg, 'search'), ...phraseSignals(r.text, acfg, null)]) {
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
  if (qs.includes('news') && (u.serper ?? 0) < cap) {
    merge(findings(company, await retry(() => serper('news', `"${name}"`, { count: 10, fresh: 'y' })), cfg, { fromQuery: 'news' }));
    await sleep(300);
  }
  if (qs.includes('edition') && (u.serper ?? 0) < cap) {
    merge(findings(company, await retry(() => serper('web', `"${name}" next edition dates exhibitors sponsors`, { count: 10, fresh: 'y' })), cfg, { fromQuery: 'edition' }));
    await sleep(300);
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
  rs.save(company.company_key, 'search', { signals: all.signals, editions, facts });
  rs.recordRun(company.company_key, 'search', { ok: true, pages: 0, summary: `${news.length} news, ${all.signals.length} signals, ${editions.length} dates` });
  return `${name}: ${news.length} news, ${all.signals.length} signals, ${editions.length} edition dates`;
}

/** one round: the next accounts whose search is due (Focus by rank, then Watch by rank) */
export async function run({ say = () => {}, max, only = null } = {}) {
  const cfg = (json('config/accounts.json').search ?? json('config/accounts.json').brave ?? {});
  if (!cfg.enabled) return { done: 0 };
  const rows = only ? only.map((k) => ({ company_key: k, tier: 'focus' })) : as.db.prepare(`SELECT company_key, tier, rank FROM accounts WHERE tier IN ('focus','watch') AND status = 'active' ORDER BY CASE tier WHEN 'focus' THEN 0 ELSE 1 END, coalesce(rank, 9999)`).all();
  const todo = [];
  for (const a of rows) {
    const ttl = cfg.ttlDays?.[a.tier] ?? 14;
    if (only || !rs.fresh(a.company_key, 'search', ttl)) todo.push(a);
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
      rs.recordRun(c.company_key, 'search', { ok: false, error: e.message.slice(0, 200) });
      if (/ 429| 401| 402| 403/.test(e.message)) break;
    }
    await sleep(1500);
  }
  return { done, left: todo.length - done };
}
