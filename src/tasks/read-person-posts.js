// Posts by the people at the Focus accounts: each person's own activity page (/in/<slug>/recent-activity/all/).
// Read-only: opens the page, scrolls and reads what is on screen. It expands nothing, clicks nothing, and never reacts,
// comments, follows or connects. Posts go to people.db person_posts and show on the account brief; nothing here writes
// a message. Conductor kind 'person-posts', queued by src/control/lanes.js; settings: config/accounts.json
// collect.personPosts. The keyword posts search (kind 'posts', search-posts.js) is separate and stays off.
//   args: { people?: ['in/slug'], max?: 6, ignoreQuiet? }
import { createHash } from 'node:crypto';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { root } from '../settings.js';
import { open } from '../db.js';
import * as logins from '../logins.js';
import { browser, fresh, Stop, Blocked, rand, chance } from '../net-browse.js';

const DAY = 86400000;
const db = open('people.db');
db.exec(`
CREATE TABLE IF NOT EXISTS person_posts (
  person_key TEXT, post_key TEXT, kind TEXT, posted_at TEXT, text TEXT, reactions INTEGER, comments INTEGER, url TEXT,
  first_seen TEXT, seen_at TEXT, PRIMARY KEY (person_key, post_key)
);
CREATE TABLE IF NOT EXISTS person_post_runs (person_key TEXT PRIMARY KEY, company_key TEXT, at TEXT, ok INTEGER, posts INTEGER, latest_at TEXT, error TEXT);
`);

export function config() {
  const d = { enabled: true, topRank: 0, perRun: 6, perCompany: 8, ttlDays: 7, quietTtlDays: 30, retryHours: 24, postsMax: 10, maxAgeDays: 90, everyMinutes: 45 };
  return { ...d, ...(JSON.parse(readFileSync(path.join(root, 'config', 'accounts.json'), 'utf8')).collect?.personPosts ?? {}) };
}

const ORDER = { accepted: 0, pending: 1, unanswered: 1, queued: 2, unknown: 3, not_accepted: 3, known: 4 };

/** everyone we would read at the top accounts: connected first, then invited, then the best of the rest */
export async function targets(cfg = config()) {
  const [ladder, al, rg] = await Promise.all([fresh('accounts/ladder.js'), fresh('accounts/allocator.js'), fresh('regions.js')]);
  const suppressed = new Set(db.prepare('SELECT person_key FROM outreach_suppress').all().map((r) => r.person_key));
  const top = (await ladder.compute({ include: 'focus' })).accounts.filter((a) => !cfg.topRank || (a.rank && a.rank <= cfg.topRank)).sort((x, y) => (x.rank ?? 999) - (y.rank ?? 999));
  const out = [];
  const seen = new Set();
  for (const a of top) {
    const outside = (p) => p.state === 'known' && al.affiliation(p, a) === 'other';
    const people = a.people
      .filter((p) => p.person_key.startsWith('in/') && p.profile_url && ORDER[p.state] != null && !suppressed.has(p.person_key))
      .filter((p) => !p.location || ['NA', 'EU', 'AU'].includes(rg.regionOf(p.location) ?? 'NA'))
      .sort((x, y) => outside(x) - outside(y) || ORDER[x.state] - ORDER[y.state] || (y.score ?? 0) - (x.score ?? 0))
      .slice(0, cfg.perCompany);
    for (const p of people) {
      if (seen.has(p.person_key)) continue;
      seen.add(p.person_key);
      out.push({ person_key: p.person_key, name: p.name, state: p.state, profile_url: p.profile_url, company_key: a.company_key, company: a.name, rank: a.rank });
    }
  }
  return out.sort((x, y) => ORDER[x.state] - ORDER[y.state] || (x.rank ?? 999) - (y.rank ?? 999));
}

