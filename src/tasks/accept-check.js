// Acceptance check: every invitation you sent is checked once it is at least 24 h old, then again on a
// slowing schedule until it has a verdict. Read-only (never withdraws, messages or clicks Connect).
//   1. nothing due -> no LinkedIn page at all
//   2. Sent invitations page (invite-tracker): still listed -> pending; gone -> left Sent
//   3. your Connections, newest first (network-inventory, a few rounds): found -> accepted
//   4. left Sent but not found in Connections: their profile (at most `profiles` per run, recheck share of the
//      monthly allowance): "1st" -> accepted, Connect offered again -> not accepted (declined, ignored or withdrawn),
//      "Pending" -> still pending
// Verdicts go to connect_queue.check_at / check_result / checks; the state follows (accepted / sent / closed).
// Schedule: config/schedule.json "accept-check". Settings: config/people-searches.json "acceptCheck".
//   args: { profiles: 5, ignoreQuiet: false, force: false }
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import * as logins from '../logins.js';
import { browser, fresh, rand, chance } from '../net-browse.js';

const H = 3600000;
const cfgOf = () => {
  try {
    return JSON.parse(readFileSync(path.join(root, 'config', 'people-searches.json'), 'utf8')).acceptCheck ?? {};
  } catch {
    return {};
  }
};

/** invitations whose next check is due: first at 24 h, then daily for 2 weeks, every 3 days to 30 days, weekly to 90 */
export function dueChecks(ps, cfg = cfgOf(), now = Date.now(), login = logins.current()) {
  const first = (cfg.firstAfterHours ?? 24) * H;
  const rows = ps.db.prepare(`SELECT q.person_key, q.state, q.done_at, q.check_at, q.checks, p.name, p.profile_url FROM connect_queue q LEFT JOIN people p USING (person_key)
    WHERE q.state IN ${ps.inv.sql(ps.inv.CHECKABLE)} AND q.done_at IS NOT NULL AND coalesce(q.check_result, '') <> 'not_accepted' AND (? IS NULL OR q.login = ?)`).all(login, login);
  // proven gone by a complete read of your connections: nothing left to check
  const known = ps.inv.answers(ps.db, login);
  return rows.filter((r) => {
    if (known.get(r.person_key)?.state === 'gone') return false;
    const age = now - new Date(r.done_at).getTime();
    if (age < first || age > (cfg.stopAfterDays ?? 90) * 24 * H) return false;
    if (!r.check_at) return true;
    const every = age < 14 * 24 * H ? 20 * H : age < 30 * 24 * H ? 70 * H : 7 * 24 * H; // ~daily (a bit under 24 h so a fixed run time doesn't skip a day)
    return now - new Date(r.check_at).getTime() >= every;
  });
}

