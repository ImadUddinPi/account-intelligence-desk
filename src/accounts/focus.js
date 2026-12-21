// Focus 50 (docs/design/account-coverage.md §2.1, §3.4–3.5, Phase C). Pure: no pages.
//
// Tiers, recomputed by refresh() (hourly from the conductor, and after every team decision):
//   focus    the team's approved accounts first, then the best of the rest by rank score up to the cap (50).
//            Unapproved Focus accounts are "provisional": the system works them so nothing waits for a person.
//   watch    the next best of the research pool (about 150), plus accounts the team set aside for a while
//   explore  everything else (no row needed)
//
// Rank score = need score; for a company not researched yet, its missing research factors (capacity, inventory,
// timing, value) are filled with the average of the researched companies (empirical Bayes), so an unknown company
// is ranked "as an average researched one" rather than as zero. The less we know, the closer it sits to the middle.
// Stability: a provisional Focus account only gives up its place to a challenger at least swapMargin points better,
// so the list doesn't churn as research arrives. Approved accounts are never swapped out without a person.
import { tx } from '../db.js';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const RESEARCH_FACTORS = ['capacity', 'inventory', 'timing', 'value'];
const DAY = 86400000;

/** fit warnings that lower the rank score and show in the approval queue: [{ text, penalty }] */
export function fitWarnings(company = {}, research = {}) {
  const out = [];
  const text = `${company.name ?? ''} ${company.tagline ?? ''} ${company.description ?? ''}`;
  const f = research.facts ?? {};
  const postsRun = (research.runs ?? []).find((r) => r.collector === 'li-posts' && r.ok);
  if (postsRun && (f.posts_read === 0 || (f.last_post_at && Date.now() - new Date(f.last_post_at).getTime() > 180 * 86400000)))
    out.push({ text: `dormant on LinkedIn${f.last_post_at ? ` (last post ${String(f.last_post_at).slice(0, 10)})` : ' (no posts)'}`, penalty: 10 });
  if (/\b(student|students|university|college|alumni|campus|harvard|oxford|cambridge university)\b/i.test(text)) out.push({ text: 'student or university event', penalty: 15 });
  if (/\b(africa|african|india|indian|asia|asian|apac|middle east|mena|arab|gulf|saudi|dubai|uae|qatar|china|japan|latam|latin america|brazil|nigeria|kenya|pakistan)\b/i.test(company.name ?? ''))
    out.push({ text: 'the event region in its name is outside NA / EU / AU', penalty: 10 });
  if (/\b(film festival|music festival|consumer show|comic con|wedding|bridal|beer festival|food festival|fan (event|festival))\b/i.test(text)) out.push({ text: 'looks like a consumer event', penalty: 10 });
  return out;
}

/** rank score per account; prior = mean factor values over researched accounts (a fixed prior until 10 are researched) */
export function rankScores(rows, cfg) {
  const done = rows.filter((a) => !a.need.provisional);
  const prior = {};
  for (const f of RESEARCH_FACTORS) {
    const vals = done.map((a) => a.need.factors.find((x) => x.factor === f)?.value ?? 0);
    const fallback = { capacity: 0.2, inventory: 0.2, timing: 0.4, value: 0.4 }[f];
    // shrink the observed mean towards the fallback while few are researched (weight n / (n + 10))
    const n = vals.length;
    const mean = n ? vals.reduce((a, b) => a + b, 0) / n : fallback;
    prior[f] = (n * mean + 10 * fallback) / (n + 10);
  }
  const w = cfg.weights;
  const out = new Map();
  for (const a of rows) {
    if (!a.need.provisional) {
      out.set(a.company_key, { score: a.need.score, expected: false });
      continue;
    }
    const s = a.need.factors.reduce((t, f) => t + f.weight * (RESEARCH_FACTORS.includes(f.factor) ? Math.max(prior[f.factor], f.value) : f.value), 0);
    out.set(a.company_key, { score: Math.round(100 * s * 10) / 10, expected: true });
  }
  return { scores: out, prior, researched: done.length };
}

