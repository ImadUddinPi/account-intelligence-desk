// People from the companies' own websites (team / about / leadership pages): name + role, for companies whose
// website is known (read from LinkedIn About pages). Uses its own headless browser (data/machine.json, reader), not the LinkedIn session, so
// it costs nothing against LinkedIn's limits. Saved into data/people.db with source "website" and linked to the
// company like LinkedIn people; someone already found on LinkedIn at the same company is shown once.
//   node scripts/website-people.js [maxCompanies=40]
import { chromium } from 'playwright-core';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../src/settings.js';
import { NO_READER, reader } from '../src/machine.js';
import { codeStamp } from '../src/stamp.js';
import { tx } from '../src/db.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const max = Number(process.argv[2] ?? 40);
const cs = await fresh('company-store.js');
const ps = await fresh('people-store.js');
ps.db.exec('CREATE TABLE IF NOT EXISTS website_runs (company_key TEXT PRIMARY KEY, at TEXT, pages TEXT, found INTEGER, error TEXT)');
const done = new Set(ps.db.prepare('SELECT company_key FROM website_runs').all().map((r) => r.company_key));
// Focus accounts first (Phase D), best rank first, then the rest in score order
let tiers = new Map();
try {
  tiers = (await fresh('accounts/store.js')).all();
} catch {}
const tierOrder = (c) => (tiers.get(c.company_key)?.tier === 'focus' ? 0 : tiers.get(c.company_key)?.tier === 'watch' ? 1 : 2);
const todo = (await cs.companiesWhere("k.score >= 45 AND c.website IS NOT NULL AND c.website <> ''"))
  .filter((c) => ['target', 'secondary'].includes(c.tier) && c.website && !done.has(c.company_key))
  .sort((a, b) => tierOrder(a) - tierOrder(b) || (tiers.get(a.company_key)?.rank ?? 9999) - (tiers.get(b.company_key)?.rank ?? 9999))
  .slice(0, max);
console.log(`${todo.length} company websites to read`);
if (!todo.length) process.exit(0);

const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-');
if (!reader()) { console.log(NO_READER); process.exit(0); }
const b = await chromium.launch(reader());
const ctx = await b.newContext({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Edg/130.0' });
const page = await ctx.newPage();
page.setDefaultTimeout(20000);

// in the page: links that look like team pages, and name + role pairs
const LINKS = () => [...document.querySelectorAll('a[href]')]
  .map((a) => ({ href: a.href.split('#')[0], t: (a.innerText || '').trim().toLowerCase() }))
  .filter((l) => l.href.startsWith(location.origin) && /(^|\/)(team|our-team|the-team|people|our-people|leadership|management|about|about-us|who-we-are|meet|staff|founders?)(\/|$|-|\.)/i.test(new URL(l.href).pathname + '/') || /^(team|our team|meet the team|people|leadership|about us|who we are)$/.test(l.t))
  .map((l) => l.href);
const PEOPLE = () => {
  const ROLE = /\b(founder|co-founder|owner|ceo|coo|cfo|cmo|cro|cco|chief|managing director|director|head of|head|president|chair(man|woman|person)?|partner|vp|vice president|manager|lead|executive|officer|coordinator|producer|consultant|specialist|associate|planner|designer|developer|assistant|administrator)\b/i;
  const NAME = /^[A-ZÀ-Ý][a-zà-ÿ'’-]+(?:\s(?:[A-ZÀ-Ý][a-zà-ÿ'’.-]+|van|de|der|da|di|al|el|bin)){1,3}$/;
  // headings that look like names ("Latest News", "Our Team")
  const STOP = /\b(news|team|contact|us|our|services?|policy|more|touch|events?|blog|home|about|testimonials?|clients?|partners?|read|learn|privacy|terms|cookies?|follow|latest|upcoming|featured|recent|view|get|book|request|quote|case|studies|careers?|jobs|join|meet|work|portfolio|gallery|projects?|solutions?|products?|shop|login|sign|register|tickets?|venue|agenda|speakers?|sponsors?|exhibit\w*|awards?|conference|summit|expo|festival|management|production|marketing|group|ltd|limited|inc|llc|gmbh|company|agency)\b/i;
  const lines = document.body.innerText.split('\n').map((s) => s.trim()).filter(Boolean);
  const out = [];
  const seen = new Set();
  for (let i = 0; i < lines.length; i++) {
    const n = lines[i];
    if (!NAME.test(n) || n.length > 40 || ROLE.test(n) || STOP.test(n)) continue;
    // the role is usually the line right after the name (sometimes right before)
    const cand = [lines[i + 1], lines[i - 1], lines[i + 2]].find((l) => l && l.length <= 90 && ROLE.test(l) && !NAME.test(l));
    if (!cand || seen.has(n)) continue;
    seen.add(n);
    out.push({ name: n, role: cand });
  }
  return out.slice(0, 60);
};

