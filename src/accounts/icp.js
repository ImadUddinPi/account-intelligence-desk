// Ideal sponsor profile (ICP) derived from what we hold about an account, and rules that tier any sourced candidate
// against it. Nothing here is typed in by hand per account:
//   derive(key)            -> { geo, sectors, capacity, themes, evidence }  from the account's own text, prices, currencies, HQ
//   profile(name, icp)     -> a candidate's facts (HQ, size, sector, target-geography nexus, event posture) from sourced answers
//   score(icp, prof)       -> { score, tier, parts, reasons, missing }   weights and thresholds in config/icp.json
//   tierCandidates(key, names) -> runs the above for a list and writes data/dossiers/<slug>.icp.json
// "Unknown" is never turned into "no": it scores low-neutral, is listed under `missing`, and caps the tier at B.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import * as rs from './research.js';
import * as as from './store.js';
import { db as cdb } from '../company-store.js';

const J = (rel, d = {}) => {
  try {
    return JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
  } catch {
    return d;
  }
};
const cfg = () => J('config/icp.json');
const slug = (k) => k.replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const count = (text, term) => (text.match(new RegExp(esc(term), 'gi')) ?? []).length;

/** all the text we hold about the account (dossier, tagline, sponsor names, news, signals, page snapshots, their site's open calls) */
export function textFor(key) {
  const parts = [];
  const c = cdb.prepare('SELECT name, tagline, industry, location FROM companies WHERE company_key = ?').get(key);
  if (c) parts.push(c.name, c.tagline ?? '', c.industry ?? '');
  const f = path.join(root, 'data', 'dossiers', slug(key) + '.md');
  if (existsSync(f)) parts.push(readFileSync(f, 'utf8').split('\n## Sources')[0]);
  const d = rs.dossier(key);
  parts.push(d.orgs.map((o) => o.org_name ?? '').join(' '));
  parts.push(d.signals.map((s) => s.evidence).join(' '));
  for (const n of d.facts.search_news ?? []) parts.push(n.title ?? '');
  for (const r of as.db.prepare('SELECT lines FROM page_snapshots WHERE company_key = ? ORDER BY at DESC LIMIT 12').all(key)) {
    try {
      parts.push(JSON.parse(r.lines).slice(0, 200).join(' '));
    } catch {}
  }
  const lo = J('data/research/live-opportunities.json')[key];
  if (lo) parts.push(lo.answer ?? '');
  return { text: parts.join('\n'), company: c };
}

function countries(text, k = cfg().geo) {
  const found = {};
  const add = (n, w = 1) => (found[n] = (found[n] ?? 0) + w);
  for (const n of k.countries) add(n, count(text, n));
  for (const [a, n] of Object.entries(k.aliases)) add(n, count(text, a));
  for (const [city, n] of Object.entries(k.cityToCountry)) add(n, count(text, city) * 0.5);
  return found;
}

