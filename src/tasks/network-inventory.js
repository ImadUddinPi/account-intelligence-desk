// Reads your own Connections list (My Network -> Connections, "Recently added" first) into people.db
// login_connections, for the login whose browser runs this (docs/design/connect-strategy-spec.md §5). Read-only. Browsing your own 1st-degree connections
// doesn't use the monthly commercial-use allowance (LinkedIn help a564226).
// Each run reads from the top until it meets `knownStop` already-stored connections in a row; the first full
// inventory is spread over days (`maxRounds` scroll rounds per run, plus "Show more" clicks).
// Full mode (args.mode 'full', weekly in config/plan.json): no early stop, reads to the end of the list. Every read is
// recorded in inventory_reads. It counts as complete only when it reached the end of the list and holds as many people
// as the page says you have; only a complete read can prove that an invitation was not accepted.
// Effects: person_login says connected; this login's invitations in sent/pending/left_sent -> 'accepted'.
//   args: { mode: 'short' | 'full', maxRounds: 10, knownStop: 5, ignoreQuiet: true }
import * as logins from '../logins.js';
import { browser, readCards, agoToDate, fresh, rand, chance } from '../net-browse.js';

export default async ({ page, h, log, args = {} }) => {
  const b = await browser(args.kind ?? 'network');
  const ps = await fresh('people-store.js');
  const login = logins.must(args.__login, 'the connections read');
  const full = args.mode === 'full';
  let maxRounds = args.maxRounds ?? (full ? 150 : 10);
  const knownStop = full ? Infinity : args.knownStop ?? 5;
  const endAfter = full ? 4 : 2; // rounds without a new person before we call it the end of the list
  const startedAt = new Date().toISOString();
  const known = new Set(ps.db.prepare('SELECT slug FROM login_connections WHERE login = ?').all(login).map((r) => r.slug));
  const firstRun = known.size === 0;
  const found = new Map();
  let stopped = null;
  let knownRun = 0;
  let reachedEnd = false;
  let pageTotal = null;
  try {
    await b.check(args);
    if (await b.feedFirst(page, h, 0.3)) log('  (looked at the feed first)');
    if (chance(0.5)) {
      await b.open(page, h, 'https://www.linkedin.com/mynetwork/', 'other', 'own_connections');
      await h.humanScroll(page, null, rand(300, 900));
      await h.sleep(rand(2000, 5000));
    }
    await b.open(page, h, 'https://www.linkedin.com/mynetwork/invite-connect/connections/', 'other', 'own_connections');
    await h.pause('read');
    // "392 connections" at the top of the list
    pageTotal = await page.evaluate(() => {
      const m = (document.querySelector('main')?.innerText ?? '').match(/^\s*([\d.,]+)\s+connections?\s*$/im);
      return m ? Number(m[1].replace(/[.,]/g, '')) : null;
    });
    // a round shows about three people: enough rounds for the whole list, and some to see that it has ended
    if (full && args.maxRounds == null && pageTotal) maxRounds = Math.min(900, Math.max(maxRounds, Math.ceil(pageTotal / 2) + 10));
    let still = 0;
    for (let round = 0; round < maxRounds && still < endAfter && knownRun < knownStop; round++) {
      if (full && round) await b.check(args); // a long read: it stops for a quiet window or something more urgent, and is then not complete
      const before = found.size;
      for (const c of await readCards(page)) {
        if (found.has(c.key)) continue;
        found.set(c.key, c);
        knownRun = known.has(c.key) ? knownRun + 1 : 0;
        await h.sleep(rand(150, 600));
        if (knownRun >= knownStop && !firstRun) break;
      }
      still = found.size === before ? still + 1 : 0;
      await h.humanScroll(page, null, rand(600, 1300));
      await h.sleep(rand(1500, 4000));
      const more = page.locator('main button:has-text("Show more results"), main button:has-text("Show more"), main button:has-text("Load more")').first();
      if (still && (await more.count())) {
        b.budget();
        b.cs.countView();
        b.qt.record('other', 'own_connections');
        await h.humanClick(page, more);
        await h.sleep(rand(2500, 5000));
        still = 0;
      }
      if (chance(0.08)) await h.sleep(rand(5000, 15000));
    }
    reachedEnd = still >= endAfter;
  } catch (e) {
    stopped = b.handle(e, log);
  }

  const now = new Date().toISOString();
  // two people of slack: the count on the page includes closed accounts that have no profile to list
  const complete = full && !stopped && reachedEnd && found.size > 0 && (pageTotal != null ? found.size >= pageTotal - 2 : found.size >= known.size);
  let fresh1 = 0;
  let accepted = 0;
  for (const c of found.values()) {
    const isNew = !known.has(c.key);
    ps.db.prepare(`INSERT INTO login_connections (login, slug, name, headline, first_seen, last_seen, connected_on, member_id) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(login, slug) DO UPDATE SET last_seen = excluded.last_seen, name = coalesce(excluded.name, name), headline = coalesce(excluded.headline, headline),
        connected_on = coalesce(connected_on, excluded.connected_on), member_id = coalesce(excluded.member_id, member_id)`).run(login, c.key, c.name, c.headline, now, now, agoToDate(c.when), c.member ?? null);
    if (isNew) fresh1++;
    ps.connectedBy(login, c.key, agoToDate(c.when));
    const r = ps.db.prepare(`UPDATE connect_queue SET state = 'accepted', accepted_at = coalesce(accepted_at, ?) WHERE person_key = ? AND login = ? AND state IN ${ps.inv.sql(ps.inv.CHECKABLE)}`).run(agoToDate(c.when) ?? now, c.key, login);
    accepted += r.changes;
    if (r.changes) ps.inv.logSent(ps.db, c.key); // found already pending: it went out by hand
  }
  for (const c of found.values()) if (!known.has(c.key)) ps.owner.reconcile(c.key, `${login} connections`); // a new connection may overlap with another login
  const total = ps.db.prepare('SELECT count(*) n FROM login_connections WHERE login = ?').get(login).n;
  // recorded last, so nobody is judged gone before the people just read are stored
  ps.db.prepare('INSERT INTO inventory_reads (started_at, finished_at, mode, rows, page_total, complete, stopped, login) VALUES (?,?,?,?,?,?,?,?)').run(
    startedAt, new Date().toISOString(), full ? 'full' : 'short', found.size, pageTotal, complete ? 1 : 0, stopped, login);
  const s = `network inventory${full ? ` (full, ${complete ? 'complete' : 'NOT complete'}${pageTotal != null ? `, page says ${pageTotal}` : ''}${reachedEnd || stopped ? '' : ', the end of the list was not reached'})` : ''}: ${found.size} read, ${fresh1} new (stored ${total}), ${accepted} invitations accepted${stopped ? ` (stopped: ${stopped})` : ''}`;
  log(s);
  return { summary: s };
};
