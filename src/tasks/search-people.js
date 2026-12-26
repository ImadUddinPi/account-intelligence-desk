// People at the events companies (config/people-searches.json -> data/people.db).
// For each relevant company not read yet (best score first) it opens the company's LinkedIn "People" tab:
//   - small companies: scrolls the whole list ("Show more results" a few times)
//   - bigger ones: the first screen, then the tab's own employee search with role words (director, head,
//     sponsorship, founder, sales, marketing, ...), more words the bigger the company
// Each visible card gives name, title line (headline), connection degree and the profile link; anonymous
// "LinkedIn Member" cards are only counted. If the company's About page was never read it is often read on the
// way (website etc.), the way a person would click About before People.
// Read-only by itself: never follows or messages; the only connects are the ones you queued with the explorer's
// Connect button (sent between companies by tasks/connect-people.js). Browsing noise as in the company search:
// sometimes the company home page first, card hovers, scrolling back up, the insights carousel, a glance at the
// company's Posts tab, idle drifts and the odd long pause; feed visit before starting. Same quiet windows, page
// budget (shared counter) and check/limit cooldown; data/pause.json stops it at the next company.
// args: { pending: true } | { companies: ['company/slug', ...] } | { max: 3 } | { ignoreQuiet: true }
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import { tx } from '../db.js';
import * as logins from '../logins.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const rand = (a, b) => a + Math.random() * (b - a);
const chance = (p) => Math.random() < p;
let cs, ps, pace, sc, pc, cfg, qt;
let capToday = null; // today's page cap for this kind (allowances: catch-up, stretch day, reserve for the network checks)
// which share of the monthly allowance the People-tab views go to ('people', or 'recheck' for cohort re-checks)
let share = 'people';

class Stop extends Error {}
class Blocked extends Error {}

