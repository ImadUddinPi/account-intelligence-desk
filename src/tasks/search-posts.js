// Searches LinkedIn posts (config/post-searches.json) and stores what it reads in data/posts.db,
// exporting data/posts.json and data/posts.csv. Read-only: it scrolls, expands "… more" and uses the post's
// "Copy link to post" menu item; it never reacts, comments, reposts, follows or connects.
// Pacing is deliberately uneven: reading time scales with post length, scrolling comes in bursts with
// scroll-backs, there are idle lingers, and long breaks between queries.
// args: { names: ["A-positive-reply-clay", ...] } | { category: "C credits" } | { max: 4 }
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

let ps; // post-store, imported fresh per run so edits apply without restarting the bridge

const rand = (a, b) => a + Math.random() * (b - a);
const chance = (p) => Math.random() < p;
const CARD = 'div[role="listitem"][componentkey^="update-card-focus"]';

async function idle(page, h) {
  // a person drifting: mouse wander, small scroll back, or just a long stare
  const r = Math.random();
  if (r < 0.4) {
    const vp = page.viewportSize() ?? { width: 1200, height: 800 };
    await page.mouse.move(rand(100, vp.width - 100), rand(120, vp.height - 80), { steps: Math.round(rand(8, 20)) });
    await h.sleep(rand(1500, 5000));
  } else if (r < 0.7) {
    await page.mouse.wheel(0, -Math.round(rand(200, 600)));
    await h.sleep(rand(2000, 6000));
    await page.mouse.wheel(0, Math.round(rand(200, 600)));
  } else await h.sleep(rand(6000, 16000));
}

async function readCard(card) {
  return card.evaluate((el) => {
    const lines = el.innerText.split('\n').map((s) => s.trim()).filter(Boolean);
    const img = el.querySelector('img[alt^="View "]');
    const a = el.querySelector('a[href*="/in/"], a[href*="/company/"]');
    const author = img?.alt.replace(/^View\s+/, '').replace(/^company:\s*/i, '').replace(/[’']s?\s+(profile|page)$/i, '').replace(/[’']s$/, '').trim() || a?.innerText.trim().split('\n')[0].trim() || null;
    const ageIdx = lines.findIndex((l) => /^\d+\s?(m|h|d|w|mo|yr)\b/.test(l));
    const nameIdx = lines.findIndex((l) => author && l.startsWith(author));
    const head = lines
      .slice(nameIdx + 1, ageIdx > 0 ? ageIdx : nameIdx + 6)
      .filter((l) => !/^•|^(1st|2nd|3rd\+?)$|^(Feed post|Book an appointment|Visit my website|View my newsletter|Follow|Connect)$/i.test(l));
    const text = [...el.querySelectorAll('[data-testid="expandable-text-box"]')].map((b) => b.innerText.replace(/…\s*more\s*$/i, '').trim()).join('\n\n---\n\n');
    const all = el.innerText;
    const num = (re) => {
      const m = all.match(re);
      return m ? Number(m[1].replace(/,/g, '')) : null;
    };
    let reactions = num(/([\d,]+)\s+reactions?/i);
    if (reactions == null) {
      const m = all.match(/and\s+([\d,]+)\s+others?\s+reacted/i);
      if (m) reactions = Number(m[1].replace(/,/g, '')) + 1;
    }
    return {
      author,
      author_url: a ? a.href.split('?')[0] : null,
      headline: head.sort((x, y) => y.length - x.length)[0] ?? null,
      age: ageIdx >= 0 ? lines[ageIdx].match(/^\d+\s?(m|h|d|w|mo|yr)\b/)[0].replace(/\s/g, '') : null,
      text,
      reactions,
      comments: num(/([\d,]+)\s+comments?/i),
      reposts: num(/([\d,]+)\s+reposts?/i),
      truncated: !!el.querySelector('[data-testid="expandable-text-button"]'),
    };
  });
}

async function armClipboard(page) {
  await page.evaluate(() => {
    window.__copied = [];
    try {
      navigator.clipboard.writeText = (t) => {
        window.__copied.push(String(t));
        return Promise.resolve();
      };
    } catch {}
  });
}

async function copyLink(page, card, h) {
  const btn = card.locator('button[aria-label^="Open control menu"]').first();
  if (!(await btn.count())) return null;
  await page.evaluate(() => (window.__copied = []));
  await h.humanClick(page, btn);
  const item = page.getByText(/^Copy link to post$/i).first();
  if (!(await item.count())) {
    await page.keyboard.press('Escape');
    return null;
  }
  await h.humanClick(page, item);
  await h.sleep(rand(400, 1100));
  const got = await page.evaluate(() => window.__copied.at(-1) ?? null);
  if (await page.locator('[role="menuitem"]').count()) await page.keyboard.press('Escape');
  return got;
}

