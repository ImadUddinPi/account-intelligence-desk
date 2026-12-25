// The website lane's two selections, with no browser: which pool companies have a website still to read (due), and the
// website-guessing round for those without one (guessRound). Used by the control process (src/control/lanes.js).
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Edg/130.0';

/** pool companies with a website whose web run is stale, leaving out those that failed in the last three days */
export async function due(max = 30) {
  const [poolM, rs, cs] = await Promise.all([fresh('accounts/pool.js'), fresh('accounts/research.js'), fresh('company-store.js')]);
  const cfg = poolM.config();
  const pool = await poolM.build();
  const byKey = await cs.companiesByKey();
  return pool.map((p) => byKey.get(p.company.company_key))
    .filter((c) => c?.website && !rs.fresh(c.company_key, 'web', cfg.collect.ttlDays.web) && !(rs.lastRun(c.company_key, 'web')?.ok === 0 && Date.now() - new Date(rs.lastRun(c.company_key, 'web').at).getTime() < 3 * 86400000))
    .slice(0, max)
    .map((c) => ({ company_key: c.company_key, name: c.name, website: c.website, linkedin_url: c.linkedin_url ?? null }));
}

// ---------------------------------------------------------------- website guessing (no LinkedIn pages)
const GENERIC_WORDS = /\b(ltd|limited|inc|llc|plc|gmbh|bv|pty|the|and|of|group)\b/g;
function domainGuesses(name) {
  const base = String(name).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ').replace(/\(.*?\)/g, ' ').replace(/[|–—:].*$/, '');
  const words = base.replace(GENERIC_WORDS, ' ').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length || words.join('').length < 5) return [];
  const joined = words.join('');
  const dashed = words.join('-');
  const out = [];
  for (const tld of ['com', 'co.uk', 'com.au', 'events', 'eu', 'org', 'net', 'io'])
    for (const s of [joined, dashed]) out.push(`${s}.${tld}`);
  return [...new Set(out)];
}
const normName = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
async function guessSite(c) {
  const want = normName(String(c.name).replace(/\(.*?\)/g, '').replace(/[|–—:].*$/, '').replace(GENERIC_WORDS, ' '));
  if (want.length < 5) return null;
  for (const d of domainGuesses(c.name)) {
    try {
      const r = await fetch(`https://${d}/`, { headers: { 'user-agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      const h = (await r.text()).slice(0, 200000);
      const title = (h.match(/<title[^>]*>([^<]{0,300})/i)?.[1] ?? '') + ' ' + (h.match(/property=["']og:site_name["'][^>]*content=["']([^"']{0,200})/i)?.[1] ?? '');
      if (/domain (is )?for sale|buy this domain|parked|hugedomains|godaddy|sedo|dan\.com/i.test(h.slice(0, 20000))) continue;
      if (!normName(title).includes(want)) continue;
      // a short, generic name ("Investor Summit") may belong to another event: the site must link to this company's
      // own LinkedIn page as well
      const words = String(c.name).replace(/\(.*?\)/g, '').replace(GENERIC_WORDS, ' ').trim().split(/\s+/).filter(Boolean);
      const slug = String(c.linkedin_url ?? '').match(/\/company\/([^/?#]+)/)?.[1]?.toLowerCase();
      if (words.length <= 2 && !(slug && h.toLowerCase().includes(`linkedin.com/company/${slug}`))) continue;
      return new URL(r.url).origin;
    } catch {}
    await sleep(rand(300, 900));
  }
  return null;
}


/** guess websites for pool companies that have none yet (each company tried once); fetches only. Returns how many were found. */
export async function guessRound({ say, max = 15 }) {
  const [poolM, rs, cs, policy] = await Promise.all([fresh('accounts/pool.js'), fresh('accounts/research.js'), fresh('company-store.js'), fresh('control/policy.js')]);
  const pool = await poolM.build();
  const byKey = await cs.companiesByKey();
  const tried = new Set(rs.db.prepare(`SELECT company_key FROM facts WHERE k = 'website_guess'`).all().map((x) => x.company_key));
  const noSite = pool.map((p) => byKey.get(p.company.company_key)).filter((c) => c && !c.website && !tried.has(c.company_key)).slice(0, max);
  let found = 0;
  for (const c of noSite) {
    if (await policy.check('web', {})) break;
    const site = await guessSite(c);
    rs.save(c.company_key, 'web-guess', { facts: { website_guess: site ?? 'none' } });
    if (site) {
      cs.db.prepare("UPDATE companies SET website = ? WHERE company_key = ? AND (website IS NULL OR website = '')").run(site, c.company_key);
      found++;
      say(`${c.name}: website guessed ${site} (title matches)`);
    }
  }
  if (noSite.length) say(`website guesses: ${found} of ${noSite.length} found`);
  return found;
}