export default async ({ page, h, log, args = {} }) => {
  const ps = await fresh('people-store.js');
  const cfg = cfgOf();
  const login = logins.must(args.__login, 'the acceptance check');
  const due = args.force ? dueChecks(ps, { ...cfg, firstAfterHours: 0 }, Date.now(), login) : dueChecks(ps, cfg, Date.now(), login);
  if (!due.length) return { summary: 'accept check: nothing due (each invitation is first checked 24 h after sending)' };
  log(`accept check: ${due.length} invitation(s) due`);
  const sub = { page, h, log, args: { ...args, kind: 'network' } };

  // 2 + 3: the two list pages
  const t1 = await (await fresh('tasks/invite-tracker.js')).default(sub);
  if (/stopped/.test(t1.summary) && !/known/.test(t1.summary)) return { summary: `accept check: ${t1.summary}` };
  await h.sleep(rand(8000, 25000));
  if (chance(0.3)) await h.pause('read');
  const t2 = await (await fresh('tasks/network-inventory.js')).default({ ...sub, args: { ...sub.args, maxRounds: cfg.connectionRounds ?? 5, knownStop: 6 } });

  // 4: profiles of the ones that left Sent without showing up in Connections
  const keys = new Set(due.map((r) => r.person_key));
  const stateOf = (k) => ps.db.prepare('SELECT state FROM connect_queue WHERE person_key = ?').get(k).state;
  // more profile checks when the monthly re-check share is behind pace (allowances.js), never above 12 a run
  // (only while profile visits count against the monthly plan: config/visibility.json quota.counts.profile)
  const profilesCount = !!JSON.parse(readFileSync(path.join(root, 'config', 'visibility.json'), 'utf8')).quota?.counts?.profile;
  const rc = profilesCount ? await fresh('control/allowances.js').then((m) => m.monthly()).then((m) => m.recheck).catch(() => null) : null;
  const perRun = args.profiles ?? (rc && rc.behind >= 0.1 ? Math.min(12, Math.max(cfg.profilesPerRun ?? 5, rc.perDayLeft)) : cfg.profilesPerRun ?? 5);
  // a complete read of your connections in the last 8 days answers everyone at once: no profile pages then
  const lastFull = ps.inv.evidence(ps.db, login).read;
  const covered = lastFull && Date.now() - new Date(lastFull).getTime() < 8 * 24 * H;
  const unclear = covered ? [] : due.filter((r) => ['left_sent', 'closed'].includes(stateOf(r.person_key)) && r.profile_url).slice(0, perRun);
  const viaProfile = new Map();
  if (unclear.length) {
    const { markTop, markMenu } = await fresh('tasks/connect-people.js');
    const { keepNotes } = await fresh('tasks/person-notes.js');
    const b = await browser('network');
    try {
      for (const r of unclear) {
        await b.check(args);
        const why = b.qt.why('recheck');
        if (why) {
          log(`  profiles: ${why}`);
          break;
        }
        await h.sleep(rand(15000, 45000));
        await b.open(page, h, r.profile_url, 'recheck', 'profile', r.person_key);
        if (chance(0.6)) {
          await h.humanScroll(page, null, rand(300, 800));
          await h.sleep(rand(1500, 4000));
          await page.mouse.wheel(0, -Math.round(rand(1200, 2500)));
          await h.sleep(rand(1000, 2500));
        }
        const top = await markTop(page, r.name);
        await keepNotes(page, r.person_key); // current job, from the text already on screen
        let v = !top.found ? null : /[·•]\s*1st\b/.test(top.cardText) ? 'accepted' : top.pending ? 'pending' : top.connect ? 'not_accepted' : null;
        // undecided from the top card: what the "More" menu offers (read only, closed again)
        if (!v && top.more) {
          await h.humanClick(page, page.locator('[data-cc="more"]').first());
          await h.sleep(rand(900, 2000));
          const m = await markMenu(page, r.name);
          await page.keyboard.press('Escape');
          v = m.menuItems.some((t) => /pending|withdraw/i.test(t)) ? 'pending' : m.menuItems.some((t) => /remove connection/i.test(t)) ? 'accepted' : m.hit ? 'not_accepted' : null;
        }
        viaProfile.set(r.person_key, v);
        log(`  ${r.name ?? r.person_key}: ${v ?? 'unclear on the profile'}`);
      }
    } catch (e) {
      log(`  profiles stopped: ${b.handle(e, log)}`);
    }
  }

  // verdicts
  const now = new Date().toISOString();
  const neverOut = (key) => { const q = ps.db.prepare('SELECT error, last_on_sent FROM connect_queue WHERE person_key = ?').get(key); return !q?.last_on_sent && ps.inv.UNSEEN.test(q?.error ?? ''); };
  const tally = { accepted: 0, pending: 0, not_accepted: 0, not_sent: 0, unknown: 0 };
  for (const r of due) {
    if (!keys.has(r.person_key)) continue;
    let st = stateOf(r.person_key);
    const pv = viaProfile.get(r.person_key);
    if (pv === 'accepted' && st !== 'accepted') {
      ps.db.prepare(`UPDATE connect_queue SET state = 'accepted', accepted_at = coalesce(accepted_at, ?) WHERE person_key = ?`).run(now, r.person_key);
      ps.inv.logSent(ps.db, r.person_key);
      ps.connectedBy(login, r.person_key, now);
      st = 'accepted';
    } else if (pv === 'pending') {
      ps.db.prepare(`UPDATE connect_queue SET state = 'sent' WHERE person_key = ?`).run(r.person_key);
      ps.inv.logSent(ps.db, r.person_key);
      st = 'sent';
    } else if (pv === 'not_accepted' && neverOut(r.person_key)) { // nobody saw it go out and Connect is still there: they were never asked
      ps.db.prepare(`UPDATE connect_queue SET state = 'failed', error = 'never went out: Connect is still offered on their profile' WHERE person_key = ?`).run(r.person_key);
      ps.inv.voidSent(ps.db, login, r.person_key, 'Connect is still offered on their profile');
      st = 'queued';
    } else if (pv === 'not_accepted') {
      ps.db.prepare(`UPDATE connect_queue SET state = 'closed', closed_at = coalesce(closed_at, ?) WHERE person_key = ?`).run(now, r.person_key);
      ps.inv.logSent(ps.db, r.person_key);
      st = 'not_accepted';
    }
    const verdict = st === 'queued' ? 'not_sent' : st === 'accepted' ? 'accepted' : st === 'not_accepted' ? 'not_accepted' : ['sent', 'pending'].includes(st) ? 'pending' : 'unknown';
    tally[verdict]++;
    ps.db.prepare(`UPDATE connect_queue SET check_at = ?, check_result = ?, checks = coalesce(checks, 0) + 1 WHERE person_key = ?`).run(now, verdict, r.person_key);
  }
  const s = `accept check: ${due.length} checked — ${tally.accepted} accepted, ${tally.pending} still pending, ${tally.not_accepted} not accepted, ${tally.not_sent} never sent (queued again), ${tally.unknown} unclear` +
    ` (profiles opened: ${viaProfile.size})`;
  log(s);
  return { summary: s, sent: t1.summary, connections: t2.summary };
};