async function runQuery(page, h, log, s, runId) {
  const u = new URL('https://www.linkedin.com/search/results/content/');
  u.searchParams.set('keywords', s.q);
  if (s.datePosted) u.searchParams.set('datePosted', `"${s.datePosted}"`);
  if (s.sortBy) u.searchParams.set('sortBy', `"${s.sortBy}"`);
  await page.goto(u.toString(), { waitUntil: 'domcontentloaded' });
  await h.sleep(rand(3500, 7000));
  await armClipboard(page);
  await h.pause('read');

  const r = { name: s.name, read: 0, new: 0, withMetrics: 0, links: 0 };
  const done = new Set();
  let stale = 0;
  while (r.read < s.maxPosts && (r.skipped ?? 0) < s.maxPosts * 2 && stale < 4) {
    const cards = page.locator(CARD);
    const n = await cards.count();
    let progressed = false;
    for (let i = 0; i < n && r.read < s.maxPosts; i++) {
      const card = cards.nth(i);
      const ck = await card.getAttribute('componentkey').catch(() => null);
      if (!ck || done.has(ck)) continue;
      done.add(ck);
      progressed = true;
      await card.scrollIntoViewIfNeeded().catch(() => {});
      await h.sleep(rand(500, 1600));
      let p = await readCard(card);
      if (!p.text) continue;
      const topical = ps.onTopic(`${p.text} ${p.headline ?? ''}`);
      if (!topical) {
        // off-topic: skim past it like a person would, store nothing
        await h.sleep(rand(700, 2600));
        r.skipped = (r.skipped ?? 0) + 1;
        if (chance(0.3)) await h.humanScroll(page, null, rand(150, 450));
        continue;
      }
      // already stored (e.g. a query rerun after an interruption): skim past quickly, just record the hit
      const known = ps.db.prepare('SELECT link FROM posts WHERE post_key = ?').get(ps.keyOf(p));
      if (known && (known.link || !ps.metricsIn(p.text).length)) {
        ps.savePost(p, s.name, runId);
        r.read++;
        r.known = (r.known ?? 0) + 1;
        await h.sleep(rand(800, 2600));
        continue;
      }
      // expand when the visible part already looks like it has numbers, or now and then anyway
      if (p.truncated && (ps.metricsIn(p.text).length || /result|booked|repl|credit|saved|hours|pipeline|hiring/i.test(p.text) || chance(0.3))) {
        const more = card.locator('[data-testid="expandable-text-button"]').first();
        if (await more.count()) {
          await h.humanClick(page, more);
          p = await readCard(card);
        }
      }
      // read for a time that fits the length, capped, with jitter
      await h.sleep(Math.min(2200 + p.text.length * rand(8, 18), 16000) * rand(0.7, 1.25));
      const st = ps.savePost(p, s.name, runId);
      r.read++;
      if (st.isNew) r.new++;
      if (st.metrics.length) r.withMetrics++;
      if (!st.hasLink && (st.metrics.length || s.category?.startsWith('F'))) {
        const link = await copyLink(page, card, h).catch(() => null);
        if (link) {
          ps.setLink(st.key, link);
          r.links++;
        }
      }
      log(`  ${st.isNew ? '+' : '='} ${p.author ?? '?'} (${p.age ?? '?'}, ${p.reactions ?? 0} reactions) ${st.metrics.slice(0, 5).join(' | ') || '-'}`);
      if (chance(0.12)) await idle(page, h);
      else await h.pause(chance(0.25) ? 'read' : 'action');
    }
    if (!progressed) {
      stale++;
      const showMore = page.getByRole('button', { name: /show more results|load more/i }).first();
      if (await showMore.count()) await h.humanClick(page, showMore);
      else await h.humanScroll(page, null, rand(700, 1600));
    } else {
      stale = 0;
      await h.humanScroll(page, null, rand(400, 1100));
    }
  }
  return r;
}

export default async ({ page, h, log, args }) => {
  ps = await import(pathToFileURL(path.join(root, 'src', 'post-store.js')).href + `?t=${codeStamp()}`);
  const cfg = JSON.parse(readFileSync(path.join(root, 'config', 'post-searches.json'), 'utf8'));
  const d = cfg.defaults ?? {};
  let todo = cfg.queries.map((q) => ({ ...d, ...q }));
  if (args?.names) todo = todo.filter((q) => args.names.includes(q.name));
  if (args?.category) todo = todo.filter((q) => q.category === args.category);
  // queries never completed go first (in random order); with args.pending only those run at all
  const ran = ps.doneQueries();
  todo.sort(() => Math.random() - 0.5).sort((a, b) => Number(ran.has(a.name)) - Number(ran.has(b.name)));
  if (args?.pending) todo = todo.filter((q) => !ran.has(q.name));
  todo = todo.slice(0, args?.max ?? d.maxQueriesPerRun ?? 8);
  if (!todo.length) return { summary: 'nothing pending', results: [] };

  const runId = 'p' + new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const results = [];
  const policy = await import(pathToFileURL(path.join(root, 'src', 'control', 'policy.js')).href + `?t=${codeStamp()}`);
  for (const [i, s] of todo.entries()) {
    // safe step: the one policy (hold, off, quiet, preempted by more urgent work, Stop)
    const why = await policy.check('posts', args);
    if (why) {
      log(`stopping: ${why} — the rest stays pending`);
      break;
    }
    log(`posts "${s.name}": ${s.q}`);
    try {
      const r = await runQuery(page, h, log, s, runId);
      results.push(r);
      log(`  read ${r.read}, new ${r.new}, with numbers ${r.withMetrics}, links ${r.links}, off-topic skipped ${r.skipped ?? 0}`);
    } catch (e) {
      results.push({ name: s.name, error: e.message.split('\n')[0] });
      log(`  failed: ${e.message.split('\n')[0]}`);
      await page.keyboard.press('Escape').catch(() => {});
    }
    ps.logQuery(results.at(-1), runId);
    if (/closed|disconnected/i.test(results.at(-1).error ?? '')) break; // browser gone: stop, the runner retries later
    ps.exportPosts();
    if (i < todo.length - 1) {
      const ms = rand(25000, 75000);
      log(`  break ${Math.round(ms / 1000)}s`);
      await h.sleep(ms);
      if (chance(0.3)) await h.pause('read');
    }
  }
  const out = ps.exportPosts();
  const tot = ps.db.prepare('SELECT count(*) n, sum(has_metrics) m, sum(link IS NOT NULL) l FROM posts').get();
  return { summary: `${results.length} queries — store: ${tot.n} posts, ${tot.m} with numbers, ${tot.l} with links`, results, file: out.file };
};
