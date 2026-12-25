// Account research, LinkedIn lane (docs/design/account-coverage.md §3, account-assets-spec.md §5).
// For the next few pool companies whose research is stale: the About page (only if never read), the Posts tab and
// the Jobs tab. Read-only: scrolls and reads; expands nothing, clicks nothing but tabs. Findings go to
// data/accounts.db (src/accounts/research.js) as signals, events, organisations, jobs and facts.
// Runs as conductor kind 'assets' (taking turns with people/company batches); stops at a safe step (between
// companies and between tabs) when the policy says so: hold, quiet, budget, or something more urgent is due.
//   args: { companies?: ['company/x'], force?: true (read these companies again even when recently read), max?: 5, ignoreQuiet? }
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { browser, Stop, rand, chance } from '../net-browse.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const CARD = 'div[role="listitem"][componentkey^="update-card"]';

/** pool companies whose LinkedIn research is due, best first */
export async function due(max = 1000) {
  const [poolM, rs] = await Promise.all([fresh('accounts/pool.js'), fresh('accounts/research.js')]);
  const cfg = poolM.config().collect;
  const pool = await poolM.build();
  // team-approved accounts first (the top 10 get the deepest reading), then Focus, then Watch, then the pool order
  const store = await fresh('accounts/store.js');
  const tiers = store.all();
  const ttl = ttlFor(cfg, (k) => tiers.get(k)?.decision === 'approved');
  const t = (c) => (tiers.get(c.company_key)?.decision === 'approved' ? -1 : ({ focus: 0, watch: 1 }[tiers.get(c.company_key)?.tier] ?? 2));
  pool.sort((a, b) => t(a.company) - t(b.company));
  return pool
    .filter(({ company: c }) => (!c.enriched_at && !rs.fresh(c.company_key, 'li-about', ttl(c.company_key)['li-about'])) || !rs.fresh(c.company_key, 'li-posts', ttl(c.company_key)['li-posts']) || !rs.fresh(c.company_key, 'li-jobs', ttl(c.company_key)['li-jobs']))
    .slice(0, max);
}

/** freshness windows per company: approved accounts use the shorter `approvedTtlDays` where set */
function ttlFor(cfg, isApproved) {
  return (key) => (isApproved(key) ? { ...cfg.ttlDays, ...(cfg.approvedTtlDays ?? {}) } : cfg.ttlDays);
}

const tabGone = (e) => /Target page, context or browser has been closed|Target closed|has been closed/i.test(String(e?.message ?? ''));

async function readPosts(page) {
  return page.evaluate((CARD) => [...document.querySelectorAll(CARD)].map((el) => {
    const lines = el.innerText.split('\n').map((s) => s.trim()).filter(Boolean);
    const age = lines.map((l) => l.match(/^(\d+\s?(?:m|h|d|w|mo|yr))\b/)?.[1]).find(Boolean) ?? null;
    const text = [...el.querySelectorAll('[data-testid="expandable-text-box"]')].map((b) => b.innerText.replace(/…\s*more\s*$/i, '').trim()).join('\n\n');
    const all = el.innerText;
    const num = (re) => Number((all.match(re)?.[1] ?? '').replace(/,/g, '')) || null;
    const mentions = [...el.querySelectorAll('[data-testid="expandable-text-box"] a[href*="/company/"]')].map((a) => ({ href: a.href.split('?')[0], name: a.innerText.trim() }));
    return { key: el.getAttribute('componentkey'), age: age?.replace(/\s/g, ''), text, reactions: num(/([\d,]+)\s+reactions?/i), comments: num(/([\d,]+)\s+comments?/i), mentions };
  }), CARD);
}

