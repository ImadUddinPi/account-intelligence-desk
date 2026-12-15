// E3: what changed on an account's own site since we last looked. For each account we keep a dated text snapshot of its
// key pages (home, sponsors / exhibitors / partners, team, pricing / packages, schedule) and compare the visible lines
// with the previous snapshot. Added and removed lines, and added or removed sponsor / partner names (logo alt text and
// link text), become dated signals with the evidence. First visit stores a baseline only: a change needs two looks.
// Plain HTTP fetch (no login, no LinkedIn); respects robots.txt disallow rules; a few pages per site, pauses between.
//   changes signals: change.sponsor_added, change.sponsor_removed, change.pricing, change.team, change.page
import { scrapeHtml } from '../firecrawl.js';
import { createHash } from 'node:crypto';
import { as_db } from './_db.js';

const PATHS = /(sponsor|exhibit|partner|stand|package|pric|ticket|team|about|people|speaker|agenda|programme|program|calendar|dates)/i;
const UA = 'Mozilla/5.0 (compatible; account-research)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const db = as_db();
db.exec(`CREATE TABLE IF NOT EXISTS page_snapshots (company_key TEXT, url TEXT, at TEXT, hash TEXT, lines TEXT, names TEXT, PRIMARY KEY (company_key, url, at));
CREATE INDEX IF NOT EXISTS page_snapshots_co ON page_snapshots (company_key, url, at);`);

const origin = (site) => {
  try {
    return new URL(/^https?:/i.test(site) ? site : 'https://' + site).origin;
  } catch {
    return null;
  }
};
async function robots(o) {
  try {
    const r = await fetch(o + '/robots.txt', { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return () => true;
    const dis = [];
    let star = false;
    for (const l of (await r.text()).split('\n')) {
      const [k, ...v] = l.split(':');
      const val = v.join(':').trim();
      if (/^user-agent$/i.test(k.trim())) star = val === '*';
      else if (star && /^disallow$/i.test(k.trim()) && val) dis.push(val);
    }
    return (u) => !dis.some((d) => new URL(u).pathname.startsWith(d));
  } catch {
    return () => true;
  }
}
const strip = (html) =>
  html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>|<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(nav|header|footer)[\s\S]*?<\/\1>/gi, ' ');
const lines = (html) =>
  strip(html)
    .replace(/<\/(p|div|li|h\d|tr|section|article|br)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 12 && l.length <= 300);
const names = (html) => {
  const out = new Set();
  for (const m of html.matchAll(/<img[^>]+alt=["']([^"']{2,60})["']/gi)) if (!/logo$|^logo|banner|hero|image|photo|icon|background/i.test(m[1]) || /sponsor|partner|exhibitor/i.test(m[1])) out.add(m[1].trim());
  return [...out].slice(0, 120);
};

async function pages(site) {
  const o = origin(site);
  if (!o) return [];
  const ok = await robots(o);
  const urls = new Set([o + '/']);
  try {
    const r = await fetch(o + '/', { headers: { 'user-agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
    const html = await r.text();
    for (const m of html.matchAll(/<a[^>]+href=["']([^"'#?]+)["']/gi)) {
      let u;
      try {
        u = new URL(m[1], o + '/');
      } catch {
        continue;
      }
      if (u.origin === o && PATHS.test(u.pathname) && !/\.(pdf|jpg|png|zip)$/i.test(u.pathname) && ok(u.href)) urls.add(u.origin + u.pathname.replace(/\/$/, ''));
      if (urls.size >= 8) break;
    }
  } catch {}
  return [...urls].slice(0, 8);
}

/** look at the site once; returns { baseline, changes: [{type, evidence, url}] } */
export async function check(companyKey, site) {
  const list = await pages(site);
  const changes = [];
  let baseline = true;
  for (const url of list) {
    let html = null;
    try {
      const r = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
      if (r.ok) html = (await r.text()).slice(0, 600000);
    } catch {}
    let ls = html ? lines(html) : [];
    if (ls.length < 3) {
      // nothing readable (blocked, or the page is built by JavaScript): let Firecrawl render it, within its monthly cap
      html = (await scrapeHtml(url))?.slice(0, 600000) ?? null;
      ls = html ? lines(html) : [];
      if (ls.length < 3) continue;
    }
    const nm = names(html);
    const hash = createHash('sha1').update(ls.join('\n')).digest('hex');
    const prev = db.prepare('SELECT * FROM page_snapshots WHERE company_key = ? AND url = ? ORDER BY at DESC LIMIT 1').get(companyKey, url);
    if (prev) baseline = false;
    if (prev && prev.hash !== hash) {
      const was = new Set(JSON.parse(prev.lines));
      const now = new Set(ls);
      const added = ls.filter((l) => !was.has(l)).slice(0, 6);
      const removed = [...was].filter((l) => !now.has(l)).slice(0, 6);
      const pn = new Set(JSON.parse(prev.names ?? '[]'));
      const nn = new Set(nm);
      const nAdd = nm.filter((x) => !pn.has(x)).slice(0, 8);
      const nRem = [...pn].filter((x) => !nn.has(x)).slice(0, 8);
      const kind = /pric|package|ticket|stand/i.test(url) ? 'change.pricing' : /team|about|people|speaker/i.test(url) ? 'change.team' : 'change.page';
      if (nAdd.length) changes.push({ type: 'change.sponsor_added', url, evidence: `added on ${url.replace(/^https?:\/\/[^/]+/, '') || '/'}: ${nAdd.join(', ')}` });
      if (nRem.length) changes.push({ type: 'change.sponsor_removed', url, evidence: `removed from ${url.replace(/^https?:\/\/[^/]+/, '') || '/'}: ${nRem.join(', ')}` });
      if (added.length || removed.length) changes.push({ type: kind, url, evidence: [added.length ? `added: “${added.slice(0, 3).join(' / ').slice(0, 220)}”` : '', removed.length ? `removed: “${removed.slice(0, 3).join(' / ').slice(0, 200)}”` : ''].filter(Boolean).join('; ') });
    }
    db.prepare('INSERT OR REPLACE INTO page_snapshots (company_key, url, at, hash, lines, names) VALUES (?,?,?,?,?,?)').run(companyKey, url, new Date().toISOString(), hash, JSON.stringify(ls.slice(0, 400)), JSON.stringify(nm));
    await sleep(1200 + Math.random() * 1800);
  }
  // keep the last 6 snapshots per page
  db.exec(`DELETE FROM page_snapshots WHERE rowid IN (SELECT rowid FROM (SELECT rowid, row_number() OVER (PARTITION BY company_key, url ORDER BY at DESC) rn FROM page_snapshots) WHERE rn > 6)`);
  return { baseline, pages: list.length, changes };
}