for (const c of todo) {
  const pages = [];
  const found = new Map();
  let error = null;
  try {
    const home = new URL(c.website).origin + '/';
    await page.goto(home, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    let links = [...new Set(await page.evaluate(LINKS))];
    // team-ish pages first, about pages after
    links.sort((a, b) => Number(/about|who-we-are/i.test(a)) - Number(/about|who-we-are/i.test(b)));
    if (!links.length) links = ['team', 'our-team', 'about', 'about-us'].map((p) => home + p);
    for (const u of links.slice(0, 3)) {
      try {
        const r = await page.goto(u, { waitUntil: 'domcontentloaded' });
        if (!r || r.status() >= 400) continue;
        await page.waitForTimeout(2000);
        await page.mouse.wheel(0, 4000);
        await page.waitForTimeout(800);
        const ppl = await page.evaluate(PEOPLE);
        pages.push(`${u} (${ppl.length})`);
        for (const p of ppl) if (!found.has(p.name)) found.set(p.name, { ...p, url: u });
      } catch {}
    }
  } catch (e) {
    error = e.message.split('\n')[0].slice(0, 160);
  }
  // a page listing dozens of "people" is usually a speaker or client list, not the team
  const list = found.size > 40 ? [] : [...found.values()];
  const now = new Date().toISOString();
  tx(ps.db, () => {
  for (const p of list) {
    const domain = new URL(c.website).hostname.replace(/^www\./, '');
    const key = `web/${domain}/${slug(p.name)}`;
    const old = ps.db.prepare('SELECT person_key FROM people WHERE person_key = ?').get(key);
    if (!old) ps.db.prepare('INSERT INTO people (person_key, name, profile_url, headline, first_seen, last_seen) VALUES (?,?,?,?,?,?)').run(key, p.name, p.url, p.role, now, now);
    ps.db.prepare(`INSERT INTO people_links (person_key, company_key, source, keyword, rank, seen_at) VALUES (?,?,?,?,?,?) ON CONFLICT(person_key, company_key) DO UPDATE SET seen_at = excluded.seen_at`).run(key, c.company_key, 'website', null, null, now);
  }
  });
  ps.db.prepare('INSERT OR REPLACE INTO website_runs (company_key, at, pages, found, error) VALUES (?,?,?,?,?)').run(c.company_key, now, JSON.stringify(pages), list.length, error);
  console.log(`${c.name}: ${list.length} people${found.size > 40 ? ` (ignored ${found.size}: looks like a speaker/client list)` : ''}${error ? ` — ${error}` : ''}${pages.length ? ` · ${pages.join(', ')}` : ''}`);
}
await b.close();
// at most config maxPerCompany (5) per company, best outreach fit first
let perCompany = 5;
try {
  perCompany = JSON.parse((await import('node:fs')).readFileSync(path.join(root, 'config', 'people-searches.json'), 'utf8')).maxPerCompany ?? 5;
} catch {}
await ps.prune(perCompany);
await ps.exportPeople();