export function derive(key) {
  const k = cfg();
  const { text, company } = textFor(key);
  const low = text.toLowerCase();
  // sectors: share of keyword hits
  const hits = {};
  for (const [s, words] of Object.entries(k.sectors)) hits[s] = words.reduce((m, w) => m + Math.min(count(low, w), 8), 0);
  const total = Object.values(hits).reduce((a, b) => a + b, 0) || 1;
  // the account is itself an event, so 'events and venues' describes the account, not the companies that would sponsor it
  for (const x of k.excludeFromSponsorICP ?? ['events and venues']) delete hits[x];
  const total2 = Object.values(hits).reduce((a, b) => a + b, 0) || 1;
  const sectors = Object.fromEntries(Object.entries(hits).map(([s, n]) => [s, n / total2]).filter(([, v]) => v >= 0.1).sort((a, b) => b[1] - a[1]).slice(0, 4));
  // geography: country mentions, currencies of published prices, and the HQ
  const cm = countries(text);
  const prices = rs.dossier(key).facts.prices ?? [];
  for (const p of prices) if (k.geo.currencyToCountry[p.currency]) cm[k.geo.currencyToCountry[p.currency]] = (cm[k.geo.currencyToCountry[p.currency]] ?? 0) + 3;
  const sp = J('data/research/sponsor-prices.json')[key];
  for (const p of sp?.packages ?? []) if (k.geo.currencyToCountry[p.currency]) cm[k.geo.currencyToCountry[p.currency]] = (cm[k.geo.currencyToCountry[p.currency]] ?? 0) + 1;
  const hqCountry = (() => {
    const loc = String(company?.location ?? '').toLowerCase();
    for (const [city, n] of Object.entries(k.geo.cityToCountry)) if (loc.includes(city)) return n;
    for (const n of k.geo.countries) if (loc.includes(n.toLowerCase())) return n;
    return null;
  })();
  if (hqCountry) cm[hqCountry] = (cm[hqCountry] ?? 0) + 4;
  const gtotal = Object.values(cm).reduce((a, b) => a + b, 0) || 1;
  const ranked = Object.entries(cm).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const strong = ranked.filter(([, v]) => v / gtotal >= 0.15).map(([n]) => n).slice(0, 3);
  const global = ranked.filter(([, v]) => v >= 2).length >= k.geo.globalIfCountriesAtLeast;
  // capacity: the entry sponsorship tier, in USD, turned into a minimum company size
  const amounts = [...(sp?.packages ?? []).filter((p) => p.kind === 'SPONSOR' && p.amount >= 100).map((p) => p.amount * (k.capacity.fx[p.currency] ?? 1))];
  const entryUsd = amounts.length ? Math.min(...amounts) : k.capacity.defaultEntryUsd;
  const floor = (k.capacity.bands.find(([max]) => entryUsd <= max) ?? [0, 250])[1];
  const themes = k.themes.filter((t) => count(low, t) >= 2);
  return {
    key,
    name: company?.name ?? key,
    geo: { countries: strong.length ? strong : hqCountry ? [hqCountry] : [], global, mentions: Object.fromEntries(ranked.slice(0, 6)), hq: hqCountry },
    sectors,
    capacity: { entryUsd: Math.round(entryUsd), minEmployees: floor, source: amounts.length ? 'published sponsorship prices' : 'assumed default (no prices published)' },
    themes,
    at: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------- candidates
const cacheFile = path.join(root, 'data', 'research', 'candidate-profiles.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function profile(name, icp, { redo = false } = {}) {
  const cache = J('data/research/candidate-profiles.json');
  const geoKey = (icp.geo.countries.join('+') || 'any') + (icp.geo.global ? '+global' : '');
  const id = `${name}|${geoKey}`;
  if (cache[id] && !redo) return cache[id];
  const key = J('data/secrets.json').exa;
  const where = icp.geo.global ? 'its target markets' : icp.geo.countries.join(' and ') || 'the account\'s home market';
  const q = `About the company "${name}": answer in short labelled lines, only from public sources, writing UNKNOWN where a source does not say. HQ: country and city. SIZE: employees (a number) and revenue. SECTOR: what it does. GEO: does it have offices, plants, customers, distribution or a sales team in ${where}? Start the line with Yes, No or UNKNOWN, then the evidence. EVENTS: does it sponsor or exhibit at conferences or trade shows in ${where} or North America? Start with Yes, No or UNKNOWN, then name some.`;
  let r;
  for (let t = 0; t < 2 && !r?.answer; t++) {
    r = await fetch('https://api.exa.ai/answer', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ query: q, text: false }), signal: AbortSignal.timeout(90000) }).then((x) => x.json()).catch(() => null);
    if (!r?.answer) await sleep(2500);
  }
  const text = String(r?.answer ?? '').replace(/\s*\[\d+\]/g, '').trim();
  const line = (lab) => (text.match(new RegExp(`${lab}:\\s*([^\\n]*?)(?=\\s+(?:HQ|SIZE|SECTOR|GEO|EVENTS):|$)`, 'is')) ?? [])[1]?.trim() ?? '';
  const sizeLine = line('SIZE');
  const emp = (() => {
    const m = sizeLine.match(/([\d][\d,.]*)\s*(?:\+|-\s*[\d,.]+)?\s*(?:full[- ]time[- ]equivalent\s*)?(?:employees|FTE|staff|people)/i) ?? sizeLine.match(/(?:employees|staff)[^\d]{0,15}([\d][\d,.]*)/i);
    if (m) return Number(m[1].replace(/,/g, ''));
    return null;
  })();
  const yn = (s) => (/^\W*yes/i.test(s) ? 'yes' : /^\W*no\b/i.test(s) ? 'no' : 'unknown');
  const prof = { name, hq: line('HQ'), size: sizeLine, employees: Number.isFinite(emp) ? emp : null, sector: line('SECTOR'), geo: yn(line('GEO')), geo_evidence: line('GEO').slice(0, 260), events: yn(line('EVENTS')), events_evidence: line('EVENTS').slice(0, 200), sources: (r?.citations ?? []).slice(0, 3).map((c) => c.url), at: new Date().toISOString(), raw: text.length ? undefined : 'no answer' };
  cache[id] = prof;
  writeFileSync(cacheFile, JSON.stringify(cache, null, 1));
  return prof;
}

