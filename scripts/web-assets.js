// Account research, website lane (docs/design/account-coverage.md §3, account-assets-spec.md §5): reads pool
// companies' own websites in a separate headless Edge — never the LinkedIn session, so it costs nothing on LinkedIn
// and runs alongside everything else. Per site: the home page plus up to pagesPerSite pages about events, dates,
// sponsors, exhibitors and the prospectus. Finds event dates and names, urgency phrases, sponsor and exhibitor
// names (logo alt text and outbound links), package prices and the prospectus link. Polite: robots.txt, a few pages,
// pauses between pages. Respects Hold / pause kind 'web' or 'assets' (control/policy.js).
// Started and kept running by the conductor. Lock data/web-assets.lock, log data/control.log ("web:" lines).
//   node scripts/web-assets.js [--once]
import { chromium } from 'playwright-core';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../src/settings.js';
import { codeStamp } from '../src/stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const Q = await import(pathToFileURL(path.join(root, 'src', 'control', 'queue.js')).href);
const say = (s) => Q.log(`web: ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const ONCE = process.argv.includes('--once');
const lock = path.join(root, 'data', 'web-assets.lock');

if (existsSync(lock)) {
  const pid = Number(readFileSync(lock, 'utf8'));
  try {
    process.kill(pid, 0);
    console.log(`already running (pid ${pid})`);
    process.exit(0);
  } catch {}
}
writeFileSync(lock, String(process.pid));
process.on('exit', () => {
  try {
    if (Number(readFileSync(lock, 'utf8')) === process.pid) rmSync(lock);
  } catch {}
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Edg/130.0';
const PAGE_RE = /(event|events|exhibit|sponsor|partner|prospectus|brochure|media-?pack|agenda|dates|programme|program|attend|visit|stand|booth|book|tickets|register|conference|summit|expo|show)/i;
const SPONSOR_RE = /(sponsor|exhibitor|partner|supporter)/i;

async function robotsAllows(origin) {
  try {
    const r = await fetch(origin + '/robots.txt', { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return () => true;
    const lines = (await r.text()).split('\n').map((l) => l.trim());
    const dis = [];
    let star = false;
    for (const l of lines) {
      const [k, ...v] = l.split(':');
      const val = v.join(':').trim();
      if (/^user-agent$/i.test(k)) star = val === '*';
      else if (star && /^disallow$/i.test(k) && val) dis.push(val);
    }
    return (u) => !dis.some((d) => new URL(u).pathname.startsWith(d));
  } catch {
    return () => true;
  }
}

async function one(ctx, c, cfg, x, rs) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(cfg.collect.web.timeoutMs);
  const out = { signals: [], editions: [], orgs: [], facts: {} };
  const visited = [];
  try {
    let origin = new URL(c.website.startsWith('http') ? c.website : `https://${c.website}`).origin;
    const allowed = await robotsAllows(origin);
    const read = async (u) => {
      if (!allowed(u)) return null;
      const r = await page.goto(u, { waitUntil: 'domcontentloaded' });
      if (!r || r.status() >= 400) return null;
      await page.waitForTimeout(rand(1500, 2500));
      await page.mouse.wheel(0, 3000).catch(() => {});
      await page.waitForTimeout(600);
      visited.push(u);
      const grab = () => page.evaluate((SP) => {
        const re = new RegExp(SP, 'i');
        // SVG links have an object href: resolve the attribute instead
        const links = [...document.querySelectorAll('a[href]')].map((a) => { try { return { href: new URL(a.getAttribute('href'), location.href).href.split('#')[0], t: (a.innerText || a.textContent || a.getAttribute('aria-label') || '').trim().slice(0, 80) }; } catch { return null; } }).filter((l) => l && /^https?:/.test(l.href));
        const sponsorPage = re.test(location.pathname) || re.test(document.title);
        const logos = sponsorPage ? [...document.querySelectorAll('img[alt]')].map((i) => i.alt.trim()).filter((a) => a.length > 1 && a.length < 60 && !/logo$|^logo|icon|arrow|menu|close|banner|hero|background/i.test(a)) : [];
        // the full text (event dates often sit in the header hero), then the text without menus, headers, footers and
        // cookie banners (links and logos were taken above): signals and evidence quotes come from real content, not
        // navigation ("REGISTER NOW BOOK YOUR STAND …")
        const full = (document.body?.innerText ?? document.documentElement?.textContent ?? '').slice(0, 60000);
        for (const el of document.querySelectorAll('nav, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"], [class*="cookie" i], [id*="cookie" i], [class*="menu" i]:not(main [class*="menu" i]), [class*="countdown" i]')) el.remove();
        const content = ((document.querySelector('main') ?? document.body)?.innerText ?? full).slice(0, 60000);
        return { url: location.href, title: document.title, full, text: content.length > 200 ? content : full, links, sponsorPage, logos };
      }, SPONSOR_RE.source);
      // a client-side redirect can replace the page while we read it: wait for it to settle and read again
      return grab().catch(async () => {
        await page.waitForLoadState('domcontentloaded').catch(() => {});
        await page.waitForTimeout(2000);
        return grab();
      });
    };
    const home = await read(origin + '/');
    if (!home) throw new Error('home page not readable');
    // the site may have redirected (http → https, example.com → www.example.com): its links use the final origin
    origin = new URL(home.url).origin;
    const sameSite = (u) => {
      try {
        return new URL(u).hostname.replace(/^www./, '') === new URL(origin).hostname.replace(/^www./, '');
      } catch {
        return false;
      }
    };
    const pages = [home];
    const cands = [...new Map(home.links.filter((l) => sameSite(l.href) && l.href !== home.url && (PAGE_RE.test(new URL(l.href).pathname) || PAGE_RE.test(l.t))).map((l) => [l.href, l])).values()];
    // sponsor/exhibitor and prospectus pages first, then events/dates
    cands.sort((a, b) => Number(!SPONSOR_RE.test(a.href + a.t)) - Number(!SPONSOR_RE.test(b.href + b.t)));
    for (const l of cands.slice(0, cfg.collect.web.pagesPerSite - 1)) {
      if (/\.(pdf|jpg|png|zip)$/i.test(l.href)) continue;
      await sleep(rand(...cfg.collect.web.delayMs));
      const p = await read(l.href).catch(() => null);
      if (p) pages.push(p);
    }
    const prospectus = [...new Set(pages.flatMap((p) => p.links).filter((l) => /\.pdf($|\?)/i.test(l.href) && /(prospectus|sponsor|exhibit|brochure|media.?pack|rate.?card|partner)/i.test(l.href + ' ' + l.t)).map((l) => l.href))].slice(0, 3);
    const prices = [];
    for (const p of pages) {
      for (const s of x.phraseSignals(p.text, cfg)) out.signals.push({ ...s, url: p.url });
      for (const d of x.datesIn(p.full ?? p.text)) {
        const name = x.eventNames(d.evidence)[0] ?? x.eventNames(p.title)[0] ?? null;
        if (name) out.editions.push({ slug: x.slugOf(name, d.date), name, starts_on: d.date, precision: d.precision, url: p.url });
      }
      if (p.sponsorPage || /(sponsor|exhibit|prospectus|package|stand|booth)/i.test(p.url)) prices.push(...x.pricesIn(p.text));
      if (p.sponsorPage) {
        const role = /exhibitor/i.test(p.url + p.title) ? 'exhibitor' : /partner/i.test(p.url + p.title) ? 'partner' : 'sponsor';
        const ctx = { companyName: c.name, companyHost: new URL(origin).hostname.replace(/^www\./, '') };
        for (const name of p.logos) {
          const o = x.cleanOrg ? x.cleanOrg(name, ctx) : null;
          if (o) out.orgs.push({ ...o, role, url: p.url });
        }
        for (const l of p.links) {
          try {
            const host = new URL(l.href).hostname.replace(/^www\./, '');
            if (sameSite(l.href) || /linkedin|facebook|twitter|x\.com|instagram|youtube|google|apple|tiktok|vimeo|eventbrite|hubspot|mailchimp|wordpress/i.test(host)) continue;
            const o = x.cleanOrg ? x.cleanOrg(l.t, { ...ctx, href: l.href }) : null;
            if (o) out.orgs.push({ ...o, role, url: l.href });
          } catch {}
        }
      }
    }
    // the same event named on several pages: keep one per slug
    out.editions = [...new Map(out.editions.map((e) => [e.slug, e])).values()].slice(0, 12);
    out.orgs = [...new Map(out.orgs.map((o) => [`${o.org_key}|${o.role}`, o])).values()].slice(0, 150);
    out.signals = [...new Map(out.signals.map((s) => [s.type, s])).values()];
    out.facts = { web_pages: visited.length, prospectus_urls: prospectus.length ? prospectus : null, prices: prices.length ? prices.slice(0, 12) : null };
    rs.save(c.company_key, 'web', out);
    rs.recordRun(c.company_key, 'web', { pages: visited.length, summary: `${visited.length} pages, ${out.editions.length} event dates, ${out.orgs.length} organisations, ${out.signals.length} signals${prices.length ? `, ${prices.length} prices` : ''}${prospectus.length ? ', prospectus' : ''}` });
    say(`${c.name}: ${visited.length} pages, ${out.editions.length} event dates, ${out.orgs.length} sponsors/exhibitors/partners, ${out.signals.length} signals${prices.length ? `, ${prices.length} prices` : ''}${prospectus.length ? ', prospectus found' : ''}`);
  } catch (e) {
    rs.recordRun(c.company_key, 'web', { ok: false, error: e.message.split('\n')[0].slice(0, 160), pages: visited.length });
    say(`${c.name}: ${e.message.split('\n')[0].slice(0, 120)}`);
  } finally {
    await page.close().catch(() => {});
  }
}

