// Operations state for the dashboard (docs/design/operations-dashboard.md). Read-only: files and databases only.
import path from 'node:path';
import { existsSync, readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { root } from './settings.js';
import { codeStamp } from './stamp.js';
import { memo } from './memo.js';
import { pidOf } from './proc.js';
import * as logins from './logins.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const data = (f) => path.join(root, 'data', f);
const json = (f) => {
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};
/** last n lines of a text file, reading only its tail */
function tail(file, n = 12) {
  if (!existsSync(file)) return [];
  const size = statSync(file).size;
  const len = Math.min(size, 16384);
  const buf = Buffer.alloc(len);
  const fd = openSync(file, 'r');
  readSync(fd, buf, 0, len, size - len);
  closeSync(fd);
  return buf.toString('utf8').split('\n').filter(Boolean).slice(-n);
}
const safe = async (f, fallback = null) => {
  try {
    return await f();
  } catch (e) {
    return fallback ?? { error: e.message.split('\n')[0] };
  }
};

/** login: whose limits and work are shown at the top; without one, this process's, else the first that may act */
export async function opsState(chosen = null) {
  const st = await fresh('logins/state.js');
  const login = st.acting(chosen) ?? st.cleared()[0] ?? null;
  const [pace, ps, cs, qt, cp] = await Promise.all([fresh('pacing.js'), fresh('people-store.js'), fresh('company-store.js'), fresh('quota.js'), fresh('tasks/connect-people.js')]);
  const inv = ps.inv;
  const pcfg = json(path.join(root, 'config', 'people-searches.json')) ?? {};
  const q = pace.quietNow(undefined, null, login);
  const toQuiet = pace.minutesToQuiet(undefined, null, login);

  // background runner: what each kind still has to do
  // what is left to do changes slowly and costs a full scan of companies and people: reuse it for 30 s
  const pending = await safe(() => memo('ops.pending', codeStamp(), async () => {
    const names = (json(path.join(root, 'config', 'post-searches.json'))?.queries ?? []).map((x) => x.name);
    let done = new Set();
    try {
      const db = new DatabaseSync(data('posts.db'), { readOnly: true });
      done = new Set(db.prepare('SELECT DISTINCT query FROM post_queries WHERE error IS NULL').all().map((x) => x.query));
      db.close();
    } catch {}
    const plan = await fresh('company-plan.js');
    const ccfg = plan.loadConfig();
    return {
      posts: names.filter((n) => !done.has(n)).length,
      companySearches: plan.plan(cs.queryStats(), ccfg).filter((x) => x.status === 'pending').length,
      aboutPages: (await cs.toEnrich(ccfg.defaults?.enrichMinScore ?? 30, 100000)).length,
      peopleCompanies: (await ps.toVisit(pcfg, 100000)).length,
    };
  }, { maxAgeMs: 30000 }));

  // invitations today: sent + planned
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  const end = new Date(day.getTime() + 86400000);
  const sent = ps.db.prepare(`SELECT q.done_at AS at, q.source, q.state, q.path, p.name, q.person_key FROM connect_queue q LEFT JOIN people p USING (person_key)
    WHERE q.state IN ${inv.sql(inv.ANSWERABLE)} AND q.done_at >= ? ORDER BY q.done_at`).all(day.toISOString());
  const planned = ps.db.prepare(`SELECT q.not_before AS at, q.source, p.name, q.person_key, q.reason FROM connect_queue q LEFT JOIN people p USING (person_key)
    WHERE q.state IN ${inv.sql(inv.IN_QUEUE)} AND q.source = 'fill' ORDER BY q.not_before`).all().filter((r) => !r.at || r.at < end.toISOString());
  const waiting = ps.db.prepare(`SELECT source, count(*) n FROM connect_queue WHERE state = 'queued' AND source <> 'fill' GROUP BY source`).all();
  const counts = ps.connectCounts(login);
  const plan = await safe(() => cp.todayTarget(login), {});

  return {
    at: new Date().toISOString(),
    hold: json(data('pause.json')),
    problems: await safe(() => memo('ops.problems', codeStamp(), async () => (await fresh('problems.js')).problems(), { maxAgeMs: 15000 }), []),
    quiet: q ? { label: q.label, until: q.until } : null,
    minutesToQuiet: Number.isFinite(toQuiet) ? toQuiet : null,
    login,
    cooldown: pace.cooldown(login),
    connectLimit: cp.connectLimit(login),
    peopleLimit: pace.peopleLimit(login),
    // every login: its state, what it is doing and since when (src/logins/state.js)
    logins: await safe(async () => (await fresh('logins/cards.js')).cards(), []),
    overlaps: await safe(async () => ps.owner.openOverlaps(), 0),
    system: { pid: pidOf(logins.systemLock) },
    // the control plane: this login's worker starts all its browser work from the queue (docs/design/control-plane.md)
    runner: { pid: login ? pidOf(logins.lockOf(login)) : null, log: tail(data('control.log'), 16), pending, conductor: true },
    fill: { pid: login ? pidOf(logins.lockOf(login)) : null, cfg: pcfg.fill ?? {}, log: tail(data('control.log'), 40).filter((l) => /fill|invite/.test(l)).slice(-6) },
    queue: await safe(async () => {
      const Q = await import(pathToFileURL(path.join(root, 'src', 'control', 'queue.js')).href);
      const plan = (await fresh('scheduler.js')).plan(login);
      return { running: Q.running(login), queued: Q.queued(login).slice(0, 12), recent: Q.recent(10, login), plan: plan.nextRuns() };
    }),
    invitations: {
      today: counts.today,
      week: counts.week,
      caps: { day: pcfg.connectPerDay ?? 25, week: pcfg.connectPerWeek ?? 90, fill: pcfg.fill?.perDay ?? null },
      networkPlan: plan.target ?? null,
      guard: plan.guard?.note ?? null,
      sent,
      planned,
      waiting: Object.fromEntries(waiting.map((r) => [r.source, r.n])),
    },
    outreach: await safe(async () => (await fresh('outreach/store.js')).stats()),
    today: await safe(async () => (await fresh('outreach/store.js')).today()),
    // acceptance check (src/tasks/accept-check.js): verdicts so far and how many are due a check
    acceptance: await safe(async () => {
      const a = inv.acceptance(ps.db);
      const due = (await fresh('tasks/accept-check.js')).dueChecks(ps).length;
      return { accepted: a.connected, pending: a.pending, notAccepted: a.gone, unknown: a.unknown, decided: a.decided, read: a.read, due, rate: a.rate == null ? null : Math.round(100 * a.rate) };
    }),
    quota: await safe(() => qt.summary(login)),
    // account coverage (docs/design/account-coverage.md): contacted accounts per ladder stage
    coverage: await safe(async () => {
      // one computation for both views: contacted accounts, and the Focus tier
      const all = await (await fresh('accounts/ladder.js')).compute({ include: 'all' });
      const r = { ...all, accounts: all.accounts.filter((a) => a.counts.invited || a.counts.queued || a.counts.accepted) };
      const f = { ...all, accounts: all.accounts.filter((a) => a.tier === 'focus') };
      // today's invitations by allocator tier (sent or planned today)
      const pst = await fresh('people-store.js');
      const day0 = new Date();
      day0.setHours(0, 0, 0, 0);
      const day1 = new Date(day0.getTime() + 86400000);
      const tiers = { focus: 0, watch: 0, explore: 0, other: 0 };
      for (const q of pst.db.prepare(`SELECT reason, source FROM connect_queue WHERE (done_at >= ? AND done_at < ?) OR (state = 'queued' AND not_before >= ? AND not_before < ?)`).all(day0.toISOString(), day1.toISOString(), day0.toISOString(), day1.toISOString())) {
        const t = String(q.reason ?? '').match(/^allocator: ([a-z]+)/)?.[1];
        tiers[t in tiers ? t : 'other']++;
      }
      const focus = { today: tiers, total: f.accounts.length, approved: f.accounts.filter((a) => a.decision === 'approved').length, byStage: f.stages.map((_, i) => f.accounts.filter((a) => a.stage === i).length) };
      return { stages: r.stages, byStage: r.stages.map((_, i) => r.accounts.filter((a) => a.stage === i).length), accounts: r.accounts.length, accepted: r.accounts.reduce((n, a) => n + a.counts.accepted, 0), focus };
    }),
    // allowance pacer: today's targets with catch-up, and how each allowance stands against its pace
    allowances: await safe(async () => (await fresh('control/allowances.js')).summary(login)),
    pages: { today: cs.viewsToday(login), budget: pcfg.dailyPageBudget ?? null },
    nowLog: tail(data('now.log'), 8),
  };
}