/** the people whose pages this login opens: those it holds, and those nobody holds at a company it works (or nobody works) */
export async function ownReading(login) {
  const [{ owner }, as] = await Promise.all([fresh('people-store.js'), fresh('accounts/store.js')]);
  const works = new Map(as.db.prepare('SELECT company_key, login FROM accounts WHERE login IS NOT NULL').all().map((r) => [r.company_key, r.login]));
  return (key, company) => {
    const o = owner.ownerOf(key);
    return o ? o.login === login : [login, undefined].includes(works.get(company));
  };
}

/** the ones whose reading is stale: active posters every ttlDays, quiet ones every quietTtlDays */
export async function due(cfg = config(), login = logins.must()) {
  const runs = new Map(db.prepare('SELECT * FROM person_post_runs').all().map((r) => [r.person_key, r]));
  const mine = await ownReading(login);
  return (await targets(cfg)).filter((p) => {
    if (!mine(p.person_key, p.company_key)) return false;
    const r = runs.get(p.person_key);
    if (!r) return true;
    const active = r.latest_at && Date.now() - new Date(r.latest_at).getTime() < cfg.maxAgeDays * DAY;
    const wait = !r.ok ? (cfg.retryHours / 24) * DAY : (active ? cfg.ttlDays : cfg.quietTtlDays) * DAY;
    return Date.now() - new Date(r.at).getTime() >= wait;
  });
}

/** LinkedIn's card ids may change between visits, so a post is known by its kind and text (the card id only when it has no text) */
const postKey = (p) => (p.text ? 't:' + createHash('sha1').update(`${p.kind}|${p.text.replace(/\s+/g, ' ')}`).digest('hex').slice(0, 24) : p.key);

/** the post cards on screen; both page layouts LinkedIn serves are understood */
const readPosts = (page) => page.evaluate(() => {
  const main = document.querySelector('main') ?? document.body;
  let cards = [...main.querySelectorAll('[role="listitem"][componentkey^="update-card"]')];
  if (!cards.length) cards = [...main.querySelectorAll('[data-urn^="urn:li:activity"]')];
  return cards.map((el) => {
    const all = el.innerText ?? '';
    const lines = all.split('\n').map((s) => s.trim()).filter(Boolean);
    const boxes = [...el.querySelectorAll('[data-testid="expandable-text-box"], .update-components-text')];
    const clean = (s) => s.replace(/…\s*(see )?more\s*$/i, '').trim();
    const num = (re) => Number((all.match(re)?.[1] ?? '').replace(/,/g, '')) || null;
    const urn = el.getAttribute('data-urn') ?? el.querySelector('[data-urn^="urn:li:activity"]')?.getAttribute('data-urn') ?? null;
    const link = el.querySelector('a[href*="/feed/update/"], a[href*="/posts/"]')?.href?.split('?')[0] ?? null;
    return {
      key: urn ?? el.getAttribute('componentkey'),
      age: lines.map((l) => l.match(/^(\d+\s?(?:mo|yr|m|h|d|w))\b/)?.[1]).find(Boolean)?.replace(/\s/g, '') ?? null,
      kind: lines.slice(0, 4).some((l) => /\breposted this\b/i.test(l)) ? 'repost' : 'post',
      text: clean(boxes[0]?.innerText ?? ''),
      reactions: num(/([\d,]+)\s+reactions?/i), comments: num(/([\d,]+)\s+comments?/i),
      url: urn ? `https://www.linkedin.com/feed/update/${urn}/` : link,
    };
  }).filter((p) => p.key);
});

