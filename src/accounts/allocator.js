// The invitation allocator (docs/design/campaign-system.md "Who we approach"; the tiers: docs/design/account-coverage.md).
// The daily fill still decides how many invitations go out today and when (allowance pacer, spacing, quiet windows); the
// allocator decides WHO. At every company one person at a time (turn.js): the decision-maker first, the next one when the
// first has not accepted within 14 days or never answered, three people at most, then 90 days of rest.
//   Focus 60%, Watch 25% (a fresh signal first), Explore 15% (at random). A tier with nobody to invite passes its share on.
// NA / EU / AU only; paused, disqualified and resting accounts are skipped, and so is a company whose show is too close.
// Every choice is written to allocator_log with P(accept) for that kind of person, learned from our own invitations
// (Beta-binomial, prior 0.3).
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const DAY = 86400000;
const { turnOf, whyWait, PLACE, RULE } = await import('./turn.js' + new URL(import.meta.url).search);
export { PLACE, whyWait };
export const ROLE_VALUE = { DM: 1, CH: 0.8, IN: 0.5, CO: 0.2 };

export function config() {
  const d = { enabled: true, shares: { focus: 0.6, watch: 0.25, explore: 0.15 }, onePerson: {}, prior: 0.3, priorWeight: 10, watchSignalDays: 30 };
  try {
    return { ...d, ...(JSON.parse(readFileSync(path.join(root, 'config', 'accounts.json'), 'utf8')).allocator ?? {}) };
  } catch {
    return d;
  }
}

const v = new URL(import.meta.url).search;
/** what a person did lately, and the account's show dates: used by nextForAccount, here and in the ladder */
export async function withTiming(cfg = config()) {
  const out = { ...cfg, personSignals: new Map(), windowDays: cfg.windowDays ?? 14 };
  try {
    out.personSignals = (await fresh('accounts/personsignals.js')).freshest();
  } catch {} // nothing read yet
  try {
    const [{ moment }, { readCopy }] = await Promise.all([import('../outreach/rules.js' + v), import('../outreach/copyfile.js' + v)]);
    const day = (n) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
    // an invitation accepted now would lead to a message nobody may send: 28 days before a show to 14 days after it
    out.showWindow = (a) => {
      const copy = readCopy(a.company_key);
      if (copy?.moment_ok) return null;
      const e = copy?.event?.starts_on ? copy.event : a.next_event;
      return e?.starts_on ? (moment(e, day(0))?.until ?? moment(e, day(out.windowDays))?.until ?? null) : null;
    };
  } catch {}
  return out;
}

/** P(accept) per slot from every invitation we've decided on (Beta-binomial with the prior) */
export function learnAccept(rows, cfg = config()) {
  const t = {};
  // until a complete read of your connections nobody is proven "not accepted", and learning from the yes answers alone would flatter every slot
  if (!rows.some((a) => a.counts?.notAccepted)) rows = [];
  for (const a of rows) for (const p of a.people) {
    if (!['accepted', 'not_accepted', 'unanswered'].includes(p.state) || !p.invited_at) continue;
    t[p.slot] ??= { yes: 0, no: 0 };
    if (p.state === 'accepted') t[p.slot].yes++;
    else t[p.slot].no++;
  }
  const out = {};
  for (const s of ['DM', 'CH', 'IN', 'CO']) {
    const { yes = 0, no = 0 } = t[s] ?? {};
    out[s] = { p: (yes + cfg.prior * cfg.priorWeight) / (yes + no + cfg.priorWeight), yes, no };
  }
  return out;
}

