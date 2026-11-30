// Reads your own Connections list (My Network -> Connections, "Recently added" first) into people.db
// my_connections (docs/design/connect-strategy-spec.md §5). Read-only. Browsing your own 1st-degree connections
// doesn't use the monthly commercial-use allowance (LinkedIn help a564226).
// Each run reads from the top until it meets `knownStop` already-stored connections in a row; the first full
// inventory is spread over days (`maxRounds` scroll rounds per run, plus "Show more" clicks).
// Effects: people.degree -> '1st'; invitations in sent/pending/left_sent -> 'accepted'.
//   args: { maxRounds: 10, knownStop: 5, ignoreQuiet: true }
import { browser, readCards, agoToDate, fresh, rand, chance } from '../net-browse.js';

export default async ({ page, h, log, args = {} }) => {
  const b = await browser(args.kind ?? 'network');
  const ps = await fresh('people-store.js');
  const maxRounds = args.maxRounds ?? 10;
  const knownStop = args.knownStop ?? 5;
  const known = new Set(ps.db.prepare('SELECT slug FROM my_connections').all().map((r) => r.slug));
  const firstRun = known.size === 0;
  const found = new Map();
  let stopped = null;
  let knownRun = 0;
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
    let still = 0;
    for (let round = 0; round < maxRounds && still < 2 && knownRun < knownStop; round++) {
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
  } catch (e) {
    stopped = b.handle(e, log);
  }

  const now = new Date().toISOString();
  let fresh1 = 0;
  let accepted = 0;
  for (const c of found.values()) {
    const isNew = !known.has(c.key);
    ps.db.prepare(`INSERT INTO my_connections (slug, name, headline, first_seen, last_seen, connected_on) VALUES (?,?,?,?,?,?)
      ON CONFLICT(slug) DO UPDATE SET last_seen = excluded.last_seen, name = coalesce(excluded.name, name), headline = coalesce(excluded.headline, headline),
        connected_on = coalesce(connected_on, excluded.connected_on)`).run(c.key, c.name, c.headline, now, now, agoToDate(c.when));
    if (isNew) fresh1++;
    ps.db.prepare(`UPDATE people SET degree = '1st' WHERE person_key = ?`).run(c.key);
    ps.db.prepare(`UPDATE seen_cards SET degree = '1st' WHERE person_key = ?`).run(c.key);
    const r = ps.db.prepare(`UPDATE connect_queue SET state = 'accepted', accepted_at = coalesce(accepted_at, ?) WHERE person_key = ? AND state IN ${ps.inv.sql(ps.inv.CHECKABLE)}`).run(agoToDate(c.when) ?? now, c.key);
    accepted += r.changes;
  }
  const total = ps.db.prepare('SELECT count(*) n FROM my_connections').get().n;
  const s = `network inventory: ${found.size} read, ${fresh1} new (stored ${total}), ${accepted} invitations accepted${stopped ? ` (stopped: ${stopped})` : ''}`;
  log(s);
  return { summary: s };
};