export default async ({ page, h, log, args = {} }) => {
  const cfg = config();
  const x = await fresh('accounts/extract.js');
  const b = await browser('person-posts');
  const list = args.people ? (await targets({ ...cfg, perCompany: 1000 })).filter((p) => args.people.includes(p.person_key)) : await due(cfg);
  const todo = list.slice(0, args.max ?? cfg.perRun);
  if (!todo.length) return { summary: 'person posts: nothing due' };
  const saveRun = db.prepare(`INSERT INTO person_post_runs (person_key, company_key, at, ok, posts, latest_at, error) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(person_key) DO UPDATE SET company_key = excluded.company_key, at = excluded.at, ok = excluded.ok, posts = excluded.posts, latest_at = coalesce(excluded.latest_at, latest_at), error = excluded.error`);
  const savePost = db.prepare(`INSERT INTO person_posts (person_key, post_key, kind, posted_at, text, reactions, comments, url, first_seen, seen_at) VALUES (?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(person_key, post_key) DO UPDATE SET text = excluded.text, reactions = excluded.reactions, comments = excluded.comments, url = coalesce(excluded.url, url), seen_at = excluded.seen_at`);
  const results = [];
  let failures = 0;
  let stopped = null;
  try {
    await b.check(args);
    if (await b.feedFirst(page, h, 0.35)) log('posts: looked at the feed first');
    for (const [i, p] of todo.entries()) {
      await b.check(args);
      const at = new Date().toISOString();
      try {
        await b.open(page, h, p.profile_url.split('?')[0].replace(/\/?$/, '/') + 'recent-activity/all/', 'other', 'person_posts', p.person_key);
        const seen = new Map();
        let stale = 0;
        for (let round = 0; round < 6 && seen.size < cfg.postsMax && stale < 2; round++) {
          const before = seen.size;
          for (const post of await readPosts(page)) if (!seen.has(post.key)) seen.set(post.key, post);
          stale = seen.size === before ? stale + 1 : 0;
          const ages = [...seen.values()].map((q) => x.ageToDate(q.age)).filter(Boolean).sort();
          if (ages.length && Date.now() - new Date(ages[0]).getTime() > cfg.maxAgeDays * DAY) break;
          await h.humanScroll(page, null, rand(500, 1100));
          await h.sleep(rand(1500, 4000));
          if (chance(0.15)) await h.pause('read');
        }
        const posts = [...seen.values()].slice(0, cfg.postsMax);
        if (!posts.length) {
          const text = await page.locator('main').innerText().catch(() => '');
          // an empty page only counts as "no posts" when LinkedIn says so; anything else is a reading failure
          if (!/no posts yet|hasn.t posted|nothing to see|no recent activity|no activity/i.test(text)) throw new Error(`no post cards recognised (page text: ${text.replace(/\s+/g, ' ').slice(0, 160)})`);
        }
        const dated = posts.map((q) => ({ ...q, at: x.ageToDate(q.age) }));
        for (const q of dated) savePost.run(p.person_key, postKey(q), q.kind, q.at, q.text.slice(0, 4000), q.reactions, q.comments, q.url, at, at);
        const latest = dated.map((q) => q.at).filter(Boolean).sort().at(-1) ?? null;
        saveRun.run(p.person_key, p.company_key, at, 1, posts.length, latest, null);
        failures = 0;
        results.push({ person: p.person_key, posts: posts.length, latest });
        log(`posts: ${p.name} (#${p.rank} ${p.company}): ${posts.length} read${latest ? `, latest ${latest.slice(0, 10)}` : ''}`);
      } catch (e) {
        if (e instanceof Stop || e instanceof Blocked) throw e;
        if (/has been closed|Target closed/i.test(e.message)) throw e;
        saveRun.run(p.person_key, p.company_key, at, 0, 0, null, e.message.split('\n')[0]);
        results.push({ person: p.person_key, error: e.message.split('\n')[0] });
        log(`posts: ${p.name} failed: ${e.message.split('\n')[0]}`);
        if (++failures >= 2) { stopped = 'two pages in a row could not be read'; break; }
      }
      if (i < todo.length - 1) await h.sleep(chance(0.12) ? rand(80000, 180000) : rand(20000, 55000));
    }
  } catch (e) {
    stopped = b.handle(e, log);
  }
  const ok = results.filter((r) => !r.error);
  return { summary: `person posts: ${ok.length} of ${todo.length} people read, ${ok.reduce((n, r) => n + r.posts, 0)} posts${stopped ? ` (stopped: ${stopped})` : ''}`, results };
};