// People tabs list anyone who names the company (speakers, ambassadors, founders of other things): does the headline
// tie the person to this account? 'match' (names it), 'other' (clearly at another organisation), 'unknown'
const GENERIC = new Set(['expo', 'summit', 'conference', 'conferences', 'event', 'events', 'the', 'and', 'world', 'international', 'group', 'show', 'festival', 'congress', 'forum', 'exhibition', 'limited', 'ltd', 'inc', 'llc', 'management', 'media', 'global', 'live', 'week', 'awards', 'tech', 'technology']);
// everyday words that half the headlines in the industry carry: one of them alone does not tie a person to a show
const COMMON = new Set(['smart', 'city', 'learning', 'digital', 'business', 'retail', 'national', 'cloud', 'marketing', 'data', 'energy', 'health', 'food', 'art', 'community', 'commerce', 'professional', 'production', 'technologies', 'investor', 'private', 'healthcare', 'packaging', 'manufacturing', 'advanced', 'supply', 'chain', 'logistics', 'banking', 'sales', 'b2b', 'life', 'microsoft']);
const ORGANISERS = config().organisers ?? {}; // the company behind a show, when its name differs (config/accounts.json)
export function affiliation(p, a) {
  const h = String(p.title ?? '').toLowerCase();
  const full = String(a.name ?? '').toLowerCase().replace(/[,.]?\s*\b(ltd|limited|inc|llc)\b\.?/g, '').trim();
  if (full.length >= 8 && h.includes(full)) return 'match';
  if ((ORGANISERS[a.company_key ?? a.key] ?? []).some((o) => h.includes(o.toLowerCase()))) return 'match';
  const words = String(a.name ?? '').toLowerCase().replace(/[^a-z0-9& ]+/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !GENERIC.has(w));
  const acronym = String(a.name ?? '').split(/\s+/).filter((w) => /^[A-Z]/.test(w)).map((w) => w[0]).join('').toLowerCase();
  const hits = [...new Set(words)].filter((w) => new RegExp(`\\b${w.replace(/[^a-z0-9]/g, '')}\\b`).test(h));
  if (hits.length >= 2 || hits.some((w) => !COMMON.has(w)) || (hits.length && words.length === 1) || (acronym.length >= 3 && new RegExp(`\\b${acronym}\\b`).test(h))) return 'match';
  if (/(?:\bat\s+|@\s*)[a-z0-9]/i.test(h) || /\b(founder|ceo|owner|director)\s+(en|bei|chez)\s+[a-z]/i.test(h) || /\b(founder|ceo|owner|partner|director)\b[^|]*,\s*[a-z]/i.test(h)) return 'other';
  return 'unknown';
}

/** whose turn it is at this account (turn.js), with what the allocator knows about its people */
export const turn = (a, cfg = config(), opts = {}) => turnOf(a, { rule: cfg.onePerson, affiliation, signals: cfg.personSignals, ...opts });

/** the next invitation for one account, or why there is none now: { person, wave (1 to 3), slot, place } | { why } */
export function nextForAccount(a, pAcc, cfg = config(), now = Date.now()) {
  if (a.closed) return { why: a.where.label };
  if (a.deal) return { why: 'a deal is open' };
  if (a.email?.side === 'email') return { why: `cold email has this company: ${a.email.why}` };
  if (a.status !== 'active') return { why: a.status };
  if (!a.campaign || a.campaign.state !== 'running') return { why: a.campaign ? 'its campaign is paused' : 'in no campaign' };
  if (a.hold) return { why: `your decision first: ${a.hold}` }; // data/copy/<slug>.json `hold`
  const t = turn(a, cfg, { now });
  if (t.state !== 'invite') return { why: t.why ?? whyWait(t), turn: t };
  const window = cfg.showWindow?.(a);
  if (window) return { why: `their show is too close: no invitation until ${window}`, window };
  const p = { ...t.person, signal: cfg.personSignals?.get(t.person.person_key) ?? null };
  const pa = pAcc[p.slot]?.p ?? cfg.prior;
  return { person: p, slot: p.slot, place: t.place, wave: t.n, turn: t, p_accept: Math.round(pa * 1000) / 1000, ev: Math.round(ROLE_VALUE[p.slot] * pa * 1000) / 1000 };
}

/** planned invitations that are no longer the right ones (another person's turn, a company that rests): their keys */
export async function stalePlans(login = null) {
  const cfg = await withTiming();
  const [ladder, ps] = await Promise.all([fresh('accounts/ladder.js'), fresh('people-store.js')]);
  const by = new Map((await ladder.compute({ include: 'all', nocache: true })).accounts.map((a) => [a.company_key, a]));
  return ps.db.prepare("SELECT person_key, company_key FROM connect_queue WHERE state = 'queued' AND source = 'fill' AND (? IS NULL OR login = ?)").all(login, login).filter((r) => {
    const a = by.get(r.company_key);
    if (!a) return true;
    const t = turn(a, cfg, { planned: false });
    return a.closed || a.deal || a.email?.side === 'email' || a.status !== 'active' || a.campaign?.state !== 'running' || !fits(a, cfg) || t.state !== 'invite' || t.person.person_key !== r.person_key;
  }).map((r) => r.person_key);
}
/** the offer is for companies that run events: suppliers to them are not invited (config allocator.types) */
const fits = (a, cfg) => !cfg.types?.length || a.tier === 'focus' || cfg.types.includes(a.type);