// ---------------------------------------------------------------- website guessing (no LinkedIn pages)
// Pool companies without a known website wait for the LinkedIn About page (1 page each). Most events have a domain
// that is their name: try a few name-based domains and accept one only when the page title or site name contains the
// company's name. The About page's website, when read later, replaces the guess.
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

say(`started (pid ${process.pid})`);
let b = null;
for (;;) {
  let worked = 0;
  try {
    const [poolM, rs, x, policy] = await Promise.all([fresh('accounts/pool.js'), fresh('accounts/research.js'), fresh('accounts/extract.js'), fresh('control/policy.js')]);
    const cfg = poolM.config();
    const held = await policy.check('web', {}); // Hold, pause web/assets, or off the agenda
    if (held) {
      await sleep(5 * 60000);
      continue;
    }
    const cs = await fresh('company-store.js');
    const pool = await poolM.build();
    const byKey = new Map((await cs.allCompanies()).map((c) => [c.company_key, c]));
    const todo = pool.map((p) => byKey.get(p.company.company_key)).filter((c) => c?.website && !rs.fresh(c.company_key, 'web', cfg.collect.ttlDays.web) && !(rs.lastRun(c.company_key, 'web')?.ok === 0 && Date.now() - new Date(rs.lastRun(c.company_key, 'web').at).getTime() < 3 * 86400000));
    if (todo.length) {
      b ??= await chromium.launch({ channel: 'msedge', headless: true });
      const ctx = await b.newContext({ userAgent: UA });
      for (const c of todo.slice(0, 10)) {
        if (await policy.check('web', {})) break;
        await one(ctx, c, cfg, x, rs);
        worked++;
        await sleep(rand(3000, 8000));
      }
      await ctx.close().catch(() => {});
    } else {
      // nothing to read: guess websites for pool companies that have none yet (each company tried once)
      const tried = new Set(rs.db.prepare(`SELECT company_key FROM facts WHERE k = 'website_guess'`).all().map((x) => x.company_key));
      const noSite = pool.map((p) => byKey.get(p.company.company_key)).filter((c) => c && !c.website && !tried.has(c.company_key)).slice(0, 15);
      let found = 0;
      for (const c of noSite) {
        if (await policy.check('web', {})) break;
        const site = await guessSite(c);
        rs.save(c.company_key, 'web-guess', { facts: { website_guess: site ?? 'none' } });
        if (site) {
          cs.db.prepare('UPDATE companies SET website = ? WHERE company_key = ? AND (website IS NULL OR website = \'\')').run(site, c.company_key);
          found++;
          say(`${c.name}: website guessed ${site} (title matches)`);
        }
      }
      if (noSite.length) {
        say(`website guesses: ${found} of ${noSite.length} found`);
        worked += found;
      }
    }
  } catch (e) {
    say(`error: ${e.message.split('\n')[0]}`);
  }
  if (ONCE) break;
  if (!worked) {
    if (b) {
      await b.close().catch(() => {});
      b = null;
    }
    await sleep(30 * 60000); // nothing to read: look again in 30 minutes (new websites come from About pages)
  }
}
if (b) await b.close().catch(() => {});
process.exit(0);
