// Sponsorship and stand price benchmark from public pages: for the Focus and Watch accounts, ask Exa (answer with
// sources) for the published sponsorship packages and exhibitor stand prices of the next edition, parse tier | amount |
// currency lines, and save everything to data/research/sponsor-prices.json (resumable). The report is built by
// scripts/sponsor-benchmark-report.js. Only public event names are sent out.
//   node scripts/sponsor-benchmark.js [--limit 100] [--redo]
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../src/settings.js';

const imp = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href);
const as = await imp('accounts/store.js');
const cs = await imp('company-store.js');
const key = JSON.parse(readFileSync(path.join(root, 'data', 'secrets.json'), 'utf8')).exa;
const file = path.join(root, 'data', 'research', 'sponsor-prices.json');
mkdirSync(path.dirname(file), { recursive: true });
const out = existsSync(file) && !process.argv.includes('--redo') ? JSON.parse(readFileSync(file, 'utf8')) : {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lim = Number(process.argv[process.argv.indexOf('--limit') + 1]) || 100;

const SECOND = process.argv.includes('--second');
async function ask(label) {
  const q = SECOND ? `Find the pricing information on the website of ${label}: the sponsor, partner or exhibit pages, a rate card, a prospectus, a booking form or a price list. List every price you can find for sponsorship packages or exhibitor stands, one line per package in exactly this format: KIND | TIER NAME | AMOUNT | CURRENCY, where KIND is SPONSOR or STAND and AMOUNT is a plain number. If you truly find no prices, reply with only the word NONE. No other text.` : `What sponsorship packages and exhibitor stand prices does ${label} publish for its next edition? Reply with one line per package in exactly this format: KIND | TIER NAME | AMOUNT | CURRENCY, where KIND is SPONSOR or STAND, AMOUNT is a plain number (the lowest price if a range; for stands, price per square metre or for the smallest stand and say which in the tier name). If no prices are published, reply with only the word NONE. No other text.`;
  for (let t = 0; t < 2; t++) {
    try {
      const r = await fetch('https://api.exa.ai/answer', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ query: q, text: false }), signal: AbortSignal.timeout(90000) });
      if (!r.ok) throw new Error(`Exa ${r.status}`);
      const j = await r.json();
      return { text: String(j.answer ?? ''), cites: (j.citations ?? []).slice(0, 3).map((c) => c.url) };
    } catch (e) {
      if (t) return { text: '', cites: [], error: e.message };
      await sleep(3000);
    }
  }
}
const parse = (text) => {
  const rows = [];
  for (const line of text.replace(/\s*\[\d+\]/g, '').split('\n')) {
    const m = line.match(/^\W*(SPONSOR|STAND)\s*\|\s*([^|]+?)\s*\|\s*([\d,.]+)\s*\|\s*([A-Za-z$€£]{1,4})/i);
    if (!m) continue;
    const amount = Number(m[3].replace(/,/g, ''));
    if (amount > 0) rows.push({ kind: m[1].toUpperCase(), tier: m[2].slice(0, 60), amount, currency: m[4].toUpperCase().replace('€', 'EUR').replace('£', 'GBP').replace('$', 'USD') });
  }
  return rows;
};

const rows = as.db.prepare(`SELECT company_key, tier, rank FROM accounts WHERE tier IN ('focus','watch') ORDER BY CASE tier WHEN 'focus' THEN 0 ELSE 1 END, coalesce(rank, 9999) LIMIT ?`).all(lim);
let n = 0;
for (const a of rows) {
  if (out[a.company_key] && !out[a.company_key].error && !(SECOND && !out[a.company_key].published && !out[a.company_key].second)) continue;
  const c = cs.db.prepare('SELECT name, website, employees_on_linkedin e, location FROM companies WHERE company_key = ?').get(a.company_key);
  if (!c?.name) continue;
  const label = `${c.name}${c.website ? ` (${c.website.replace(/^https?:\/\//, '').replace(/\/$/, '')})` : ''}`;
  const r = await ask(label);
  const prev = out[a.company_key];
  out[a.company_key] = { second: SECOND || undefined, name: c.name, tier: a.tier, rank: a.rank, employees: c.e, location: c.location, packages: /^\W*NONE\b/i.test(r.text.trim()) ? [] : parse(r.text), published: !/^\W*NONE\b/i.test(r.text.trim()) && parse(r.text).length > 0, cites: r.cites, error: r.error ?? null, at: new Date().toISOString() };
  n++;
  console.log(String(n).padStart(3), out[a.company_key].published ? `${out[a.company_key].packages.length} pkgs` : 'none  ', c.name);
  if (n % 10 === 0) writeFileSync(file, JSON.stringify(out, null, 1));
  await sleep(500);
}
writeFileSync(file, JSON.stringify(out, null, 1));
console.log('done', Object.keys(out).length);
