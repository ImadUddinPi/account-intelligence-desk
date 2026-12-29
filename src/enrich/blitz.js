// BlitzAPI (docs.blitz-api.ai, read 2026-12-29): people, companies and work emails by LinkedIn address. One record for each
// thing found, nothing for a miss. The key is in data/secrets.json ({ blitz }); without one this source is simply off.
// The person's LinkedIn address goes to Blitz: that is what the owner asked for (2026-12-29). Their addresses are not
// checked by a test mail, so they are never called verified here.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import { once, spend } from './keep.js';

const file = path.join(root, 'data', 'secrets.json');
const secrets = () => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; } };
export const hasKey = () => !!secrets().blitz;
let gap = 120; // between two questions; set from the account's own limit
let next = 0;
let off = null; // why it is not asked any more in this run: a wrong key, or the month's records used up

async function call(method, p, body, key = secrets().blitz) {
  if (!key) throw new Error('no Blitz key');
  if (off) throw new Error(off);
  for (const wait of [0, 1500, 5000]) {
    if (wait) await new Promise((ok) => setTimeout(ok, wait));
    const at = Math.max(Date.now(), next);
    next = at + gap;
    if (at > Date.now()) await new Promise((ok) => setTimeout(ok, at - Date.now()));
    const r = await fetch(`https://api.blitz-api.ai/v2${p}`, { method, headers: { 'x-api-key': key, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30000) }).catch((e) => ({ status: 0, why: e.message }));
    if (r.status === 200) return r.json();
    if (r.status === 401) off = 'Blitz does not accept the key';
    if (r.status === 402) off = 'the Blitz records of this month are used up';
    if (r.status === 423) off = 'the Blitz account is locked';
    if (off || ![0, 429, 500, 502, 503].includes(r.status)) throw new Error(off ?? `Blitz answered ${r.status}`);
  }
  throw new Error('Blitz does not answer');
}
/** { ok, left, plan } or { ok: false, why }. Costs nothing */
export async function info(key = undefined) {
  if (!key && !hasKey()) return { ok: false, why: 'no key' };
  try {
    const j = await call('GET', '/account/key-info', null, key);
    if (j.max_requests_per_seconds) gap = Math.ceil(1000 / Math.max(1, j.max_requests_per_seconds * 0.8));
    return { ok: j.valid !== false, left: j.records_remaining ?? null, plan: j.active_plans?.[0]?.name ?? null, why: j.valid === false ? 'the key is not valid' : null };
  } catch (e) { return { ok: false, why: e.message }; } finally { if (key) off = null; }
}
/** keep a key the owner pasted, when Blitz accepts it */
export async function setKey(key) {
  const k = String(key ?? '').trim();
  if (!/^[\w-]{16,200}$/.test(k)) return { ok: false, error: 'that does not look like a key' };
  const i = await info(k);
  if (!i.ok) return { ok: false, error: i.why };
  writeFileSync(file, JSON.stringify({ ...secrets(), blitz: k }, null, 2) + '\n');
  return { ok: true, ...i };
}

const li = (u) => String(u ?? '').replace(/^https?:\/\/(\w+\.)?linkedin\.com/, 'https://www.linkedin.com').split(/[?#]/)[0].replace(/\/$/, '');
const paid = (kind, n, company) => { spend(`blitz ${kind}`, n, company); };
/** { address, all } or null */
export const email = (url, company) => once('blitz.email', li(url), 60, async () => { const j = await call('POST', '/enrichment/email', { person_linkedin_url: li(url) }); if (j.found) paid('email', 1, company); return j.found && j.email ? { address: j.email.toLowerCase(), all: (j.all_emails ?? []).map((x) => ({ address: x.email?.toLowerCase(), company: x.company_linkedin_url ?? null })) } : null; });
const person = (p) => { const now = (p.experiences ?? []).find((e) => e.job_is_current) ?? p.experiences?.[0] ?? {}; return { name: p.full_name ?? [p.first_name, p.last_name].filter(Boolean).join(' '), title: now.job_title ?? p.headline ?? '', at: now.company_name ?? '', since: (now.job_start_date ?? '').slice(0, 7), place: [p.location?.city, p.location?.country_code].filter(Boolean).join(', '), url: li(p.linkedin_url), followers: p.connections_count ?? null, by: 'Blitz' }; };
/** people at a company by their titles, the best fitting tier first */
export const people = (companyUrl, tiers, max, company) => once('blitz.people', [li(companyUrl), tiers, max], 30, async () => { const j = await call('POST', '/search/waterfall-icp-keyword', { company_linkedin_url: li(companyUrl), cascade: tiers, max_results: max }); const l = (j.results ?? []).map((r) => person(r.person ?? {})).filter((p) => p.name && p.url); paid('people', j.results_length ?? l.length, company); return l; });
/** a company's LinkedIn page from its web address */
export const pageOf = (domain, company) => once('blitz.page', domain, 90, async () => { const j = await call('POST', '/enrichment/domain-to-linkedin', { domain }); if (j.found) paid('page', 1, company); return j.found ? { url: j.company_linkedin_url, name: j.company_name } : null; });
