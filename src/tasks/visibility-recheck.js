// Cohort re-check for the visibility experiment (docs/design/connect-strategy-spec.md §8). Re-reads the People tab
// of the fixed cohort companies (config/visibility.json experiment.cohort) with a fixed method: People tab only,
// exactly `cohortDepthRounds` scroll rounds, no keyword search, so day 0 / 1 (noise) / 14 / 28 / 42 compare.
// Uses the 'recheck' share of the monthly allowance. A few companies per run, minutes apart; the same pacing,
// quiet windows, budget, pause switch and check/limit cooldown as the people search. Read-only, apart from
// sending approved invitations whose cards are on the page (sendInPlace, within the daily plan).
//   args: { max: 5, ignoreQuiet: true }
import * as logins from '../logins.js';
import { browser, fresh, rand, chance } from '../net-browse.js';

export default async ({ page, h, log, args = {} }) => {
  const b = await browser('people');
  const [ps, ns, sp, cp] = await Promise.all([fresh('people-store.js'), fresh('network-score.js'), fresh('tasks/search-people.js'), fresh('tasks/connect-people.js')]);
  const v = b.qt.loadVisibility();
  const ex = v.experiment ?? {};
  if (!ex.startedAt || !(ex.cohort ?? []).length) return { summary: 're-check: experiment not started' };
  const day = ns.experimentDay(v);
  const done = (d) => new Set(ps.db.prepare('SELECT company_key FROM cohort_reads WHERE day = ?').all(d).map((r) => r.company_key));
  // the earliest re-check day that is due and not complete (day 1 = second baseline read, for run-to-run noise)
  const dueDay = (ex.recheckDays ?? [0, 1, 14, 28, 42]).find((d) => d <= day && ex.cohort.some((k) => !done(d).has(k)));
  if (dueDay == null) return { summary: `re-check: nothing due (day ${day})` };
  const have = done(dueDay);
  // a company is read by the login that works it, so the readings compare
  const todo = ex.cohort.filter((k) => !have.has(k) && [logins.must(), null].includes(ps.owner.workingLogin(k))).sort(() => Math.random() - 0.5).slice(0, args.max ?? 5);
  const companies = await b.cs.companiesByKey();
  const rounds = ex.cohortDepthRounds ?? 3;
  let read = 0;
  let stopped = null;
  let cur = null;
  try {
    await b.check(args);
    if (await b.feedFirst(page, h, 0.4)) log('  (looked at the feed first)');
    for (const [i, key] of todo.entries()) {
      await b.check(args);
      const qw = b.qt.why('recheck');
      if (qw) {
        stopped = qw;
        break;
      }
      const c = companies.get(key);
      cur = key;
      if (!c?.linkedin_url) continue;
      const home = c.linkedin_url.replace(/\/?$/, '/');
      log(`re-check day ${dueDay}: "${c.name}"`);
      if (chance(0.35)) {
        await b.open(page, h, home, 'other', 'company_page', key);
        await h.humanScroll(page, null, rand(250, 700));
        await h.sleep(rand(2000, 5000));
        const tab = page.locator('main a[href*="/people/"]').first();
        if (await tab.count()) await b.clickTo(page, h, tab, 'recheck', 'people_tab', key);
        else await b.open(page, h, home + 'people/', 'recheck', 'people_tab', key);
      } else await b.open(page, h, home + 'people/', 'recheck', 'people_tab', key);
      await h.pause('read');
      // fixed method: first screen + exactly `rounds` scroll rounds
      const cards = new Map();
      let hidden = 0;
      let heads = [];
      let members = null;
      for (let r = 0; r <= rounds; r++) {
        if (r) {
          await h.humanScroll(page, null, rand(450, 950));
          await h.sleep(rand(1200, 3200));
        }
        const res = await sp.readPeople(page);
        if (res.notFound) throw Object.assign(new Error('company page not found'), { soft: true });
        members ??= res.members;
        for (const p of res.out) if (!cards.has(p.url)) cards.set(p.url, p);
        hidden = Math.max(hidden, res.hidden);
        if ((res.hiddenHeads?.length ?? 0) > heads.length) heads = res.hiddenHeads;
        for (let k = 0; k < Math.min(res.out.length, 6); k++) await h.sleep(rand(200, 800));
      }
      const deg = { '1st': 0, '2nd': 0, '3rd': 0, '3rd+': 0, unknown: 0 };
      for (const p of cards.values()) deg[p.degree in deg ? p.degree : 'unknown']++;
      const id = ps.logVisObs(key, { run_kind: 'recheck', method: 'people-tab', depth: rounds, members, seen: cards.size, hidden, deg, hiddenHeads: heads.filter(Boolean) }, 1);
      ps.db.prepare('INSERT OR REPLACE INTO cohort_reads (company_key, day, obs_id, at) VALUES (?,?,?,?)').run(key, dueDay, id, new Date().toISOString());
      ps.saveSeen([...cards.values()], key);
      log(`  seen ${cards.size}, hidden ${hidden}, 1st ${deg['1st']} · 2nd ${deg['2nd']} · 3rd ${deg['3rd'] + deg['3rd+']}`);
      read++;
      try {
        await cp.sendInPlace(page, h, log, key);
      } catch (e) {
        log(`  connect: ${e.message.split('\n')[0]}`);
      }
      if (i < todo.length - 1) {
        const ms = rand(180000, 360000);
        log(`  break ${Math.round(ms / 1000)}s`);
        await h.sleep(ms);
      }
    }
  } catch (e) {
    if (e.soft) {
      // page gone: recorded without an observation so the re-check doesn't keep returning to it
      log(`  failed: ${e.message}`);
      if (cur) ps.db.prepare('INSERT OR REPLACE INTO cohort_reads (company_key, day, obs_id, at) VALUES (?,?,NULL,?)').run(cur, dueDay, new Date().toISOString());
    } else stopped = b.handle(e, log);
  }
  const left = ex.cohort.length - done(dueDay).size;
  const s = `re-check day ${dueDay}: ${read} companies read, ${left} left for that day${stopped ? ` (stopped: ${stopped})` : ''}`;
  log(s);
  return { summary: s };
};
