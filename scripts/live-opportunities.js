// What each approved Focus account's own website says it needs from outside companies in the next six months:
// dated deadlines, open calls, RFPs, new launches. Exa answers with sources, saved to data/research/live-opportunities.json.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../src/settings.js';
const as = await import(pathToFileURL(path.join(root, 'src', 'accounts', 'store.js')).href);
const cs = await import(pathToFileURL(path.join(root, 'src', 'company-store.js')).href);
const key = JSON.parse(readFileSync(path.join(root, 'data', 'secrets.json'), 'utf8')).exa;
const out = {};
for (const a of as.db.prepare(`SELECT company_key FROM accounts WHERE tier='focus' AND decision='approved' ORDER BY rank`).all()) {
  const c = cs.db.prepare('SELECT name, website FROM companies WHERE company_key = ?').get(a.company_key);
  if (!c?.website) continue;
  const dom = c.website.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
  const q = `Using only pages on ${dom} (the website of ${c.name}), list everything dated or open in the next six months that needs outside companies or partners: sponsorship or exhibitor deadlines, calls for proposals or hosts, new editions or launches being sold, early-bird or price changes, advisory or partner programmes. Give each item with its date and the page it comes from. If a page shows none, say so plainly.`;
  const r = await fetch('https://api.exa.ai/answer', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ query: q, text: false }), signal: AbortSignal.timeout(90000) }).then((x) => x.json()).catch((e) => ({ answer: '', error: e.message }));
  out[a.company_key] = { name: c.name, domain: dom, answer: String(r.answer ?? '').replace(/\s*\[\d+\]/g, '').trim(), sources: (r.citations ?? []).slice(0, 4).map((x) => x.url), at: new Date().toISOString() };
  console.log(c.name, out[a.company_key].answer.length);
  await new Promise((r) => setTimeout(r, 600));
}
writeFileSync(path.join(root, 'data', 'research', 'live-opportunities.json'), JSON.stringify(out, null, 1));
console.log('done');