/** choose up to n invitations for today, by tier share with fallback; excludeCompanies = invited or planned today */
/** login: who will invite; only at companies it works or nobody works yet, and nobody another login holds */
export async function allocate(n, { excludeCompanies = new Set(), log = () => {}, login = null } = {}) {
  const cfg = await withTiming();
  const [ladder, as] = await Promise.all([fresh('accounts/ladder.js'), fresh('accounts/store.js')]);
  const r = await ladder.compute({ include: 'all', nocache: true });
  const pAcc = learnAccept(r.accounts, cfg);
  const now = Date.now();

  // three people without an answer: the company rests (status 'cold' until the date), then the next round starts
  for (const a of r.accounts) {
    if (a.status !== 'active') continue;
    const t = turn(a, cfg, { now });
    if (t.state !== 'rest') continue;
    as.update(a.company_key, { status: 'cold', status_reason: `${t.tried.length} people without an answer`, cold_until: t.until });
    a.status = 'cold';
  }
  // Cold accounts whose rest is over come back
  for (const a of r.accounts) {
    if (a.status === 'cold' && a.cold_until && new Date(a.cold_until).getTime() < now) {
      as.update(a.company_key, { status: 'active', status_reason: null });
      a.status = 'active';
    }
  }

  // research signals in the last watchSignalDays put a Watch account first
  let fresh_ = new Set();
  try {
    const rs = await fresh('accounts/research.js');
    const since = new Date(now - cfg.watchSignalDays * DAY).toISOString();
    fresh_ = new Set(rs.db.prepare(`SELECT DISTINCT company_key FROM signals WHERE at >= ? AND type LIKE 'urgency.%' OR (at >= ? AND type = 'event.launch')`).all(since, since).map((x) => x.company_key));
  } catch {}

  // fast lane (Focus): a fresh, dated signal of real timing moves the account to the front of today's Focus picks
  // (a deadline extension or few stands left, funding / acquisition / expansion news, a sponsorship or commercial hire)
  let hot = new Map();
  try {
    const rs = await fresh('accounts/research.js');
    const since = new Date(now - (cfg.hotDays ?? 14) * DAY).toISOString();
    const types = cfg.hotTypes ?? ['urgency.inventory_left', 'urgency.extended_deadline', 'news.funding', 'news.expansion', 'hiring.sponsorship', 'hiring.commercial'];
    const rows = rs.db.prepare(`SELECT company_key, type, evidence FROM signals WHERE at >= ? AND type IN (${types.map(() => '?').join(',')}) ORDER BY at DESC`).all(since, ...types);
    for (const x of rows) if (!hot.has(x.company_key)) hot.set(x.company_key, `${x.type.split('.')[1].replace('_', ' ')}: ${String(x.evidence).slice(0, 70)}`);
  } catch {}

  // people outside NA / EU / AU are never invited (a person's own location; unknown is kept)
  const rg = await fresh('regions.js');
  for (const a of r.accounts) a.people = a.people.filter((p) => p.state !== 'known' || !p.location || ['NA', 'EU', 'AU'].includes(rg.regionOf(p.location) ?? 'NA'));
  if (login) {
    const held = (await fresh('people-store.js')).owner;
    const other = new Set(held.heldByOthers(login));
    for (const a of r.accounts) a.people = a.people.filter((p) => p.state !== 'known' || !other.has(p.person_key));
  }
  const lists = { focus: [], watch: [], explore: [] };
  const skipped = {};
  const tooClose = [];
  for (const a of r.accounts) {
    if (excludeCompanies.has(a.company_key)) continue;
    if (!fits(a, cfg)) {
      skipped['not an event organiser'] = (skipped['not an event organiser'] ?? 0) + 1;
      continue;
    }
    if (login && a.login && a.login !== login) continue; // another login works it
    if (login && a.campaign?.login && a.campaign.login !== login) continue; // its campaign sends from another login
    // a fit warning (student, region, consumer) keeps an account out of the plan; Focus means the team kept it
    if (a.tier !== 'focus' && (a.warnings ?? []).some((w) => !/^dormant/.test(w))) {
      skipped['fit warning'] = (skipped['fit warning'] ?? 0) + 1;
      continue;
    }
    const ch = nextForAccount(a, pAcc, cfg, now);
    if (!ch.person) {
      if (ch.window) tooClose.push(`${a.name} (until ${ch.window})`);
      const why = ch.window ? 'their show is too close' : ch.turn ? ch.turn.state : a.email?.side === 'email' ? 'cold email has it' : a.hold ? 'your decision first' : ch.why;
      skipped[why] = (skipped[why] ?? 0) + 1;
      continue;
    }
    const prio = a.tier === 'focus' ? (hot.has(a.company_key) ? 1 : 0) : fresh_.has(a.company_key) ? 1 : 0;
    lists[a.tier].push({ ...ch, account: a, prio, hot: a.tier === 'focus' ? hot.get(a.company_key) ?? null : null });
  }
  // best first: Focus by top rank, fresh signal, then expected value (rank breaks ties); Watch by fresh signal, then expected value, then rank
  const top = (x) => Number((x.account.rank ?? 999) <= (cfg.topFirst ?? 0)); // the team's top accounts go first (config allocator.topFirst)
  lists.focus.sort((x, y) => top(y) - top(x) || y.prio - x.prio || y.ev - x.ev || (x.account.rank ?? 999) - (y.account.rank ?? 999));
  lists.watch.sort((x, y) => y.prio - x.prio || y.ev - x.ev || (x.account.rank ?? 999) - (y.account.rank ?? 999));

  lists.explore.sort(() => Math.random() - 0.5); // the part that learns: no preference

  // shares: Focus gets the rounding, its unused share passes down
  const want = { focus: Math.round(n * cfg.shares.focus), watch: Math.round(n * cfg.shares.watch) };
  want.focus = Math.min(n, Math.max(want.focus, n - want.watch - Math.floor(n * cfg.shares.explore)));
  const picks = [];
  const take = (tier, k) => {
    const out = lists[tier].splice(0, Math.max(0, k));
    for (const x of out) picks.push({ ...x, tier });
    return out.length;
  };
  const gotF = take('focus', want.focus);
  const gotW = take('watch', want.watch + (want.focus - gotF));
  // what nobody took goes round again, best tier first
  const gotE = take('explore', n - gotF - gotW);
  const again = take('focus', n - gotF - gotW - gotE);
  const explore = n - gotF - gotW - gotE - again - take('watch', n - gotF - gotW - gotE - again);
  if (tooClose.length) log(`allocator: ${tooClose.length} account(s) skipped, their show is too close: ${tooClose.slice(0, 6).join(', ')}${tooClose.length > 6 ? ' and more' : ''}`);
  log(`allocator: ${n} today → Focus ${gotF + again}/${want.focus}, Watch ${gotW}/${want.watch}, Explore ${gotE}${explore ? `, ${explore} with nobody to invite` : ''}; P(accept) DM ${pAcc.DM.p.toFixed(2)} CH ${pAcc.CH.p.toFixed(2)} IN ${pAcc.IN.p.toFixed(2)}`);
  return { picks, explore, pAcc, skipped, available: { focus: lists.focus.length + gotF + again, watch: lists.watch.length + gotW, explore: lists.explore.length + gotE } };
}

