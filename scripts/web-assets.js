// Account research, website lane (docs/design/account-coverage.md §3, account-assets-spec.md §5): reads pool
// companies' own websites in a separate headless Edge — never the LinkedIn session, so it costs nothing on LinkedIn
// and runs alongside everything else. Per site: the home page plus up to pagesPerSite pages about events, dates,
// sponsors, exhibitors and the prospectus. Finds event dates and names, urgency phrases, sponsor and exhibitor
// names (logo alt text and outbound links), package prices and the prospectus link. Polite: robots.txt, a few pages,
// pauses between pages. Respects Hold / pause kind 'web' or 'assets' (control/policy.js).
// Started by the conductor (src/control/lanes.js) when there are companies to read, and exits when the list in
// data/web-assets.todo.json is done. Lock data/web-assets.lock, log data/control.log ("web:" lines).
import { chromium } from 'playwright-core';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../src/settings.js';
import { NO_READER, reader } from '../src/machine.js';
import { codeStamp } from '../src/stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const Q = await import(pathToFileURL(path.join(root, 'src', 'control', 'queue.js')).href);
const say = (s) => Q.log(`web: ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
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

// ---------------------------------------------------------------- main: read the list the control process wrote, then exit
// (the control process picks the companies, src/accounts/weblane.js due(), and starts this only when there is something to read)
say(`started (pid ${process.pid})`);
let b = null;
try {
  const todoFile = path.join(root, 'data', 'web-assets.todo.json');
  const todo = existsSync(todoFile) ? JSON.parse(readFileSync(todoFile, 'utf8')) : [];
  const [poolM, rs, x, policy] = await Promise.all([fresh('accounts/pool.js'), fresh('accounts/research.js'), fresh('accounts/extract.js'), fresh('control/policy.js')]);
  const cfg = poolM.config();
  if (todo.length && !(await policy.check('web', {}))) {
    if (!reader()) throw new Error(NO_READER);
    b = await chromium.launch(reader());
    const ctx = await b.newContext({ userAgent: UA });
    // images, media and fonts are never read (image alt text is in the HTML and stays readable)
    await ctx.route('**/*', (r) => (['image', 'media', 'font'].includes(r.request().resourceType()) ? r.abort() : r.continue()));
    for (const c of todo) {
      if (await policy.check('web', {})) break;
      await one(ctx, c, cfg, x, rs);
      await sleep(rand(3000, 8000));
    }
    await ctx.close().catch(() => {});
  }
} catch (e) {
  say(`error: ${e.message.split('\n')[0]}`);
}
if (b) await b.close().catch(() => {});
const peakMB = Math.round(process.memoryUsage().rss / 1048576);
Q.kvSet('lanePeak', JSON.stringify({ mb: peakMB, at: new Date().toISOString() }));
say(`done (resident ${peakMB} MB)`);
process.exit(0);
