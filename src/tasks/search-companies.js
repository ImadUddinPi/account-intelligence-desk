// Events-industry company discovery on LinkedIn (config/company-searches.json -> data/companies.db).
//   1. search: runs pending company searches (term x location x filters, see src/company-plan.js), reading
//      the result cards page by page; stops paging early when a page adds little that is new and relevant
//   2. about: opens the About page of the best-scoring companies not yet read, for website, description,
//      specialties, size, HQ, founded
// Read-only: it never follows, messages, connects or reacts. Besides result pages, "Next" and "… see more" it
// only does what a person browsing does: hovers cards, peeks at a filter menu and closes it, scrolls back up,
// now and then opens a company from the results (reading its About tab while there) and goes back, and
// glances at a company's Posts tab.
// Pacing is uneven (reading time per card, scroll bursts, idle drifts, occasional long pauses, a feed visit
// before starting), the batch stops before a quiet window (config/pacing.json), the number of LinkedIn pages
// per day is capped (defaults.dailyPageBudget), and if LinkedIn shows a security check or limit page the
// batch stops and everything cools down for hours (nothing tries to get past it).
// args: { pending: true } | { names: [...] } | { max: 4, enrich: 10 } | { enrichOnly: true } | { searchOnly: true }
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const rand = (a, b) => a + Math.random() * (b - a);
const chance = (p) => Math.random() < p;
const pick = (a) => a[Math.floor(Math.random() * a.length)];
let cs, cp, cc, cfg, pace;
let capToday = null; // today's page cap for company searches (allowances; leaves the network checks their reserve)

class BudgetSpent extends Error {}
class Blocked extends Error {}
class Quiet extends Error {}
function budget() {
  if (cs.viewsToday() >= (capToday ?? cfg.defaults?.dailyPageBudget ?? 300)) throw new BudgetSpent('daily page budget used');
}
async function checkBlocked(page) {
  const why = await pace.blockedPage(page);
  if (why) throw new Blocked(why);
}
async function open(page, h, url) {
  budget();
  cs.countView();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await h.sleep(rand(3500, 7500));
  await checkBlocked(page);
}
// a click that navigates (Next, a company link, a tab): counted against the budget and checked like open()
async function clickTo(page, h, locator) {
  budget();
  cs.countView();
  await h.humanClick(page, locator);
  await h.sleep(rand(3000, 6500));
  await checkBlocked(page);
}

/** sometimes start like a person: the feed first, a short scroll, then off to search */
async function warmUp(page, h, log) {
  if (!chance(0.6)) return;
  await open(page, h, 'https://www.linkedin.com/feed/');
  for (let i = 0, n = Math.round(rand(1, 4)); i < n; i++) {
    await h.humanScroll(page, null, rand(400, 1100));
    await h.sleep(rand(2000, 7000));
  }
  log('  (looked at the feed first)');
}