const cfgMax = () => config().onePerson?.maxPeople ?? RULE.maxPeople;
/** queue the picks as fill invitations (the fill spreads them over the day) and log each choice */
export async function queuePicks(picks, login = null) {
  const [ps, as, work] = await Promise.all([fresh('people-store.js'), fresh('accounts/store.js'), fresh('logins/work.js')]);
  const keys = [];
  const now = new Date().toISOString();
  for (const x of picks) {
    const p = x.person;
    if (ps.db.prepare('SELECT 1 FROM connect_queue WHERE person_key = ?').get(p.person_key)) continue; // already invited or planned
    if (login && (await work.assign(x.account.company_key, login)) !== login) continue; // unassigned until now, and it went to another login
    const r = ps.queueConnect(p.person_key, { login, source: 'fill', score: Math.round(x.ev * 100), company_key: x.account.company_key, reason: `allocator: ${x.tier} wave ${x.wave} ${x.slot} at ${x.account.name} (${PLACE[x.place]}, person ${x.wave} of ${cfgMax()}, P ${x.p_accept})${p.signal ? ` [first in ${x.slot}: ${p.signal.type.replace('person.', '')} ${String(p.signal.at).slice(0, 10)}]` : ''}${x.hot ? ` [fresh signal: ${x.hot}]` : ''}` });
    if (!r.ok || r.state !== 'queued') continue;
    ps.db.prepare('UPDATE connect_queue SET wave = ?, slot = ? WHERE person_key = ?').run(x.wave, x.slot, p.person_key);
    as.db.prepare('INSERT INTO allocator_log (at, person_key, company_key, tier, wave, slot, expected_value, p_accept, reason, arm, login) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(now, p.person_key, x.account.company_key, x.tier, x.wave, x.slot, x.ev, x.p_accept, `${p.name} (${p.title ?? ''})${p.signal ? ` · ${p.signal.type.replace('person.', '')} ${String(p.signal.at).slice(0, 10)}` : ''}`.slice(0, 200), null, r.login);
    as.event(x.account.company_key, 'invite-planned', `person ${x.wave}: ${p.name} (${x.slot}${p.title ? ', ' + p.title.slice(0, 60) : ''})`);
    keys.push(p.person_key);
  }
  return keys;
}
