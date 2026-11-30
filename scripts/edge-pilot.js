// Pilot of "overlooked" intelligence on the 10 approved accounts: (1) company filings via Exa answers, (2) technology stack and
// email set-up read from the public home page and DNS, (3) how often key pages changed (Wayback CDX). -> data/research/edge-pilot.json
import { readFileSync, writeFileSync } from 'node:fs';
import dns from 'node:dns/promises';
const key = JSON.parse(readFileSync('data/secrets.json', 'utf8')).exa;
const A = [
  ['FOOD FORWARD Summit', 'foodforwardsummit.com', 'NL Eats Community Outreach Inc. (Canadian registered charity; CRA charity return T3010: revenue, government funding, expenses, directors)'],
  ['Mind Body Spirit Festival', 'mindbodyspirit.co.uk', 'Mind Body Spirit Festival Ltd (Companies House 08874667): latest accounts, turnover, profit or loss, net assets, employees, directors and any appointments or resignations, charges'],
  ['Humanoids Summit', 'humanoidssummit.com', 'ALM Ventures / Humanoids Summit (Delaware or California entity)'],
  ['Conference Partners International', 'conferencepartners.com', 'Conference Partners International Limited (Ireland CRO): latest filed accounts, turnover, profit, employees, directors'],
  ['E-commerce Berlin Expo', 'ecommerceberlin.com', 'E-commerce Capitals Sp. z o.o. Sp. k. (Poznan, Poland, KRS): size, revenue if public, partners'],
  ['B2B Growth Expo', 'b2bgrowthexpo.com', 'B2B Growth Hub / B2B Growth Expo UK companies (Companies House): latest accounts, turnover, profit or loss, net assets, directors, charges'],
  ['Responsible Packaging Expo', 'responsiblepackagingexpo.co.uk', 'Fortem International Ltd (Companies House): latest accounts, turnover, profit, net assets, directors, charges'],
  ['Private Healthcare Conference', 'privatehealthcareconference.com', 'Private Healthcare Conference Ltd and the Practice Managers in the Private Sector Association (Companies House): latest accounts, turnover, profit or loss, net assets, directors'],
  ['CyberSat Summit', 'cybersatsummit.com', 'Access Intelligence LLC (CyberSat Summit owner): size, recent ownership or restructuring news'],
  ['Smart Retail Tech Expo', 'smartretailtechexpo.com', 'Business Show Media GH Ltd (Companies House): latest accounts, turnover, profit, net assets, directors, charges, and the Finelight Group acquisition'],
];
const out = {};
const ask = (q) => fetch('https://api.exa.ai/answer', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ query: q, text: false }), signal: AbortSignal.timeout(90000) }).then((r) => r.json()).then((j) => ({ text: String(j.answer ?? '').replace(/\s*\[\d+\]/g, ''), sources: (j.citations ?? []).slice(0, 3).map((c) => c.url) })).catch((e) => ({ text: '', sources: [], error: e.message }));
const STACK = { Eventbrite: /eventbrite/i, Cvent: /cvent/i, Swapcard: /swapcard/i, Whova: /whova/i, Brella: /brella/i, 'Tito/Ti.to': /ti\.to|tito\.io/i, Hubspot: /hs-scripts|hubspot/i, Salesforce: /salesforce|pardot/i, Mailchimp: /mailchimp|list-manage/i, Klaviyo: /klaviyo/i, Brevo: /brevo|sendinblue/i, 'Google Analytics': /googletagmanager|google-analytics|gtag\(/i, 'Meta pixel': /fbq\(|connect\.facebook\.net/i, 'LinkedIn Insight': /snap\.licdn\.com|linkedin\.com\/px/i, Hotjar: /hotjar/i, Intercom: /intercom/i, Drift: /drift\.com/i, WordPress: /wp-content/i, Wix: /wixstatic|wix\.com/i, Squarespace: /squarespace/i, Webflow: /webflow/i, Stripe: /stripe\.com/i };
for (const [name, dom, filing] of A) {
  const o = { name, domain: dom };
  o.filings = await ask(`Find public registry information for: ${filing}. Report only what public registers or reputable pages show: figures with the year, officer changes in the last 12 months, any filing that is overdue. If nothing is found, say so plainly.`);
  try {
    const r = await fetch('https://' + dom, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; research)' }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
    const html = await r.text();
    o.stack = Object.entries(STACK).filter(([, re]) => re.test(html)).map(([k]) => k);
    o.htmlBytes = html.length;
  } catch (e) { o.stackError = e.message; }
  try {
    o.mx = (await dns.resolveMx(dom).catch(() => [])).map((m) => m.exchange.toLowerCase()).slice(0, 3);
    const txt = (await dns.resolveTxt(dom).catch(() => [])).map((t) => t.join(''));
    o.spf = txt.find((t) => /^v=spf1/i.test(t)) ?? null;
    const dm = (await dns.resolveTxt('_dmarc.' + dom).catch(() => [])).map((t) => t.join(''));
    o.dmarc = dm.find((t) => /^v=DMARC1/i.test(t)) ?? null;
  } catch {}
  try {
    const u = `https://web.archive.org/cdx/search/cdx?url=${dom}/*&output=json&fl=timestamp,original&filter=statuscode:200&collapse=digest&from=2025&limit=400&filter=original:.*(sponsor|exhibit|partner|team|about|prices|pricing).*`;
    const j = await (await fetch(u, { signal: AbortSignal.timeout(25000) })).json();
    const rows = j.slice(1);
    const by = {};
    for (const [ts, orig] of rows) { const p = orig.replace(/^https?:\/\/[^/]+/, '').slice(0, 60); (by[p] ??= []).push(ts.slice(0, 8)); }
    o.wayback = Object.entries(by).map(([p, v]) => ({ page: p, versions: v.length, last: v.at(-1) })).sort((a, b) => b.versions - a.versions).slice(0, 5);
  } catch (e) { o.waybackError = e.message; }
  out[name] = o;
  console.log(name, '| stack', (o.stack ?? []).join(','), '| dmarc', !!o.dmarc, '| wayback', (o.wayback ?? []).length);
  await new Promise((r) => setTimeout(r, 500));
}
writeFileSync('data/research/edge-pilot.json', JSON.stringify(out, null, 1));
console.log('done');
