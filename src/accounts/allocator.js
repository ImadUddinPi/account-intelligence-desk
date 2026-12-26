// The invitation allocator (docs/design/account-coverage.md §4–5, Phase E). It replaces the random choice in the daily
// fill: the fill still decides how many invitations go out today and when (allowance pacer, spacing, quiet windows);
// the allocator decides WHO, by tier:
//   Focus 60%  multi-threading by waves: 1 champion → 2 decision-maker (after an acceptance or 5 days) → 3 another
//              function (after the DM accepted or 10 days) → 4 fill to the size-band target
//   Watch 25%  one thread per account (champion or decision-maker), accounts with a fresh signal first
//   Explore 15% the old random pick (network-score candidates), the control group for learning
// A tier with nothing eligible passes its share on (Focus → Watch → Explore), so nothing is wasted.
// Hard rules: one invitation per account per day, at most 2 open (pending + queued) per account, NA/EU/AU accounts
// only, paused / disqualified / cold accounts skipped. Two unanswered and nothing accepted makes an account Cold
// (rests 45 days). Every choice is written to allocator_log with its expected value, for the learning loop (Phase F).
// Expected value = role value (DM 1.0, CH 0.8, IN 0.5, CO 0.2) × the coverage gap it closes × P(accept), where
// P(accept) per slot is learned from our own invitations (Beta-binomial, prior 0.3).
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const DAY = 86400000;
export const ROLE_VALUE = { DM: 1, CH: 0.8, IN: 0.5, CO: 0.2 };