/** browsing noise on a results page; returns true if it left and came back */
async function fidget(page, h, log) {
  const r = Math.random();
  const cards = page.locator('main [role="listitem"]');
  const n = await cards.count().catch(() => 0);
  if (r < 0.35 && n) {
    // hover over a few cards as if comparing them
    for (let i = 0, k = Math.round(rand(1, 3)); i < k; i++) {
      const box = await cards.nth(Math.floor(rand(0, n))).boundingBox().catch(() => null);
      if (box) await page.mouse.move(box.x + box.width * rand(0.2, 0.8), box.y + box.height * rand(0.3, 0.7), { steps: Math.round(rand(6, 16)) });
      await h.sleep(rand(800, 3500));
    }
  } else if (r < 0.47) {
    // open a filter menu, look, close it without changing anything
    const pill = page.getByRole('button', { name: /^Company size$/ }).first();
    if (await pill.count()) {
      await h.humanClick(page, pill);
      await h.sleep(rand(1500, 4500));
      await page.keyboard.press('Escape');
      await h.sleep(rand(500, 1500));
    }
  } else if (r < 0.62) {
    // back to the top, then down again
    await page.mouse.wheel(0, -Math.round(rand(1500, 3000)));
    await h.sleep(rand(1500, 4000));
    await h.humanScroll(page, null, rand(800, 1800));
  } else if (r < 0.74 && n) {
    // open one of the companies, read its About tab while there, come back to the results
    const card = cards.nth(Math.floor(rand(0, Math.min(n, 10))));
    const link = card.locator('a[href*="/company/"]').first();
    const href = (await link.getAttribute('href').catch(() => null))?.split('?')[0];
    if (!href) return false;
    await clickTo(page, h, link);
    await h.humanScroll(page, null, rand(300, 900));
    await h.sleep(rand(2500, 8000));
    const key = cs.canon(href)?.key;
    const aboutTab = page.locator('main a[href*="/about/"]').first();
    if (key && (await aboutTab.count())) {
      await clickTo(page, h, aboutTab);
      const a = await readAbout(page);
      if (!a.notFound && (a.website || a.description)) {
        cs.saveAbout(key, a);
        log(`  (opened ${a.name ?? href} from the results: ${a.website ?? 'no website'})`);
      }
      await h.sleep(rand(2500, 7000));
      await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
      await h.sleep(rand(1200, 3000));
    }
    await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await h.sleep(rand(2500, 5000));
    await checkBlocked(page);
    return true;
  } else {
    await drift(page, h);
  }
  return false;
}

async function drift(page, h) {
  const r = Math.random();
  if (r < 0.4) {
    const vp = page.viewportSize() ?? { width: 1200, height: 800 };
    await page.mouse.move(rand(100, vp.width - 100), rand(120, vp.height - 80), { steps: Math.round(rand(8, 20)) });
    await h.sleep(rand(1500, 5000));
  } else if (r < 0.7) {
    await page.mouse.wheel(0, -Math.round(rand(200, 600)));
    await h.sleep(rand(2000, 6000));
    await page.mouse.wheel(0, Math.round(rand(200, 600)));
  } else await h.sleep(rand(6000, 15000));
}

