// Reads your Sent invitations page once a day (docs/design/connect-strategy-spec.md §4). Read-only: never
// withdraws or clicks anything on the rows. Updates connect_queue, only for the login whose page this is; an invitation
// to someone whose queue row belongs to another login is noted for this login (person_login, invite_log) and no more:
//   on the page            -> last_on_sent = now (state sent; 'pending' rows become 'sent')
//   not known yet          -> added as source 'manual' (invitations you sent by hand), state sent
//   cut off while sending  -> on the page: sent. Not on a complete read begun 10 minutes after: queued again, 3 tries at most
//   gone from the page     -> 'left_sent' (network-inventory then marks it 'accepted'; after 3 days -> 'closed')
// One page plus a few scrolls; doesn't use the monthly commercial-use allowance.
//   args: { ignoreQuiet: true }
import * as logins from '../logins.js';
import { browser, readCards, agoToDate, fresh, rand, chance } from '../net-browse.js';

export default async ({ page, h, log, args = {} }) => {
  const b = await browser(args.kind ?? 'network');
  const ps = await fresh('people-store.js');
  const login = logins.must(args.__login, 'the Sent invitations read');
  const startedAt = Date.now();
  let stopped = null;
  let complete = false;
  const found = new Map();
  try {
    await b.check(args);
    if (await b.feedFirst(page, h, 0.3)) log('  (looked at the feed first)');
    // usually via My Network, sometimes straight there
    if (chance(0.4)) {
      await b.open(page, h, 'https://www.linkedin.com/mynetwork/', 'other', 'other');
      await h.humanScroll(page, null, rand(300, 800));
      await h.sleep(rand(2000, 5000));
    }
    await b.open(page, h, 'https://www.linkedin.com/mynetwork/invitation-manager/sent/', 'other', 'invitations');
    await h.pause('read');
    let still = 0;
    for (let round = 0; round < 8 && still < 2; round++) {
      const before = found.size;
      for (const c of await readCards(page)) if (!found.has(c.key)) found.set(c.key, c);
      for (let i = before; i < found.size; i++) await h.sleep(rand(200, 700));
      still = found.size === before ? still + 1 : 0;
      await h.humanScroll(page, null, rand(500, 1100));
      await h.sleep(rand(1500, 3500));
      // "Show more" / "Load more" at the bottom of a long list
      const more = page.locator('main button:has-text("Show more"), main button:has-text("Load more")').first();
      if (still && (await more.count())) {
        b.budget();
        b.cs.countView();
        await h.humanClick(page, more);
        await h.sleep(rand(2500, 5000));
        still = 0;
      }
    }
    complete = still >= 2;
  } catch (e) {
    stopped = b.handle(e, log);
  }
  // for the first run of an added login: was the whole page seen?
  (await import('../control/queue.js')).ofLogin(login).set('sentRead', { at: new Date().toISOString(), rows: found.size, complete: complete && !stopped, stopped });
  if (stopped && !found.size) return { summary: `invite tracker: stopped (${stopped})` };

  const now = new Date().toISOString();
  let added = 0;
  let seen = 0;
  let others = 0; // the same person was also invited by another login
  for (const c of found.values()) {
    const row = ps.db.prepare('SELECT * FROM connect_queue WHERE person_key = ?').get(c.key);
    const sentAt = agoToDate(c.when) ?? now;
    if (row && row.login !== login) {
      ps.onSentOf(login, c.key, sentAt, now);
      ps.inv.logSent(ps.db, c.key, { login, at: sentAt, how: 'seen' });
      others++;
      ps.owner.reconcile(c.key, `${login} Sent invitations`);
    } else if (row) {
      ps.onSentOf(login, c.key, row.done_at ?? sentAt, now);
      ps.db.prepare(`UPDATE connect_queue SET last_on_sent = ?, state = CASE WHEN state IN ${ps.inv.sql(ps.inv.REVIVE_ON_SENT)} THEN 'sent' ELSE state END,
        done_at = CASE WHEN state = 'sending' THEN coalesce(sending_at, ?) ELSE coalesce(done_at, ?) END, error = CASE WHEN state = 'sending' THEN NULL ELSE error END WHERE person_key = ?`).run(now, sentAt, sentAt, c.key);
      ps.inv.logSent(ps.db, c.key);
      seen++;
    } else {
      ps.upsertBare(c.key, c.name, c.headline);
      ps.onSentOf(login, c.key, sentAt, now);
      ps.db.prepare(`INSERT INTO connect_queue (person_key, requested_at, state, done_at, tries, source, last_on_sent, login) VALUES (?,?, 'sent', ?, 0, 'manual', ?, ?)`).run(c.key, sentAt, sentAt, now, login);
      ps.inv.logSent(ps.db, c.key);
      ps.owner.reconcile(c.key, `${login} Sent invitations`); // invited by hand: this login holds them now
      ps.db.prepare(`UPDATE people SET status = 'invited', status_at = ? WHERE person_key = ? AND coalesce(status,'new') IN ('new','shortlist')`).run(now, c.key);
      added++;
    }
  }
  // complete read only: invitations no longer on the page left Sent (accepted, withdrawn or expired)
  let left = 0;
  let closed = 0;
  let requeued = 0;
  if (!stopped && complete && found.size) {
    for (const r of ps.db.prepare(`SELECT person_key, state, last_on_sent, error, tries, done_at FROM connect_queue WHERE login = ? AND state IN ${ps.inv.sql(ps.inv.ON_SENT)}`).all(login)) {
      if (found.has(r.person_key)) continue;
      // a send that was never confirmed and never appeared on Sent did not go out: queue it again (max 3 tries)
      if (!r.last_on_sent && ps.inv.UNSEEN.test(r.error ?? '')) {
        if (Date.now() - new Date(r.done_at).getTime() <= 3600000) continue; // too fresh to tell
        if ((r.tries ?? 0) < 3) ps.db.prepare(`UPDATE connect_queue SET state = 'queued', not_before = NULL, error = 'not sent (never appeared in Sent): queued again', done_at = NULL WHERE person_key = ?`).run(r.person_key);
        else ps.db.prepare(`UPDATE connect_queue SET state = 'failed', error = 'never went out: not on the Sent page after 3 tries' WHERE person_key = ?`).run(r.person_key); // no answer of theirs: nobody was asked
        ps.inv.voidSent(ps.db, login, r.person_key, 'never appeared on the Sent page');
        requeued++;
        continue;
      }
      ps.db.prepare(`UPDATE connect_queue SET state = 'left_sent', closed_at = ? WHERE person_key = ?`).run(now, r.person_key);
      left++;
    }
    // the click was about to happen when the work was stopped, and it is not on the page: it did not go out
    for (const r of ps.db.prepare(`SELECT person_key, sending_at, requested_at, tries FROM connect_queue WHERE login = ? AND state = 'sending'`).all(login)) {
      if (found.has(r.person_key) || startedAt - new Date(r.sending_at ?? r.requested_at).getTime() < 10 * 60000) continue;
      const again = (r.tries ?? 0) < 3;
      ps.db.prepare(`UPDATE connect_queue SET state = ?, not_before = NULL, error = ? WHERE person_key = ? AND state = 'sending'`).run(again ? 'queued' : 'failed', `${ps.inv.CUT_OFF}: not on the Sent page${again ? ', queued again' : ' after 3 tries'}`, r.person_key);
      if (again) requeued++;
    }
    const cutoff = new Date(Date.now() - 3 * 86400000).toISOString();
    closed = ps.db.prepare(`UPDATE connect_queue SET state = 'closed' WHERE login = ? AND state = 'left_sent' AND closed_at < ?`).run(login, cutoff).changes;
  }
  const s = `invite tracker: ${found.size} on Sent (${seen} known, ${added} added from manual sends${others ? `, ${others} whose invitation here belongs to another login` : ''}), ${left} left Sent, ${closed} closed${requeued ? `, ${requeued} never sent (queued again)` : ''}${stopped ? ` (stopped: ${stopped})` : ''}`;
  log(s);
  return { summary: s };
};