export function config() {
  const d = { enabled: true, shares: { focus: 0.6, watch: 0.25, explore: 0.15 }, maxOpenPerAccount: 2, waveDays: { dm: 5, second: 10 }, coldAfterUnanswered: 2, coldDays: 45, prior: 0.3, priorWeight: 10, watchSignalDays: 30 };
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

/** experiment arm for an account: 'ch-first' | 'dm-first' (stable hash), or null when the experiment is off or over */
export function experimentArm(key, cfg = config()) {
  const e = cfg.experiments?.firstThread;
  if (!e?.enabled || (e.until && new Date(e.until) < new Date())) return null;
  let h = 0;
  for (const ch of String(key)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 2 ? 'dm-first' : 'ch-first';
}

/** the next invitation for one account (or null with a reason): { person, wave, slot, ev } */
export function nextForAccount(a, pAcc, cfg = config(), now = Date.now()) {
  if (a.status !== 'active') return { why: a.status };
  if (a.hold) return { why: `your decision first: ${a.hold}` }; // data/copy/<slug>.json `hold`
  const c = a.counts;
  if (a.slots.DM === 'accepted' && c.accepted >= a.target) return { why: 'covered' };
  if (c.pending + c.queued >= cfg.maxOpenPerAccount) return { why: `${c.pending + c.queued} open` };
  const window = cfg.showWindow?.(a);
  if (window) return { why: `their show is too close: no invitation until ${window}`, window };
  const AFF = { match: 2, unknown: 1, other: 0 };
  const early = !c.invited && !c.queued;
  const known = a.people
    .filter((p) => p.state === 'known' && String(p.person_key).startsWith('in/'))
    .map((p) => ({ ...p, aff: affiliation(p, a) }))
    // the first threads must be real insiders: someone clearly at another organisation waits for later waves as a connector
    .filter((p) => p.aff !== 'other' || (!early && p.slot === 'CO'))
    .map((p) => ({ ...p, score: (p.score ?? 0) + AFF[p.aff] * 20, signal: cfg.personSignals?.get(p.person_key) ?? null }));
  if (!known.length) return { why: 'nobody left to invite' };
  const invited = a.people.filter((p) => p.invited_at).map((p) => new Date(p.invited_at).getTime());
  const first = invited.length ? Math.min(...invited) : null;
  const days = first ? (now - first) / DAY : 0;
  const acceptedAny = c.accepted > 0;
  const dmTouched = ['accepted', 'pending', 'queued', 'unanswered', 'unknown', 'not_accepted'].includes(a.slots.DM);
  // within a slot, whoever posted or changed jobs lately goes first
  const best = (slot) => known.filter((p) => p.slot === slot).sort((x, y) => !!y.signal - !!x.signal || (y.score ?? 0) - (x.score ?? 0))[0] ?? null;
  const micro = a.size_band === 'micro';
  const pick = (p, wave) => p && { person: p, wave, slot: p.slot };
  // Champion-first gate: a decision-maker is only invited once someone at the company (a champion or another insider) is
  // already connected, so the decision-maker sees a mutual connection. The one exception is a tiny company where, after
  // the people searches, no champion or insider exists at all (the owner is the only person to reach).
  const gate = cfg.championGate ?? { enabled: true, slots: ['CH', 'IN'], exemptMicroAfterPasses: 2 };
  const championReady = a.people.some((p) => p.state === 'accepted' && (gate.slots ?? ['CH', 'IN']).includes(p.slot));
  const noChampionExists = !a.people.some((p) => ['CH', 'IN'].includes(p.slot) && p.state !== 'not_accepted');
  const dmOk = gate.enabled === false || championReady || (micro && noChampionExists && (a.people_passes ?? 0) >= (gate.exemptMicroAfterPasses ?? 2));
  const bestDM = () => (dmOk ? best('DM') : null);
  let choice = null;
  if (a.tier === 'watch') {
    // one thread only, until the account is promoted
    if (c.invited || c.accepted || c.queued) return { why: 'watch: one thread already' };
    choice = pick(best('CH') ?? best('IN') ?? bestDM(), 1);
    if (!choice && best('DM')) return { why: 'watch: waiting for a champion before any decision-maker' };
  } else if (!c.invited && !c.queued) {
    // wave 1: the champion (in a micro company, or with no champion known, the owner / decision-maker).
    // Experiment (Phase F): half the Focus accounts, fixed by a hash of the account, open with the decision-maker
    const arm = experimentArm(a.company_key, cfg);
    if (arm === 'dm-first' && dmOk) choice = pick(best('DM') ?? best('CH') ?? best('IN'), 1);
    else choice = pick(best('CH') ?? best('IN') ?? bestDM(), 1);
    if (!choice && best('DM')) return { why: 'waiting for a champion before any decision-maker (mutual connection first)' };
    if (choice) choice.arm = arm;
  } else if (!dmTouched && best('DM')) {
    // wave 2: the decision-maker, only once a champion / insider is connected (the gate above); the old timer is gone
    if (dmOk) choice = pick(best('DM'), 2);
    else {
      // meanwhile keep adding champions and insiders, so a connection appears sooner
      const alt = best('CH') ?? best('IN');
      if (alt && c.pending + c.queued < cfg.maxOpenPerAccount) choice = pick(alt, 1);
      else return { why: 'wave 2 (decision-maker) waits for a champion to accept' };
    }
  } else if (a.slots.DM === 'accepted' || days >= cfg.waveDays.second) {
    // waves 3–4: another function, then fill to target by role value
    const usedFn = new Set(a.people.filter((p) => p.invited_at).map((p) => p.function).filter(Boolean));
    const order = known.filter((p) => p.slot !== 'CO').sort((x, y) => Number(usedFn.has(x.function)) - Number(usedFn.has(y.function)) || ROLE_VALUE[y.slot] - ROLE_VALUE[x.slot] || !!y.signal - !!x.signal || (y.score ?? 0) - (x.score ?? 0));
    const p = order[0] ?? (c.accepted >= 1 ? known.filter((x) => x.slot === 'CO').sort((x, y) => (y.score ?? 0) - (x.score ?? 0))[0] : null);
    choice = pick(p, usedFn.has(p?.function) ? 4 : 3);
  } else return { why: `wave 3 after the DM accepts or day ${cfg.waveDays.second}` };
  if (!choice) return { why: 'no one fits the next wave' };
  const gap = Math.max(0.2, (a.target - c.accepted) / a.target);
  const pa = pAcc[choice.slot]?.p ?? cfg.prior;
  choice.p_accept = Math.round(pa * 1000) / 1000;
  choice.ev = Math.round(ROLE_VALUE[choice.slot] * gap * pa * 1000) / 1000;
  return choice;
}

/** choose up to n invitations for today, by tier share with fallback; excludeCompanies = invited or planned today */
/** login: who will invite; only at companies it works or nobody works yet, and nobody another login holds */
export async function allocate(n, { excludeCompanies = new Set(), log = () => {}, login = null } = {}) {
  const cfg = await withTiming();
  const [ladder, as] = await Promise.all([fresh('accounts/ladder.js'), fresh('accounts/store.js')]);
  const r = await ladder.compute({ include: 'all', nocache: true });
  const pAcc = learnAccept(r.accounts, cfg);
  const now = Date.now();

  // Cold: the playbook ran out (2+ unanswered, nothing accepted) — rest 45 days, then other roles
  for (const a of r.accounts) {
    if (a.tier === 'explore' || a.status !== 'active') continue;
    if (a.counts.unanswered >= cfg.coldAfterUnanswered && !a.counts.accepted && !a.counts.pending) {
      as.update(a.company_key, { status: 'cold', status_reason: `${a.counts.unanswered} unanswered, none accepted`, cold_until: new Date(now + cfg.coldDays * DAY).toISOString() });
      a.status = 'cold';
    }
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
  const lists = { focus: [], watch: [] };
  const skipped = {};
  const tooClose = [];
  for (const a of r.accounts) {
    if (!['focus', 'watch'].includes(a.tier) || excludeCompanies.has(a.company_key)) continue;
    if (login && a.login && a.login !== login) continue; // another login works it
    // a fit warning (student, region, consumer) keeps a Watch account out of the plan; Focus means the team kept it
    if (a.tier === 'watch' && (a.warnings ?? []).some((w) => !/^dormant/.test(w))) {
      skipped['fit warning'] = (skipped['fit warning'] ?? 0) + 1;
      continue;
    }
    const ch = nextForAccount(a, pAcc, cfg, now);
    if (!ch.person) {
      if (ch.window) tooClose.push(`${a.name} (until ${ch.window})`);
      skipped[ch.why.replace(/\d+/g, 'n')] = (skipped[ch.why.replace(/\d+/g, 'n')] ?? 0) + 1;
      continue;
    }
    const prio = a.tier === 'watch' ? (fresh_.has(a.company_key) ? 1 : 0) : hot.has(a.company_key) ? 1 : 0;
    lists[a.tier].push({ ...ch, account: a, prio, hot: a.tier === 'focus' ? hot.get(a.company_key) ?? null : null });
  }
  // best first: Focus by top rank, fresh signal, then expected value (rank breaks ties); Watch by fresh signal, then expected value, then rank
  const top = (x) => Number((x.account.rank ?? 999) <= (cfg.topFirst ?? 0)); // the team's top accounts go first (config allocator.topFirst)
  lists.focus.sort((x, y) => top(y) - top(x) || y.prio - x.prio || y.ev - x.ev || (x.account.rank ?? 999) - (y.account.rank ?? 999));
  lists.watch.sort((x, y) => y.prio - x.prio || y.ev - x.ev || (x.account.rank ?? 999) - (y.account.rank ?? 999));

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
  const explore = n - gotF - gotW;
  if (tooClose.length) log(`allocator: ${tooClose.length} account(s) skipped, their show is too close: ${tooClose.slice(0, 6).join(', ')}${tooClose.length > 6 ? ' and more' : ''}`);
  log(`allocator: ${n} today → Focus ${gotF}/${want.focus}, Watch ${gotW}/${want.watch}, Explore ${explore}; P(accept) DM ${pAcc.DM.p.toFixed(2)} CH ${pAcc.CH.p.toFixed(2)} IN ${pAcc.IN.p.toFixed(2)}`);
  return { picks, explore, pAcc, skipped, available: { focus: lists.focus.length + gotF, watch: lists.watch.length + gotW } };
}

/** queue the picks as fill invitations (the fill spreads them over the day) and log each choice */
export async function queuePicks(picks, login = null) {
  const [ps, as, work] = await Promise.all([fresh('people-store.js'), fresh('accounts/store.js'), fresh('logins/work.js')]);
  const keys = [];
  const now = new Date().toISOString();
  for (const x of picks) {
    const p = x.person;
    if (ps.db.prepare('SELECT 1 FROM connect_queue WHERE person_key = ?').get(p.person_key)) continue; // already invited or planned
    if (login && (await work.assign(x.account.company_key, login)) !== login) continue; // unassigned until now, and it went to another login
    const r = ps.queueConnect(p.person_key, { login, source: 'fill', score: Math.round(x.ev * 100), company_key: x.account.company_key, reason: `allocator: ${x.tier} wave ${x.wave} ${x.slot} at ${x.account.name} (EV ${x.ev}, P ${x.p_accept})${p.signal ? ` [first in ${x.slot}: ${p.signal.type.replace('person.', '')} ${String(p.signal.at).slice(0, 10)}]` : ''}${x.hot ? ` [fresh signal: ${x.hot}]` : ''}` });
    if (!r.ok || r.state !== 'queued') continue;
    ps.db.prepare('UPDATE connect_queue SET wave = ?, slot = ? WHERE person_key = ?').run(x.wave, x.slot, p.person_key);
    as.db.prepare('INSERT INTO allocator_log (at, person_key, company_key, tier, wave, slot, expected_value, p_accept, reason, arm, login) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(now, p.person_key, x.account.company_key, x.tier, x.wave, x.slot, x.ev, x.p_accept, `${p.name} (${p.title ?? ''})${p.signal ? ` · ${p.signal.type.replace('person.', '')} ${String(p.signal.at).slice(0, 10)}` : ''}`.slice(0, 200), x.tier === 'focus' ? x.arm ?? null : null, r.login);
    as.event(x.account.company_key, 'invite-planned', `wave ${x.wave}: ${p.name} (${x.slot}${p.title ? ', ' + p.title.slice(0, 60) : ''})`);
    keys.push(p.person_key);
  }
  return keys;
}