// ---------------------------------------------------------------- search results
async function readResults(page) {
  return page.evaluate(() => {
    const main = document.querySelector('main') ?? document.body;
    const total = (main.innerText.match(/(?:About\s+)?([\d,]+)\s+results?/i) ?? [])[1];
    const seen = new Set();
    const out = [];
    const SEL = 'a[href*="/company/"], a[href*="/showcase/"], a[href*="/school/"]';
    // one result card per [role=listitem]; its first company link is the result ("Page by X" links to the parent org)
    let pairs = [...main.querySelectorAll('[role="listitem"]')].map((card) => [card.querySelector(SEL), card]).filter(([a]) => a);
    if (!pairs.length) {
      // older layout: nearest ancestor that holds this company link but no other company
      pairs = [...main.querySelectorAll(SEL)].map((a) => {
        let card = a;
        for (let el = a.parentElement; el && el !== main; el = el.parentElement) {
          const ids = new Set([...el.querySelectorAll(SEL)].map((x) => x.href.split('?')[0].replace(/\/$/, '')));
          if (ids.size > 1) break;
          card = el;
        }
        return [a, card];
      });
    }
    for (const [a, card] of pairs) {
      const href = a.href.split('?')[0];
      const m = href.match(/linkedin\.com\/(company|showcase|school)\/([^/]+)\/?$/);
      if (!m || seen.has(m[2])) continue;
      const lines = (card.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean);
      if (!lines.length) continue;
      seen.add(m[2]);
      const name = (a.innerText.trim().split('\n')[0] || lines[0]).trim();
      // card lines (2026 layout): name, industry, location, Follow, snippet, "N followers" [, "Page by X"]
      // (older layout: name, "industry • location", followers, snippet)
      const fi = lines.findIndex((l) => /^(Follow|Following)$/i.test(l));
      const head = lines.slice(1, fi > 0 ? fi : 3).filter((l) => !/followers?$/i.test(l));
      const dot = head.find((l) => / • /.test(l));
      const fl = lines.find((l) => /^[\d.,]+\s*[KM]?\s*followers?$/i.test(l)) ?? '';
      const fm = fl.match(/([\d.,]+)\s*([KM]?)\s*followers?/i);
      const followers = fm ? Math.round(parseFloat(fm[1].replace(/,/g, '')) * ({ K: 1e3, M: 1e6 }[fm[2]?.toUpperCase()] ?? 1)) : null;
      const body = lines.slice(fi > 0 ? fi + 1 : 1).filter((l) => l !== fl && !head.includes(l) && !/^(Follow|Following|Message|Visit website|View page)$|^Page by |^\d+ jobs?$|connections? follows?|^Hiring/i.test(l));
      const tagline = body.sort((x, y) => y.length - x.length)[0] ?? null;
      out.push({
        url: href,
        name,
        industry: dot ? dot.split(' • ')[0].trim() : head[0] ?? null,
        location: dot ? dot.split(' • ').slice(1).join(', ').trim() : head[1] ?? null,
        followers,
        tagline: tagline ? tagline.replace(/^\.\.\.|\.\.\.$/g, '').trim() : null,
      });
    }
    const btns = [...document.querySelectorAll('button, [role=button], a')].map((b) => (b.innerText || b.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ')).filter((t) => t && t.length < 60);
    return { total: total ? Number(total.replace(/,/g, '')) : null, out, btns };
  });
}

async function runQuery(page, h, log, q, runId) {
  const r = { name: q.name, pages: 0, seen: 0, fresh: 0, relevant: 0, total: null, filterNote: null };
  const minScore = cfg.defaults?.enrichMinScore ?? 30;
  const low = cfg.defaults?.stopWhenPageAddsFewerRelevant ?? 2;
  await open(page, h, cp.searchUrl(q));
  await h.pause('read');
  for (let p = 1; p <= q.maxPages; p++) {
    // read down the page the way a person scans results
    for (let i = 0, n = Math.round(rand(2, 5)); i < n; i++) {
      await h.humanScroll(page, null, rand(300, 800));
      await h.sleep(rand(900, 3200));
    }
    const res = await readResults(page);
    if (p === 1) {
      r.total = res.total;
      if (q.geo !== 'Worldwide' && q.geoId && !res.btns.some((t) => t.toLowerCase().includes(q.geo.toLowerCase()))) r.filterNote = `location filter not shown as "${q.geo}"`;
    }
    if (!res.out.length) {
      if (p === 1) log(`  no results`);
      break;
    }
    r.pages = p;
    let pageRelevant = 0;
    for (const [i, c] of res.out.entries()) {
      const st = cs.saveHit(c, q.name, runId, p, i + 1);
      if (!st) continue;
      r.seen++;
      const score = cc.classify(c).score;
      if (score >= minScore) r.relevant++;
      if (st.isNew) {
        r.fresh++;
        if (score >= minScore) pageRelevant++;
      }
      await h.sleep(rand(250, 1100) + (c.tagline?.length ?? 0) * rand(4, 10)); // glance at each card
      if (chance(0.08)) await h.sleep(rand(3000, 9000)); // something caught the eye
    }
    log(`  page ${p}: ${res.out.length} companies, ${pageRelevant} new & relevant`);
    if (p >= q.maxPages || res.out.length < 8) break;
    if (pageRelevant < low && p >= 2) {
      log(`  stopping: page ${p} added fewer than ${low} new relevant companies`);
      break;
    }
    if (chance(0.45)) await fidget(page, h, log);
    if (chance(0.06)) {
      const ms = rand(60000, 180000); // distracted for a while
      log(`  (pause ${Math.round(ms / 1000)}s)`);
      await h.sleep(ms);
    }
    // if browsing noise left the results (a goBack that did not land), reopen the next page directly
    const onResults = /\/search\/results\/companies/.test(page.url());
    // next page: click "Next" like a person; fall back to the page parameter
    const next = page.locator('button[aria-label="Next"], button:has-text("Next")').first();
    if (onResults && (await next.count()) && (await next.isEnabled().catch(() => false))) {
      await next.scrollIntoViewIfNeeded().catch(() => {});
      await h.sleep(rand(600, 2400));
      if (chance(0.2)) await page.mouse.move(rand(200, 900), rand(200, 700), { steps: Math.round(rand(5, 12)) }); // hesitate
      await clickTo(page, h, next);
    } else {
      const u = new URL(cp.searchUrl(q));
      u.searchParams.set('page', String(p + 1));
      await open(page, h, u.toString());
    }
  }
  return r;
}

// ---------------------------------------------------------------- About page
export async function readAbout(page) {
  return page.evaluate(() => {
    const main = document.querySelector('main') ?? document.body;
    const lines = main.innerText.split('\n').map((s) => s.trim()).filter(Boolean);
    const LABELS = ['Website', 'Phone', 'Verified page', 'Industry', 'Company size', 'Headquarters', 'Type', 'Founded', 'Specialties', 'Locations'];
    const field = (label) => {
      // <dt>label</dt><dd>value</dd> (classic) or "label" line followed by its value line(s)
      const dt = [...main.querySelectorAll('dt, h3')].find((d) => d.innerText.trim() === label);
      if (dt) {
        let v = dt.nextElementSibling;
        const parts = [];
        while (v && (v.tagName === 'DD' || (dt.tagName !== 'DT' && !LABELS.includes(v.innerText.trim())))) {
          parts.push(v.innerText.trim());
          v = v.nextElementSibling;
          if (dt.tagName !== 'DT') break;
        }
        if (parts.join('').trim()) return parts.join('\n').trim();
      }
      const i = lines.indexOf(label);
      if (i < 0) return null;
      const vals = [];
      for (let j = i + 1; j < lines.length && !LABELS.includes(lines[j]) && vals.length < 3; j++) vals.push(lines[j]);
      return vals.join('\n') || null;
    };
    // website: the external link, unwrapping LinkedIn's redirect
    let website = null;
    for (const a of main.querySelectorAll('a[href]')) {
      let href = a.href;
      const red = href.match(/linkedin\.com\/redir\/redirect\/?\?url=([^&]+)/);
      if (red) href = decodeURIComponent(red[1]);
      if (/^https?:\/\//.test(href) && !/linkedin\.com|licdn\.com|bing\.com\/maps|google\.[^/]+\/maps|microsoft\.com/.test(href)) {
        website = href;
        break;
      }
    }
    const wf = field('Website');
    if (!website && wf && /\./.test(wf)) website = /^https?:/.test(wf) ? wf : 'https://' + wf.split('\n')[0];
    const ov = lines.indexOf('Overview');
    let description = null;
    if (ov >= 0) {
      const end = lines.findIndex((l, j) => j > ov && LABELS.includes(l));
      description = lines.slice(ov + 1, end > ov ? end : ov + 8).join('\n').replace(/…\s*see more$/i, '').trim() || null;
    }
    const sizeTxt = field('Company size');
    const emp = (sizeTxt ?? '').match(/([\d,]+)\s+(?:associated )?members|([\d,]+) on LinkedIn/i);
    const name = document.querySelector('h1')?.innerText.trim() || lines[0] || null;
    const top = lines.slice(0, 12);
    const fl = top.find((l) => /followers?/i.test(l)) ?? '';
    const fm = fl.match(/([\d.,]+)\s*([KM]?)\s*followers?/i);
    return {
      url: location.href.split('?')[0],
      name,
      website,
      description,
      industry: field('Industry'),
      size: sizeTxt ? sizeTxt.split('\n')[0] : null,
      employees_on_linkedin: emp ? Number((emp[1] ?? emp[2]).replace(/,/g, '')) : null,
      hq: field('Headquarters'),
      company_type: field('Type'),
      founded: field('Founded'),
      specialties: field('Specialties'),
      followers: fm ? Math.round(parseFloat(fm[1].replace(/,/g, '')) * ({ K: 1e3, M: 1e6 }[fm[2]?.toUpperCase()] ?? 1)) : null,
      notFound: /page (?:doesn’t|doesn't) exist|this page isn’t available|page not found/i.test(main.innerText.slice(0, 600)),
    };
  });
}

async function enrich(page, h, log, c) {
  if (chance(0.3)) {
    // the way a person gets there: the company's home page, a look, then the About tab
    await open(page, h, c.linkedin_url);
    await h.humanScroll(page, null, rand(250, 700));
    await h.sleep(rand(2000, 6000));
    const tab = page.locator('main a[href*="/about/"]').first();
    if (await tab.count()) await clickTo(page, h, tab);
    else await open(page, h, c.linkedin_url.replace(/\/?$/, '/about/'));
  } else await open(page, h, c.linkedin_url.replace(/\/?$/, '/about/'));
  // expand a truncated overview if there is a "see more"
  const more = page.locator('main button:has-text("see more"), main a:has-text("see more")').first();
  if ((await more.count()) && chance(0.8)) await h.humanClick(page, more).catch(() => {});
  await h.humanScroll(page, null, rand(300, 700));
  const a = await readAbout(page);
  if (a.notFound) {
    cs.enrichFailed(c.company_key, 'page not found');
    log(`  ? ${c.name}: page not found`);
    return;
  }
  // read time fits the length of what is on the page
  await h.sleep(Math.min(2500 + (a.description?.length ?? 0) * rand(6, 14), 14000) * rand(0.7, 1.2));
  cs.saveAbout(c.company_key, a);
  const after = cc.classify({ ...c, ...a, enriched_at: 'now' });
  log(`  ${after.score >= (cfg.campaign?.minScore ?? 45) ? '+' : '-'} ${a.name ?? c.name} | ${a.website ?? 'no website'} | ${a.industry ?? '?'} | ${after.type_label} ${after.audience} score ${after.score}`);
  if (chance(0.08)) {
    // curious about what they post: open the Posts tab, scroll a little
    const posts = page.locator('main a[href*="/posts/"]').first();
    if (await posts.count()) {
      await clickTo(page, h, posts);
      await h.humanScroll(page, null, rand(600, 1600));
      await h.sleep(rand(3000, 9000));
    }
  }
}

// ---------------------------------------------------------------- task
export default async ({ page, h, log, args = {} }) => {
  const startedAt = new Date().toISOString();
  const { owner } = await fresh('people-store.js');
  [cs, cp, cc, pace] = await Promise.all([fresh('company-store.js'), fresh('company-plan.js'), fresh('company-classify.js'), fresh('pacing.js')]);
  cfg = cp.loadConfig();
  try {
    capToday = await (await fresh('control/allowances.js')).pageCapFor('people');
  } catch {
    capToday = null;
  }
  const d = cfg.defaults ?? {};
  const runId = 'c' + new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const results = [];
  let enriched = 0;
  let stopped = null;

  let todo = cp.plan(cs.queryStats(), cfg);
  if (args.names) todo = todo.filter((q) => args.names.includes(q.name));
  else todo = todo.filter((q) => q.status === 'pending');
  todo = args.enrichOnly ? [] : todo.slice(0, args.max ?? d.queriesPerBatch ?? 4);

  // safe step: the one policy (hold, pause, quiet, budget, preempted by more urgent work such as a due invitation,
  // Stop). The batch returns with its progress stored; the conductor runs the urgent item and then re-queues it.
  const policy = await fresh('control/policy.js');
  const quiet = async () => {
    const why = await policy.check('companies', args);
    if (why) throw new Quiet(why);
  };
  const rethrow = (e) => e instanceof BudgetSpent || e instanceof Blocked || e instanceof Quiet;

  try {
    await quiet();
    await warmUp(page, h, log);
    for (const [i, q] of todo.entries()) {
      await quiet();
      // done once, by whichever login gets there: skipped when another has it now or finished it since this batch began
      if (!owner.lease(`search:${q.name}`) || cs.db.prepare('SELECT 1 FROM company_queries WHERE query = ? AND at >= ? AND error IS NULL').get(q.name, startedAt)) continue;
      log(`companies "${q.name}": ${q.q}${q.industry ? ` [${q.industry}]` : ''} · ${q.geo}`);
      let r;
      try {
        r = await runQuery(page, h, log, q, runId);
        log(`  seen ${r.seen}, new ${r.fresh}, relevant ${r.relevant}, pages ${r.pages}${r.total != null ? `, ~${r.total} results` : ''}${r.filterNote ? ` (${r.filterNote})` : ''}`);
      } catch (e) {
        if (rethrow(e)) throw e;
        r = { name: q.name, error: e.message.split('\n')[0] };
        log(`  failed: ${r.error}`);
      }
      results.push(r);
      cs.logQuery(r, runId);
      if (/closed|disconnected|ERR_NAME_NOT_RESOLVED|ERR_INTERNET/i.test(r.error ?? '')) {
        stopped = 'connection lost';
        break;
      }
      if (i < todo.length - 1) {
        const ms = chance(0.12) ? rand(120000, 360000) : rand(20000, 60000); // usually short, sometimes long
        log(`  break ${Math.round(ms / 1000)}s`);
        await h.sleep(ms);
      }
    }

    if (!stopped && !args.searchOnly && cfg.campaign?.enrich !== false) {
      const list = await cs.toEnrich(d.enrichMinScore ?? 30, args.enrich ?? d.enrichPerBatch ?? 10);
      if (list.length) {
        log(`about pages: ${list.length} companies`);
        if (todo.length) await h.sleep(rand(15000, 40000));
      }
      for (const c of list) {
        await quiet();
        if (cs.db.prepare('SELECT enriched_at FROM companies WHERE company_key = ?').get(c.company_key)?.enriched_at) continue; // read while browsing
        if (!owner.lease(`about:${c.company_key}`)) continue; // another login is reading it
        try {
          await enrich(page, h, log, c);
          enriched++;
        } catch (e) {
          if (rethrow(e)) throw e;
          const msg = e.message.split('\n')[0];
          log(`  about failed for ${c.name}: ${msg}`);
          if (/closed|disconnected|ERR_NAME_NOT_RESOLVED|ERR_INTERNET/i.test(msg)) {
            stopped = 'connection lost';
            break;
          }
          cs.enrichFailed(c.company_key, msg);
        }
        if (chance(0.15)) await drift(page, h);
        else if (chance(0.06)) await h.sleep(rand(90000, 240000));
        else await h.sleep(rand(6000, 22000));
      }
    }
  } catch (e) {
    if (e instanceof BudgetSpent) {
      stopped = 'budget';
      log(`daily page budget reached (${cs.viewsToday()} pages): stopping for today`);
    } else if (e instanceof Quiet) {
      stopped = 'quiet';
      log(`stopping: ${e.message}`);
    } else if (e instanceof Blocked) {
      stopped = 'blocked';
      const until = pace.startCooldown(e.message);
      log(`BLOCKED: ${e.message} — stopping all LinkedIn work until ${until.toLocaleString()}`);
    } else throw e;
  }

  const out = await cs.exportCompanies();
  return {
    summary: `${results.length} searches, ${enriched} about pages${stopped ? ` (stopped: ${stopped})` : ''} — store: ${out.count} companies (${out.tiers.target} target, ${out.tiers.secondary} secondary, ${out.tiers.review} review)`,
    results: stopped === 'connection lost' ? [...results, { error: 'disconnected' }] : results,
    file: out.file,
  };
};