/** recompute tiers and owners; returns a summary (changes are account events) */
export async function refresh({ say = () => {} } = {}) {
  const [ladder, as, poolM] = await Promise.all([fresh('accounts/ladder.js'), fresh('accounts/store.js'), fresh('accounts/pool.js')]);
  const cfg = poolM.config();
  const F = cfg.focus;
  const r = await ladder.compute({ include: 'all' });
  const meta = as.all();
  const now = Date.now();
  const nowIso = new Date().toISOString();
  const byKey = new Map(r.accounts.map((a) => [a.company_key, a]));
  // the pool, plus anything the team put in Focus by hand (an account with traction outside the pool)
  const { scores, prior, researched } = rankScores(r.accounts.filter((a) => a.pool || meta.get(a.company_key)?.tier === 'focus' || meta.get(a.company_key)?.decision === 'approved'), cfg);
  // fit warnings lower the rank score (dormant, student, out-of-region, consumer)
  const [rsW, csW] = await Promise.all([fresh('accounts/research.js'), fresh('company-store.js')]);
  const researchAll = rsW.everything();
  const cos = await csW.companiesByKey();
  for (const [k, s] of scores) {
    const w = fitWarnings(cos.get(k), researchAll.get(k));
    if (w.length) {
      s.score = Math.max(0, Math.round((s.score - w.reduce((t, x) => t + x.penalty, 0)) * 10) / 10);
      s.warnings = w.map((x) => x.text);
    }
  }

  // who may be in Focus: pool accounts (or anything the team approved), not disqualified, not resting after a rejection
  const resting = (m) => m?.decision === 'rejected' && m.cold_until && new Date(m.cold_until).getTime() > now;
  const eligible = [...scores.keys()].filter((k) => {
    const m = meta.get(k);
    return m?.status !== 'disqualified' && !resting(m) && byKey.has(k);
  });
  const order = eligible.sort((a, b) => scores.get(b).score - scores.get(a).score);
  const rankOf = new Map(order.map((k, i) => [k, i + 1]));

  // 1. approved first (cap applies to them too; extras beyond the cap stay approved but wait in the queue)
  const approved = order.filter((k) => meta.get(k)?.decision === 'approved');
  const focus = new Set(approved.slice(0, F.cap));
  // 2. keep current provisional Focus accounts unless clearly beaten (hysteresis)
  const free = F.cap - focus.size;
  const sitting = order.filter((k) => !focus.has(k) && meta.get(k)?.tier === 'focus' && meta.get(k)?.decision !== 'approved');
  const challengers = order.filter((k) => !focus.has(k) && !sitting.includes(k) && meta.get(k)?.decision !== 'approved');
  let keep = sitting.slice(0, free);
  let room = free - keep.length;
  const incoming = challengers.slice(0, room);
  room -= incoming.length;
  // swap the weakest sitting account for the strongest remaining challenger while the gap is at least swapMargin
  const rest = challengers.slice(incoming.length);
  keep.sort((a, b) => scores.get(a).score - scores.get(b).score);
  let swaps = 0;
  // an account with a fit warning has no protection: any better challenger takes its place
  const margin = (k) => (scores.get(k).warnings ? 0.01 : F.swapMargin);
  while (keep.length && rest.length && scores.get(rest[0]).score - scores.get(keep[0]).score >= margin(keep[0])) {
    keep.shift();
    incoming.push(rest.shift());
    swaps++;
  }
  for (const k of [...keep, ...incoming]) focus.add(k);
  // Watch: the next best (pool members and rested rejections), up to the watch size
  const watch = new Set(order.filter((k) => !focus.has(k)).slice(0, F.watch));
  for (const [k, m] of meta) if (m.decision === 'rejected' && m.status !== 'disqualified') watch.add(k);

  // 3. write tiers (events only for Focus changes; Watch moves quietly)
  let into = 0;
  let outof = 0;
  const keys = new Set([...scores.keys(), ...meta.keys()]);
  tx(as.db, () => { // one transaction for every account's tier, rank and event (nothing awaits inside)
  for (const k of keys) {
    const m = meta.get(k);
    const tier = focus.has(k) ? 'focus' : watch.has(k) ? 'watch' : 'explore';
    const was = m?.tier ?? 'explore';
    if (!m && tier === 'explore') continue;
    const s = scores.get(k);
    const fields = { tier, rank: rankOf.get(k) ?? null, rank_score: s?.score ?? null, ranked_at: nowIso, warnings: s?.warnings ? JSON.stringify(s.warnings) : null, need_score: byKey.get(k)?.need.score ?? m?.need_score ?? null };
    if (tier !== was && (tier === 'focus' || was === 'focus')) {
      as.update(k, { ...fields, __quiet: true });
      as.event(k, 'tier', tier === 'focus' ? `into Focus${m?.decision === 'approved' ? '' : ' (provisional)'}, rank ${rankOf.get(k)}, score ${s?.score}` : `out of Focus → ${tier}${rankOf.get(k) ? `, rank ${rankOf.get(k)}` : ''}`);
      if (tier === 'focus') into++;
      else outof++;
    } else as.update(k, { ...fields, __quiet: true });
  }
  });

  // 4. owners: every Focus account gets one, shared round-robin by load; an automatic owner leaves with the account
  const owners = F.owners ?? [];
  const fresh2 = as.all();
  const load = Object.fromEntries(owners.map((o) => [o, 0]));
  for (const m of fresh2.values()) if (m.tier === 'focus' && m.owner && load[m.owner] != null) load[m.owner]++;
  let assigned = 0;
  tx(as.db, () => {
  for (const k of [...focus].sort((a, b) => rankOf.get(a) - rankOf.get(b))) {
    const m = fresh2.get(k);
    if (m?.owner || !owners.length) continue;
    const o = owners.slice().sort((a, b) => load[a] - load[b])[0];
    as.update(k, { owner: o, owner_by: 'auto', __quiet: true });
    as.event(k, 'owner', `${o} (shared round-robin)`);
    load[o]++;
    assigned++;
  }
  for (const [k, m] of fresh2) if (m.tier !== 'focus' && m.owner && m.owner_by === 'auto') as.update(k, { owner: null, owner_by: null, __quiet: true });
  });

  // Phase D, free: people seen earlier at Focus accounts but not kept are added (empty slots first)
  let refilled = 0;
  try {
    const ps = await fresh('people-store.js');
    const pcfg = JSON.parse((await import('node:fs')).readFileSync(path.join(root, 'config', 'people-searches.json'), 'utf8'));
    refilled = await ps.fillFocusFromSeen([...focus], pcfg);
    if (refilled) say(`focus: ${refilled} people added from cards seen before (no pages)`);
  } catch (e) {
    say(`focus: refill from seen cards failed: ${e.message.split('\n')[0]}`);
  }
  const summary = { refilled, focus: focus.size, approved: Math.min(approved.length, F.cap), provisional: focus.size - Math.min(approved.length, F.cap), watch: watch.size, into, outof, swaps, assigned, researched, prior };
  if (into || outof || assigned) say(`focus: ${summary.focus} (${summary.approved} approved, ${summary.provisional} provisional), ${into} in, ${outof} out${assigned ? `, ${assigned} owners set` : ''}; ${researched} researched`);
  return summary;
}