const vec = (text, sectors) => {
  const low = String(text).toLowerCase();
  const v = Object.fromEntries(Object.entries(sectors).map(([s, words]) => [s, words.reduce((m, w) => m + Math.min(count(low, w), 5), 0)]));
  const n = Math.sqrt(Object.values(v).reduce((a, b) => a + b * b, 0)) || 1;
  return Object.fromEntries(Object.entries(v).map(([s, x]) => [s, x / n]));
};

export function score(icp, p) {
  const k = cfg();
  const reasons = [];
  const missing = [];
  const parts = {};
  // geography. A "yes" only counts when its evidence names the target country ("North America" or a neighbouring country is not
  // enough), and a token presence (one employee, plans, exports, a partner) scores half.
  const DEM = { Canada: 'canad', 'United Kingdom': 'united kingdom|\\bu\\.?k\\.?\\b|british|england|scotland|wales', 'United States': 'united states|\\bu\\.?s\\.?a?\\b|american', Australia: 'australia', Ireland: 'ireland|irish', Germany: 'german', France: 'france|french', Spain: 'spain|spanish', Netherlands: 'netherlands|dutch', Japan: 'japan', 'South Korea': 'korea' };
  const names = icp.geo.countries.map((c) => DEM[c] ?? c.toLowerCase()).join('|');
  const ev = String(p.geo_evidence ?? '');
  const named = !!names && new RegExp(names, 'i').test(ev);
  const thin = /\b(at least )?(one|a single|1|a reported|an?) (reported )?employee\b|supplies? (its )?(products )?to|ships? to|sells? to|countries including|stated intention|plans? to|expan(d|sion) (in)?to|export(s|ed|er)?\b|via (a |its )?distributor|\bpartner(s|ship)?\b|reseller/i.test(ev);
  const geoYes = p.geo === 'yes' && named;
  const geoVague = p.geo === 'yes' && !named;
  const hqTarget = icp.geo.countries.some((c) => String(p.hq).toLowerCase().includes(c.toLowerCase()));
  if (icp.geo.global) {
    parts.geo = p.geo === 'yes' || hqTarget ? 0.8 : 0.5;
    reasons.push(`the account sells across many countries, so geography barely separates candidates`);
  } else if (geoYes || hqTarget) {
    parts.geo = hqTarget ? 1 : thin ? 0.5 : 1;
    reasons.push(hqTarget ? `HQ in ${icp.geo.countries.join(' / ')}` : `${thin ? 'token' : 'real'} presence in ${icp.geo.countries.join(' / ')}: ${ev.replace(/^\W*yes\W*/i, '').slice(0, 110)}`);
    if (thin && !hqTarget) missing.push('presence in the target country looks thin: confirm a real operation');
  } else if (p.geo === 'no') {
    parts.geo = 0;
    reasons.push(`no presence in ${icp.geo.countries.join(' / ')}`);
  } else {
    parts.geo = 0.25;
    if (geoVague) reasons.push('said to be present in the region, but no source names the target country');
    missing.push(`${icp.geo.countries.join(' / ')} presence not found`);
  }
  // sector
  const iv = Object.fromEntries(Object.entries(icp.sectors).map(([s, w]) => [s, Math.sqrt(w)]));
  const n = Math.sqrt(Object.values(iv).reduce((a, b) => a + b * b, 0)) || 1;
  const cv = vec(`${p.sector} ${p.name}`, k.sectors);
  const cos = Object.entries(iv).reduce((m, [s, w]) => m + (w / n) * (cv[s] ?? 0), 0);
  parts.sector = Math.min(1, cos * 1.6);
  if (parts.sector >= 0.3) reasons.push(`sector overlap with the account (${Object.keys(icp.sectors).slice(0, 2).join(', ')})`);
  else reasons.push('sector overlap is weak');
  if (!p.sector) missing.push('sector unknown');
  // capacity
  if (p.employees != null) {
    parts.capacity = p.employees >= icp.capacity.minEmployees ? 1 : p.employees >= icp.capacity.minEmployees / 2 ? 0.5 : 0.1;
    reasons.push(`${p.employees.toLocaleString('en-GB')} employees against a floor of about ${icp.capacity.minEmployees}`);
  } else {
    parts.capacity = 0.4;
    missing.push('size unknown');
  }
  // event posture
  const hosts = /^\W*yes\W*(it|the company|they)\s+hosts?\b/i.test(String(p.events_evidence ?? '')); // hosting its own event is not sponsoring
  parts.events = p.events === 'yes' && !hosts ? 1 : p.events === 'no' ? 0.1 : 0.4;
  if (p.events === 'yes') reasons.push('already sponsors or exhibits at events in the region');
  else if (p.events === 'unknown') missing.push('event activity unknown');
  // themes
  const themeHits = icp.themes.filter((t) => String(p.sector).toLowerCase().includes(t)).length;
  parts.themes = icp.themes.length ? Math.min(1, themeHits / Math.max(1, Math.min(3, icp.themes.length))) : 0.5;
  const w = k.weights;
  const total = Object.entries(w).reduce((m, [part, wt]) => m + wt * (parts[part] ?? 0), 0);
  let tier = total >= k.tiers.A ? 'A' : total >= k.tiers.B ? 'B' : 'C';
  if (tier === 'A' && !(icp.geo.global || hqTarget || (geoYes && !thin))) tier = 'B';
  if (tier === 'A' && parts.sector < 0.3) tier = 'B';
  if (tier === 'A' && (parts.capacity < 0.5 || parts.events < 0.4)) tier = 'B'; // A needs size and some event activity as well
  // geography is a gate for an account with a home market: without evidence of presence there, the candidate waits (C) however well it fits otherwise
  if (!icp.geo.global && !(hqTarget || geoYes)) tier = 'C';
  return { score: Math.round(total * 100) / 100, tier, parts: Object.fromEntries(Object.entries(parts).map(([a, b]) => [a, Math.round(b * 100) / 100])), reasons, missing };
}

export async function tierCandidates(key, names, { redo = false, say = () => {}, suffix = '' } = {}) {
  const icp = derive(key);
  const out = [];
  for (const item of names) {
    const name = typeof item === 'string' ? item : item.name;
    const seenAt = typeof item === 'string' ? 1 : (item.rivals ?? []).length || 1;
    const p = await profile(name, icp, { redo });
    const sc = score(icp, p);
    // within a tier, order by score, then by how many rival events the company backs (a company that backs several is a stronger lead)
    out.push({ name, rivals: seenAt, priority: Math.round((sc.score + 0.03 * Math.min(seenAt - 1, 2)) * 1000) / 1000, ...sc, profile: { hq: p.hq, size: p.size, employees: p.employees, sector: p.sector.slice(0, 160), geo: p.geo, events: p.events, sources: p.sources } });
    say(`${out.at(-1).tier} ${out.at(-1).score} ${name}`);
    await sleep(400);
  }
  out.sort((a, b) => b.priority - a.priority);
  const res = { key, at: new Date().toISOString(), icp, tiers: out };
  writeFileSync(path.join(root, 'data', 'dossiers', slug(key) + suffix + '.icp.json'), JSON.stringify(res, null, 1));
  return res;
}