export default async ({ page, h, log, args = {} }) => {
  const [cs, sc, rs, x, poolM, pc] = await Promise.all([fresh('company-store.js'), fresh('tasks/search-companies.js'), fresh('accounts/research.js'), fresh('accounts/extract.js'), fresh('accounts/pool.js'), fresh('people-classify.js')]);
  const cfg = poolM.config();
  const tiersNow = (await fresh('accounts/store.js')).all();
  const ttlOf = ttlFor(cfg.collect, (k) => tiersNow.get(k)?.decision === 'approved');
  const b = await browser('assets');
  // only the companies about to be visited are loaded here (the rows due() returns already carry them)
  const todo = args.companies ? await cs.companiesFor(args.companies) : (await due(args.max ?? cfg.collect.perRun)).map((p) => p.company);
  if (!todo.length) return { summary: 'assets: nothing due' };
  const { owner } = await fresh('people-store.js');
  const isFresh = (key, what) => !(args.force && args.companies) && rs.fresh(key, what, ttlOf(key)[what]);
  const done = [];
  let stopped = null;
  try {
    await b.check(args);
    if (await b.feedFirst(page, h, 0.35)) log('  (looked at the feed first)');
    for (const [i, c] of todo.entries()) {
      await b.check(args);
      if (!owner.lease(`assets:${c.company_key}`) || ['li-about', 'li-posts', 'li-jobs'].every((w) => isFresh(c.company_key, w))) continue; // another login is reading it, or just did
      log(`assets "${c.name}"`);
      const home = c.linkedin_url.replace(/\/?$/, '/');
      const res = { posts: 0, signals: 0, editions: 0, jobs: 0 };

      // About (website, size, description) — only when never read
      if ((!c.enriched_at || args.force) && !isFresh(c.company_key, 'li-about')) {
        try {
          await b.open(page, h, home + 'about/', 'other', 'company_about', c.company_key);
          const a = await sc.readAbout(page);
          if (a.website || a.description) cs.saveAbout(c.company_key, a);
          await h.sleep(Math.min(2500 + (a.description?.length ?? 0) * rand(4, 10), 11000));
          rs.recordRun(c.company_key, 'li-about', { pages: 1, summary: a.website ?? 'no website' });
          log(`  about: ${a.website ?? 'no website'} · ${a.size ?? '?'}`);
        } catch (e) {
          if (e instanceof Stop || /BLOCKED|Blocked/.test(e.constructor?.name ?? '')) throw e;
          if (tabGone(e)) throw new Error('our LinkedIn tab was closed: stopping this batch; the next one opens a fresh tab');
          rs.recordRun(c.company_key, 'li-about', { ok: false, error: e.message.split('\n')[0] });
        }
        await b.check(args);
        await h.sleep(rand(3000, 9000));
      }

      // Posts: urgency, events and dates, mentioned organisations, cadence
      if (!isFresh(c.company_key, 'li-posts')) {
        try {
          await b.open(page, h, home + 'posts/?feedView=all', 'other', 'company_posts', c.company_key);
          const header = x.headerFacts(await page.locator('main').innerText().catch(() => ''));
          const seen = new Map();
          let stale = 0;
          for (let round = 0; round < 8 && seen.size < cfg.collect.postsMax && stale < 2; round++) {
            const before = seen.size;
            for (const p of await readPosts(page)) if (p.key && !seen.has(p.key)) seen.set(p.key, p);
            stale = seen.size === before ? stale + 1 : 0;
            const oldest = [...seen.values()].map((p) => x.ageToDate(p.age)).filter(Boolean).sort()[0];
            if (oldest && Date.now() - new Date(oldest).getTime() > cfg.collect.postsMaxAgeDays * 86400000) break;
            for (let k = 0, n = Math.round(rand(1, 3)); k < n; k++) {
              await h.humanScroll(page, null, rand(500, 1100));
              await h.sleep(rand(1200, 3200));
            }
            if (chance(0.2)) await h.pause('read');
          }
          const posts = [...seen.values()];
          if (!posts.length && !header.followers && !header.employeesRange) throw new Error('posts page showed nothing readable');
          const out = { signals: [], editions: [], orgs: [], facts: {} };
          for (const p of posts) {
            const at = x.ageToDate(p.age);
            for (const s of x.phraseSignals(p.text, cfg)) out.signals.push({ ...s, at });
            for (const d of x.datesIn(p.text, new Date())) {
              const name = x.eventNames(d.evidence)[0] ?? x.eventNames(p.text)[0] ?? null;
              if (name) out.editions.push({ slug: x.slugOf(name, d.date), name, starts_on: d.date, precision: d.precision });
            }
            for (const m of p.mentions) {
              const k = cs.canon(m.href)?.key;
              if (!k || k === c.company_key) continue;
              const role = /sponsor/i.test(p.text) ? 'sponsor' : /exhibit/i.test(p.text) ? 'exhibitor' : /partner/i.test(p.text) ? 'partner' : 'mentioned';
              out.orgs.push({ org_key: k, org_name: m.name, role, url: m.href });
            }
          }
          const dated = posts.map((p) => x.ageToDate(p.age)).filter(Boolean).sort();
          const span = dated.length > 1 ? (new Date(dated.at(-1)) - new Date(dated[0])) / (7 * 86400000) : null;
          out.facts = {
            followers: header.followers, employeesRange: header.employeesRange, posts_read: posts.length, last_post_at: dated.at(-1) ?? null,
            posts_per_week: span ? Math.round((posts.length / Math.max(1, span)) * 10) / 10 : null,
            avg_reactions: posts.length ? Math.round(posts.reduce((a, p) => a + (p.reactions ?? 0), 0) / posts.length) : null,
          };
          rs.save(c.company_key, 'li-posts', out);
          rs.recordRun(c.company_key, 'li-posts', { pages: 1, summary: `${posts.length} posts, ${out.signals.length} signals, ${out.editions.length} event dates, ${out.orgs.length} organisations` });
          Object.assign(res, { posts: posts.length, signals: out.signals.length, editions: out.editions.length });
          log(`  posts: ${posts.length} read, ${out.signals.length} signals, ${out.editions.length} event dates, ${out.orgs.length} organisations mentioned`);
        } catch (e) {
          if (e instanceof Stop || /Blocked/.test(e.constructor?.name ?? '')) throw e;
          if (tabGone(e)) throw new Error('our LinkedIn tab was closed: stopping this batch; the next one opens a fresh tab');
          rs.recordRun(c.company_key, 'li-posts', { ok: false, error: e.message.split('\n')[0] });
          log(`  posts failed: ${e.message.split('\n')[0]}`);
        }
        await b.check(args);
        await h.sleep(rand(4000, 12000));
      }

      // Jobs: open commercial roles = sales capacity gap
      if (!isFresh(c.company_key, 'li-jobs')) {
        try {
          const tab = page.locator('main a[href*="/jobs/"]').first();
          if (page.url().startsWith(home) && (await tab.count())) await b.clickTo(page, h, tab, 'other', 'company_jobs', c.company_key);
          else await b.open(page, h, home + 'jobs/', 'other', 'company_jobs', c.company_key);
          await h.humanScroll(page, null, rand(300, 800));
          await h.sleep(rand(1500, 4000));
          const text = await page.locator('main').innerText().catch(() => '');
          const jobs = x.jobsFromText(text).map((j) => ({ ...j, func: pc.classifyPerson({ headline: j.title }, c).function }));
          const signals = jobs.filter((j) => cfg.hiring[j.func] || (cfg.hiring.sdrWords ?? []).some((s) => j.title.toLowerCase().includes(s)))
            .map((j) => ({ type: `hiring.${cfg.hiring[j.func] ? j.func : 'sdr'}`, weight: cfg.hiring[j.func]?.weight ?? 0.5, evidence: `${j.title}${j.posted ? ` · posted ${j.posted}` : ''}` }));
          const hf = x.headerFacts(text);
          rs.save(c.company_key, 'li-jobs', { jobs, signals, facts: { open_jobs: jobs.length, ...(hf.followers ? { followers: hf.followers } : {}), ...(hf.employeesRange ? { employeesRange: hf.employeesRange } : {}) } });
          rs.recordRun(c.company_key, 'li-jobs', { pages: 1, summary: `${jobs.length} jobs, ${signals.length} commercial` });
          res.jobs = jobs.length;
          log(`  jobs: ${jobs.length} open${signals.length ? ` (${signals.map((s) => s.evidence.split(' · ')[0]).join('; ')})` : ''}`);
          // E4: for team-approved Focus accounts, read the advert text of up to two commercial roles (tools, change verbs,
          // urgency, who it reports to). One page view each, counted in the daily budget; failures never stop the lane.
          try {
            const jt = cfg.collect?.jobText ?? {};
            const approved = (await fresh('accounts/store.js')).get(c.company_key)?.decision === 'approved';
            const wanted = signals.length ? jobs.filter((j) => cfg.hiring[j.func] || (cfg.hiring.sdrWords ?? []).some((s) => j.title.toLowerCase().includes(s))) : [];
            if (jt.enabled && approved && wanted.length) {
              const links = await page.$$eval('main a[href*="/jobs/view/"]', (as) => as.map((a) => ({ href: a.href.split('?')[0], t: (a.innerText || '').trim() })));
              const jtM = await fresh('accounts/jobtext.js');
              const got = [];
              for (const j of wanted.slice(0, jt.perCompany ?? 2)) {
                const l = links.find((k) => k.t && j.title && k.t.toLowerCase().startsWith(j.title.toLowerCase().slice(0, 25)));
                if (!l) continue;
                await h.sleep(rand(3000, 9000));
                await b.open(page, h, l.href, 'other', 'job_detail', c.company_key);
                await h.humanScroll(page, null, rand(300, 700));
                await h.sleep(rand(1500, 3500));
                const body = await page.locator('main').innerText().catch(() => '');
                got.push({ title: j.title, url: l.href, ...jtM.extract(body), at: new Date().toISOString() });
              }
              if (got.length) {
                rs.save(c.company_key, 'li-jobs', { facts: { job_text: got } });
                log(`  job text: ${got.length} advert(s) read (${got.map((g) => g.tools.slice(0, 3).join('/') || 'no tools named').join('; ')})`);
              }
            }
          } catch (e) {
            if (e instanceof Stop || /Blocked/.test(e.constructor?.name ?? '')) throw e;
            log(`  job text skipped: ${e.message.split('\n')[0]}`);
          }
        } catch (e) {
          if (e instanceof Stop || /Blocked/.test(e.constructor?.name ?? '')) throw e;
          if (tabGone(e)) throw new Error('our LinkedIn tab was closed: stopping this batch; the next one opens a fresh tab');
          rs.recordRun(c.company_key, 'li-jobs', { ok: false, error: e.message.split('\n')[0] });
          log(`  jobs failed: ${e.message.split('\n')[0]}`);
        }
      }
      done.push({ company: c.company_key, ...res });
      if (i < todo.length - 1) {
        const ms = chance(0.1) ? rand(90000, 240000) : rand(20000, 55000);
        log(`  break ${Math.round(ms / 1000)}s`);
        await h.sleep(ms);
      }
    }
  } catch (e) {
    stopped = b.handle(e, log);
    log(`stopping: ${stopped}`);
  }
  return { summary: `assets: ${done.length} companies researched${stopped ? ` (stopped: ${stopped})` : ''}`, results: done };
};