/** the approval queue: the shortlist (top `shortlist` by rank) with Focus membership and the team's decisions */
export async function queue() {
  const [ladder, as, poolM] = await Promise.all([fresh('accounts/ladder.js'), fresh('accounts/store.js'), fresh('accounts/pool.js')]);
  const F = poolM.config().focus;
  const r = await ladder.compute({ include: 'all' });
  const meta = as.all();
  const rows = r.accounts
    .filter((a) => {
      const m = meta.get(a.company_key);
      return m && (m.tier === 'focus' || (m.rank && m.rank <= F.shortlist) || m.decision === 'rejected');
    })
    .map((a) => {
      const m = meta.get(a.company_key);
      return { ...a, people: a.people.filter((p) => p.state !== 'known').slice(0, 6), rank: m.rank, rank_score: m.rank_score, decision: m.decision, decided_by: m.decided_by, decided_at: m.decided_at, reject_reason: m.reject_reason, cold_until: m.cold_until, owner_by: m.owner_by };
    })
    .sort((a, b) => (a.rank ?? 9999) - (b.rank ?? 9999));
  return { ...r, accounts: rows, cfg: { cap: F.cap, shortlist: F.shortlist, owners: F.owners, rejectReasons: Object.keys(F.rejectReasons ?? {}) } };
}

/** a team action on an account: approve · reject (reason) · release · owner · pause · resume · disqualify · requalify · note */
export async function act(key, action, { by = null, reason = null, owner = null, note = null } = {}) {
  const [as, poolM] = await Promise.all([fresh('accounts/store.js'), fresh('accounts/pool.js')]);
  const F = poolM.config().focus;
  const m = as.get(key);
  const nowIso = new Date().toISOString();
  const who = by || 'team';
  switch (action) {
    case 'approve': {
      const n = [...as.all().values()].filter((x) => x.decision === 'approved' && x.tier === 'focus' && x.company_key !== key).length;
      if (n >= F.cap) return { ok: false, error: `Focus is full (${F.cap} approved): release or reject one first` };
      as.update(key, { decision: 'approved', decided_by: who, decided_at: nowIso, approved_by: who, approved_at: nowIso, reject_reason: null, cold_until: null, __by: who });
      break;
    }
    case 'reject':
    case 'release': {
      const rule = F.rejectReasons?.[reason] ?? F.rejectReasons?.other ?? { restDays: 30 };
      const fields = { decision: 'rejected', decided_by: who, decided_at: nowIso, reject_reason: reason || 'other', __by: who };
      if (rule.disqualify) Object.assign(fields, { status: 'disqualified', status_reason: reason });
      else fields.cold_until = new Date(Date.now() + (rule.restDays ?? 30) * DAY).toISOString();
      if (m?.owner_by === 'auto') Object.assign(fields, { owner: null, owner_by: null });
      as.update(key, fields);
      break;
    }
    case 'undo':
      as.update(key, { decision: null, decided_by: null, decided_at: null, reject_reason: null, cold_until: null, ...(m?.status === 'disqualified' ? { status: 'active', status_reason: null } : {}), __by: who });
      break;
    case 'owner':
      if (owner && !(F.owners ?? []).includes(owner)) return { ok: false, error: 'unknown owner' };
      as.update(key, { owner: owner || null, owner_by: owner ? 'team' : null, __by: who });
      break;
    case 'pause':
      as.update(key, { status: 'paused', status_reason: reason, __by: who });
      break;
    case 'resume':
      as.update(key, { status: 'active', status_reason: null, __by: who });
      break;
    case 'disqualify':
      as.update(key, { status: 'disqualified', status_reason: reason || 'not a fit', __by: who });
      break;
    case 'requalify':
      as.update(key, { status: 'active', status_reason: null, __by: who });
      break;
    case 'note':
      as.update(key, { note: note ?? '', __by: who });
      break;
    default:
      return { ok: false, error: 'unknown action' };
  }
  const summary = ['approve', 'reject', 'release', 'undo', 'disqualify', 'requalify'].includes(action) ? await refresh() : null;
  return { ok: true, account: as.get(key), summary };
}