export function loadPeopleConfig() {
  return JSON.parse(readFileSync(path.join(root, 'config', 'people-searches.json'), 'utf8'));
}
function budget() {
  if (cs.viewsToday() >= (capToday ?? cfg.dailyPageBudget ?? 260)) throw new Stop('budget');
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
async function clickTo(page, h, locator) {
  budget();
  cs.countView();
  await h.humanClick(page, locator);
  await h.sleep(rand(3000, 6500));
  await checkBlocked(page);
}

// ---------------------------------------------------------------- reading the People tab
export async function readPeople(page) {
  return page.evaluate(() => {
    const main = document.querySelector('main') ?? document.body;
    const text = main.innerText;
    const mm = text.match(/([\d,.]+)\s*([KM]?)\s+(?:associated )?members?\b/i) ?? text.match(/([\d,.]+)\s*([KM]?)\s+employees?\b/i);
    const members = mm ? Math.round(parseFloat(mm[1].replace(/,/g, '')) * ({ K: 1e3, M: 1e6 }[mm[2]?.toUpperCase()] ?? 1)) : null;
    const out = [];
    const seen = new Set();
    // profile slug of a link (".../in/x/opportunities/..." belongs to x)
    const slugOf = (h) => (h.match(/linkedin\.com\/in\/([^/?#]+)/) ?? [])[1] ?? null;
    for (const a of main.querySelectorAll('a[href*="/in/"]')) {
      const slug = slugOf(a.href);
      if (!slug || seen.has(slug)) continue;
      // the card: largest ancestor holding only this profile
      let card = a;
      for (let el = a.parentElement; el && el !== main; el = el.parentElement) {
        const ids = new Set([...el.querySelectorAll('a[href*="/in/"]')].map((x) => slugOf(x.href)));
        if (ids.size > 1) break;
        card = el;
      }
      // skip "people you may know"/"also viewed" asides outside the employee grid
      if (card.closest('aside')) continue;
      const lines = card.innerText.split('\n').map((s) => s.trim()).filter(Boolean);
      if (!lines.length) continue;
      seen.add(slug);
      // card lines (2026): name, "· 2nd" (People tab) or "name • 2nd" (search), title line, then
      // "X is a mutual connection" / "Based on your profile" (People tab) or location + "Current: …" (search)
      const DEG = /\s*[·•]\s*(1st|2nd|3rd\+?)\s*$/;
      const junk = /^(Connect|Follow|Following|Message|Pending|More|View .*profile|Send InMail|Unfollow|Remove|See open roles|Based on your profile|Provides services)$|^[·•]?\s*(1st|2nd|3rd\+?)$|degree connection|^Status is|^\d+(st|nd|rd|th)?$|^[·•]$|followers?$/i;
      // name: the line carrying "• 2nd" when it holds more than the degree (search), else the first line;
      // badges like "is hiring" are dropped
      const withDeg = lines.find((l) => DEG.test(l) && l.replace(DEG, '').trim());
      const nameLine = (withDeg ?? lines[0] ?? '').replace(DEG, '').replace(/\s+(is hiring|hiring|open to work|premium)$/i, '').trim();
      lines.splice(0, lines.indexOf(withDeg ?? lines[0]) + 1, nameLine);
      const degree = (card.innerText.match(/[·•]\s*(1st|2nd|3rd\+?)/) ?? [])[1] ?? null;
      const mutual = lines.find((l) => /mutual connection|is a mutual|worked at|went to|also follow/i.test(l)) ?? null;
      const current = (lines.find((l) => /^Current:/i.test(l)) ?? '').replace(/^Current:\s*/i, '') || null;
      const rest = lines.slice(1).filter((l) => !junk.test(l) && l !== mutual && !/^(Current|Past|Summary|Skills):/i.test(l) && !/^View\b/i.test(l));
      const headline = rest[0] ?? null;
      const loc = rest[1] && rest[1].length < 80 && !/\|/.test(rest[1]) && /,|area|region|city|kingdom|states|emirates|arabia/i.test(rest[1]) ? rest[1] : null;
      // LinkedIn member id (ACoA…): from the card's Message link, else anywhere in the card's markup; it makes the
      // "Message" button in the explorer open a new message to this person
      const msg = card.querySelector('a[href*="messaging/compose"]')?.href ?? '';
      const memberId = (msg.match(/recipient=(ACo[\w-]+)/) ?? card.outerHTML.match(/fsd_profile(?:%3A|:)(ACo[\w-]+)/) ?? [])[1] ?? null;
      out.push({ url: `https://www.linkedin.com/in/${slug}/`, name: nameLine || null, headline, location: loc, degree, mutual, current, memberId });
    }
    const hidden = (text.match(/^LinkedIn Member$/gm) ?? []).length;
    // the title line under each "LinkedIn Member" card (which roles are hidden)
    const tl = text.split('\n').map((s) => s.trim()).filter(Boolean);
    const hiddenHeads = [];
    tl.forEach((l, i) => {
      if (l !== 'LinkedIn Member') return;
      const nx = tl.slice(i + 1, i + 4).find((x) => !/^[·•]?\s*(1st|2nd|3rd\+?)$|^(Connect|Follow|Message|LinkedIn Member)$|mutual connection/i.test(x));
      hiddenHeads.push(nx && nx.length < 220 ? nx : null);
    });
    const more = [...main.querySelectorAll('button')].some((b) => /show more results/i.test(b.innerText));
    const notFound = /page (?:doesn’t|doesn't) exist|this page isn’t available|page not found/i.test(text.slice(0, 600));
    return { members, out, hidden, hiddenHeads, more, notFound };
  });
}

// cards are only collected while reading; once the company is done, the best few are saved (keep())
function saveAll(res, c, keyword, r) {
  for (const p of res.out) {
    if (!p.url || r.keys.has(p.url)) continue;
    r.keys.add(p.url);
    r.cands.push({ p, keyword, order: ++r.rank });
  }
  r.hidden = Math.max(r.hidden, res.hidden);
  if (!keyword && (res.hiddenHeads?.length ?? 0) > (r.hiddenHeads?.length ?? 0)) r.hiddenHeads = res.hiddenHeads;
}

/** visibility snapshot of a company read (network-visibility capture; no extra pages) */
function visObs(r, runKind) {
  const deg = { '1st': 0, '2nd': 0, '3rd': 0, '3rd+': 0, unknown: 0 };
  for (const x of r.cands) deg[x.p.degree in deg ? x.p.degree : 'unknown']++;
  return { run_kind: runKind, method: r.keywords.length ? 'people-tab+keyword' : 'people-tab', depth: r.depth ?? 0, members: r.members, seen: r.keys.size, hidden: r.hidden, deg, hiddenHeads: (r.hiddenHeads ?? []).filter(Boolean) };
}

/** rank everyone seen at the company for outreach and save only the best (config maxPerCompany, default 5) */
function keep(c, r) {
  const ranked = r.cands
    .map((x) => ({ ...x, cl: pc.classifyPerson(x.p, c) }))
    .filter((x) => x.cl.score >= (cfg.minPersonScore ?? 20))
    .sort((a, b) => pc.FIT_ORDER.indexOf(a.cl.fit) - pc.FIT_ORDER.indexOf(b.cl.fit) || b.cl.score - a.cl.score)
    .slice(0, c.focusPass ? Math.max(cfg.focus?.maxPerCompany ?? 15, cfg.maxPerCompany ?? 5) : cfg.maxPerCompany ?? 5);
  r.saved = [];
  tx(ps.db, () => {
    for (const x of ranked) {
      const st = ps.savePerson(x.p, c.company_key, x.keyword ? 'keyword' : 'people-tab', x.keyword, x.order);
      if (!st) continue;
      if (st.isNew) r.fresh++;
      r.saved.push(`${x.p.name} (${x.cl.fit}, ${x.cl.title || x.p.headline})`);
    }
  });
}
const hasDecisionMaker = (c, r) => r.cands.some((x) => pc.classifyPerson(x.p, c).fit === 'Decision-maker');
const SLOT_FIT = { DM: 'Decision-maker', CH: 'Champion' };
const hasSlot = (c, r, k) => r.cands.some((x) => pc.classifyPerson(x.p, c).fit === SLOT_FIT[k]);

/** read down the list like a person scanning faces and titles */
async function scan(page, h, c, keyword, r, maxMore) {
  let res = await readPeople(page);
  if (res.members && !keyword) r.members = res.members;
  // the People tab loads more people as you scroll: keep scrolling (in uneven bursts, glancing at each new
  // card) until nothing new appears; maxMore = extra scroll rounds after the first screen
  let glanced = 0;
  let still = 0;
  for (let round = 0; round <= 2 + maxMore * 3 && still < 2; round++) {
    if (!keyword) r.depth = (r.depth ?? 0) + 1;
    await h.humanScroll(page, null, rand(450, 950));
    await h.sleep(rand(1200, 3200));
    const before = r.keys.size;
    res = await readPeople(page);
    saveAll(res, c, keyword, r);
    for (const p of res.out.slice(glanced)) {
      await h.sleep(rand(200, 900) + (p.headline?.length ?? 0) * rand(5, 12)); // glance at each title
      if (chance(0.05)) await h.sleep(rand(3000, 8000));
    }
    glanced = res.out.length;
    still = r.keys.size === before ? still + 1 : 0;
    if (round >= 2 && !maxMore) break;
    if (r.keys.size >= (cfg.scanUpTo ?? 24)) break; // enough to pick the best few from
  }
  for (let k = 0; k < maxMore && res.more; k++) {
    const btn = page.locator('main button:has-text("Show more results")').first();
    if (!(await btn.count())) break;
    await btn.scrollIntoViewIfNeeded().catch(() => {});
    await h.sleep(rand(800, 2500));
    budget();
    cs.countView();
    await h.humanClick(page, btn);
    await h.sleep(rand(2500, 5000));
    await checkBlocked(page);
    await h.humanScroll(page, null, rand(500, 1100));
    const before = r.keys.size;
    res = await readPeople(page);
    saveAll(res, c, keyword, r);
    for (let i = 0; i < r.keys.size - before; i++) await h.sleep(rand(250, 1000));
    if (r.keys.size === before) break;
  }
  r.pages++;
}

async function fidget(page, h) {
  const x = Math.random();
  const cards = page.locator('main a[href*="/in/"]');
  const n = await cards.count().catch(() => 0);
  if (x < 0.35 && n) {
    for (let i = 0, k = Math.round(rand(1, 3)); i < k; i++) {
      const box = await cards.nth(Math.floor(rand(0, n))).boundingBox().catch(() => null);
      if (box) await page.mouse.move(box.x + box.width * rand(0.2, 0.8), box.y + box.height * rand(0.3, 0.7), { steps: Math.round(rand(6, 16)) });
      await h.sleep(rand(900, 3500));
    }
  } else if (x < 0.55) {
    await page.mouse.wheel(0, -Math.round(rand(1500, 3500)));
    await h.sleep(rand(1500, 4000));
    await h.humanScroll(page, null, rand(600, 1500));
  } else if (x < 0.68) {
    // flick through the "where they live / what they do" insights, if shown
    const next = page.locator('main button[aria-label*="Next"]').first();
    if (await next.count()) {
      await page.mouse.wheel(0, -Math.round(rand(2000, 4000)));
      await h.sleep(rand(1000, 2500));
      await h.humanClick(page, next).catch(() => {});
      await h.sleep(rand(2000, 5000));
    }
  } else if (x < 0.76) {
    // a look at what the company posts, then back
    const posts = page.locator('main a[href*="/posts/"]').first();
    if (await posts.count()) {
      await clickTo(page, h, posts);
      await h.humanScroll(page, null, rand(500, 1400));
      await h.sleep(rand(3000, 9000));
      await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
      await h.sleep(rand(2500, 5000));
      await checkBlocked(page);
    }
  } else {
    const r = Math.random();
    if (r < 0.4) {
      const vp = page.viewportSize() ?? { width: 1200, height: 800 };
      await page.mouse.move(rand(100, vp.width - 100), rand(120, vp.height - 80), { steps: Math.round(rand(8, 20)) });
      await h.sleep(rand(1500, 5000));
    } else await h.sleep(rand(5000, 14000));
  }
}

async function searchKeyword(page, h, c, kw, r) {
  // the tab's "Search associated members" box opens LinkedIn people search filtered to this company; for the
  // next word, go back to the People tab first (where that box is)
  if (!/\/company\/[^/]+\/people/.test(page.url())) {
    await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await h.sleep(rand(2500, 5000));
    if (!/\/company\/[^/]+\/people/.test(page.url())) await open(page, h, c.linkedin_url.replace(/\/?$/, '/people/'));
    await checkBlocked(page);
  }
  const box = page.locator('input[placeholder*="associated members"], input[aria-label*="associated members"], main input[placeholder*="employees"]').first();
  if (!(await box.count())) return 0;
  {
    await page.mouse.wheel(0, -Math.round(rand(3000, 6000)));
    await h.sleep(rand(1200, 3000));
    budget();
    cs.countView();
    await h.humanType(page, box, kw);
    await h.sleep(rand(300, 1200));
    await page.keyboard.press('Enter');
    qt.record(share, 'people_search', c.company_key);
    await h.sleep(rand(3500, 6500));
    await checkBlocked(page);
  }
  const before = r.keys.size;
  await scan(page, h, c, kw, r, cfg.maxShowMoreKeyword ?? 1);
  r.keywords.push(kw);
  return r.keys.size - before;
}

async function visit(page, h, log, c) {
  const r = { members: null, hidden: 0, keys: new Set(), cands: [], saved: [], fresh: 0, keywords: [], pages: 0, rank: 0 };
  const home = c.linkedin_url.replace(/\/?$/, '/');
  const needAbout = !c.enriched_at && chance(cfg.readAboutIfMissing ?? 0.6);
  // how a person gets there: sometimes the company page first, About when curious, then People
  if (chance(0.4) || needAbout) {
    if (needAbout && chance(0.5)) await open(page, h, home + 'about/');
    else {
      await open(page, h, home);
      await h.humanScroll(page, null, rand(250, 800));
      await h.sleep(rand(2000, 6000));
      if (needAbout) {
        const tab = page.locator('main a[href*="/about/"]').first();
        if (await tab.count()) await clickTo(page, h, tab);
        else await open(page, h, home + 'about/');
      }
    }
    if (needAbout) {
      const a = await sc.readAbout(page);
      if (a.notFound) throw Object.assign(new Error('company page not found'), { soft: true });
      if (a.website || a.description) cs.saveAbout(c.company_key, a);
      await h.sleep(Math.min(2500 + (a.description?.length ?? 0) * rand(5, 12), 12000) * rand(0.7, 1.2));
      log(`  about: ${a.website ?? 'no website'} · ${a.size ?? '?'}`);
    }
    const tab = page.locator('main a[href*="/people/"]').first();
    if (await tab.count()) await clickTo(page, h, tab);
    else await open(page, h, home + 'people/');
  } else {
    await open(page, h, home + 'people/');
  }
  if (!/\/people\/?/.test(page.url())) throw Object.assign(new Error('no people tab (' + page.url().split('?')[0] + ')'), { soft: true });
  qt.record(share, 'people_tab', c.company_key);
  await h.pause('read');
  const first = await readPeople(page);
  if (first.notFound) throw Object.assign(new Error('company page not found'), { soft: true });

  const members = first.members ?? c.employees_on_linkedin ?? null;
  const small = members == null ? first.out.length < 12 : members <= (cfg.readAllUpTo ?? 36);
  await scan(page, h, c, null, r, small ? cfg.maxShowMore ?? 3 : 0);
  if (members != null && !c.employees_on_linkedin) cs.db.prepare('UPDATE companies SET employees_on_linkedin = coalesce(employees_on_linkedin, ?) WHERE company_key = ?').run(members, c.company_key);

  // bigger companies, only when no decision-maker was among the people seen: the employee search with a
  // role word (it opens LinkedIn people search, which counts towards the monthly people-search limit)
  const band = small ? 'small' : (members ?? 0) <= 200 ? 'mid' : 'large';
  const nKw = cfg.keywordsBySize?.[band] ?? 0;
  if (c.focusPass) {
    // Focus account (Phase D): role words aimed at each slot still empty — decision-maker, then champion — and stop
    // as soon as someone for that slot shows up. Small companies whose whole tab was read need no search.
    const F = cfg.focus ?? {};
    const readAll = members != null && r.keys.size + r.hidden >= members; // everyone on the tab was seen
    for (const k of c.focusPass.missing) {
      if (hasSlot(c, r, k) || readAll) continue;
      const words = F.slotKeywords?.[k] ?? [];
      const pick = [words[0], ...words.slice(1).sort(() => Math.random() - 0.5)].filter(Boolean).slice(0, F.keywordsPerSlot ?? 2);
      for (const kw of pick) {
        if (chance(0.3)) await fidget(page, h);
        const added = await searchKeyword(page, h, c, kw, r);
        const got = hasSlot(c, r, k);
        log(`    ${k} “${kw}”: +${added}${got ? ' — found' : ''}`);
        if (got) break;
        await h.sleep(rand(4000, 15000));
      }
    }
    // people named in the research (config/named-targets.json): one search by name each, inside this company's People tab
    for (const t of c.focusPass.named ?? []) {
      if (chance(0.3)) await fidget(page, h);
      const before = r.cands.length;
      const added = await searchKeyword(page, h, c, t.name, r);
      const last = t.name.toLowerCase().split(' ').pop();
      const found = r.cands.some((x) => String(x.p.name ?? '').toLowerCase().includes(last));
      log(`    named “${t.name}” (${t.role}): +${added}${found ? ' — found' : ' — not on LinkedIn here'}`);
      try {
        (await fresh('accounts/store.js')).event(c.company_key, 'named-search', `${t.name}${found ? ' (found)' : ' (not found)'}`);
      } catch {}
      await h.sleep(rand(4000, 15000));
    }
    r.slotsFound = ['DM', 'CH'].filter((k) => hasSlot(c, r, k));
  } else if (nKw && !hasDecisionMaker(c, r)) {
    const kws = [...(cfg.keywords ?? [])];
    for (const kw of [kws[0], ...kws.slice(1).sort(() => Math.random() - 0.5)].slice(0, nKw)) {
      if (chance(0.4)) await fidget(page, h);
      const added = await searchKeyword(page, h, c, kw, r);
      log(`    “${kw}”: +${added}`);
      if (hasDecisionMaker(c, r)) break;
      await h.sleep(rand(4000, 15000));
    }
  } else if (chance(0.45)) await fidget(page, h);
  keep(c, r);
  return { ...r, visible: r.keys.size, band };
}

// ---------------------------------------------------------------- task
export default async ({ page, h, log, args = {} }) => {
  [cs, ps, pace, sc, pc, qt] = await Promise.all([fresh('company-store.js'), fresh('people-store.js'), fresh('pacing.js'), fresh('tasks/search-companies.js'), fresh('people-classify.js'), fresh('quota.js')]);
  cfg = loadPeopleConfig();
  try {
    capToday = await (await fresh('control/allowances.js')).pageCapFor('people');
  } catch {
    capToday = null;
  }
  share = 'people';
  const per = Array.isArray(cfg.companiesPerBatch) ? Math.round(rand(...cfg.companiesPerBatch)) : cfg.companiesPerBatch ?? 6;
  let todo;
  if (args.companies) {
    todo = await cs.companiesFor(args.companies);
  } else todo = await ps.toVisit(cfg, args.max ?? per, logins.must());
  const work = await fresh('logins/work.js');
  if (!todo.length) return { summary: 'no companies left to read', results: [] };

  // safe step: the one policy (hold, pause, limits, quiet, budget, preempted by more urgent work, Stop)
  const policy = await fresh('control/policy.js');
  const check = async () => {
    const why = await policy.check('people', args);
    if (why) throw new Stop(why);
  };
  const results = [];
  let stopped = null;
  try {
    await check();
    if (chance(0.6)) {
      await open(page, h, 'https://www.linkedin.com/feed/');
      for (let i = 0, n = Math.round(rand(1, 4)); i < n; i++) {
        await h.humanScroll(page, null, rand(400, 1100));
        await h.sleep(rand(2000, 7000));
      }
      log('  (looked at the feed first)');
    }
    for (const [i, c] of todo.entries()) {
      await check();
      // the login that works the company reads its People tab; one that nobody works yet is given out here
      if (!args.companies && (await work.assign(c.company_key, logins.must())) !== logins.must()) continue;
      log(`people "${c.name}" (${c.focusPass ? `Focus #${c.focusPass.rank}${c.focusPass.revisit ? ` revisit for ${c.focusPass.missing.join('+')}` : ''}` : `${c.tier}, score ${c.score}`})`);
      let r;
      try {
        r = await visit(page, h, log, c);
        ps.logRun(c.company_key, r);
        if (c.focusPass) {
          try {
            const as = await fresh('accounts/store.js');
            const m = as.get(c.company_key);
            as.update(c.company_key, { people_pass_at: new Date().toISOString(), people_passes: (m?.people_passes ?? 0) + 1, __quiet: true });
            const n = (m?.people_passes ?? 0) + 1;
            as.event(c.company_key, 'people', `Focus people pass ${n}: looked for ${c.focusPass.missing.join(' + ') || 'more people'}; seen ${r.keys.size}, kept ${r.saved.length}${r.slotsFound?.length ? `, found ${r.slotsFound.join(' + ')}` : ''}${r.keywords.length ? ` (searched ${r.keywords.join(', ')})` : ''}`);
          } catch (e) {
            log(`  (focus pass record: ${e.message.split('\n')[0]})`);
          }
        }
        try {
          ps.logVisObs(c.company_key, visObs(r, 'people-search'));
          ps.saveSeen(r.cands.map((x) => x.p), c.company_key);
        } catch (e) {
          log(`  (visibility capture: ${e.message.split('\n')[0]})`);
        }
        log(`  people seen ${r.visible}, kept ${r.saved.length} (new ${r.fresh}), hidden ${r.hidden}, members ${r.members ?? '?'}${r.keywords.length ? `, searched ${r.keywords.join('/')}` : ''}`);
        for (const s of r.saved) log(`    + ${s}`);
        results.push({ company: c.company_key, visible: r.visible, fresh: r.fresh });
      } catch (e) {
        if (e instanceof Stop || e instanceof Blocked) throw e;
        const msg = e.message.split('\n')[0];
        ps.logRun(c.company_key, { error: msg });
        log(`  failed: ${msg}`);
        results.push({ company: c.company_key, error: msg });
        if (/closed|disconnected|ERR_NAME_NOT_RESOLVED|ERR_INTERNET/i.test(msg)) {
          stopped = 'connection lost';
          break;
        }
      }
      // queued invitations for someone whose card is on this People tab go out here (no extra page view), under the
      // same invitation rules; all others are separate invite items the conductor runs (this batch yields to them)
      try {
        if (r && (await ps.connectQueued(1)).length) await (await fresh('tasks/connect-people.js')).sendInPlace(page, h, log, c.company_key);
      } catch (e) {
        log(`  connect: ${e.message.split('\n')[0]}`);
      }
      if (i < todo.length - 1) {
        const ms = chance(0.1) ? rand(120000, 330000) : rand(20000, 65000);
        log(`  break ${Math.round(ms / 1000)}s`);
        await h.sleep(ms);
      }
    }
  } catch (e) {
    if (e instanceof Stop) {
      stopped = e.message;
      log(e.message === 'budget' ? `daily page budget reached (${cs.viewsToday()} pages): stopping for today` : `stopping: ${e.message}`);
    } else if (e instanceof Blocked && /commercial use limit|monthly limit|reached the (?:monthly )?limit/i.test(e.message)) {
      stopped = 'blocked';
      const until = pace.startPeopleLimit(e.message);
      log(`BLOCKED: ${e.message} — people search waits until ${until.toLocaleString()} (other work continues after a cooldown)`);
      pace.startCooldown(e.message);
    } else if (e instanceof Blocked) {
      stopped = 'blocked';
      const until = pace.startCooldown(e.message);
      log(`BLOCKED: ${e.message} — stopping all LinkedIn work until ${until.toLocaleString()}`);
    } else throw e;
  }
  await ps.prune(cfg.maxPerCompany ?? 5);
  const out = await ps.exportPeople();
  const pr = ps.progress();
  return {
    summary: `${results.length} companies${stopped ? ` (stopped: ${stopped})` : ''} — store: ${out.count} people from ${pr.companiesRead} companies`,
    results: stopped === 'connection lost' ? [...results, { error: 'disconnected' }] : results,
    file: out.file,
  };
};
