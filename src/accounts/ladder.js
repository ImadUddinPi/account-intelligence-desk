// The coverage ladder, computed on read for every account (docs/design/account-coverage.md §2.3).
// Inputs: people + people_links (who works where, classified), connect_queue (invitations, through the one state
// definition in src/control/invitations.js), the outreach desk (replies, meetings) and data/accounts.db (tier,
// status, owner). Nothing here opens LinkedIn.
//   0 Unmapped · 1 Mapped · 2 Touched · 3 Foot in the door · 4 Partially covered · 5 Covered · 6 Warm · 7 Opportunity
//   side status from accounts.db: paused · cold · disqualified · opportunity · client
import path from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import { version, q, tx } from '../db.js';
import { memo } from '../memo.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);

/** show dates read on the organiser's own page and confirmed there, from the written copy (data/copy, version 3) */
function confirmedEvents() {
  const out = new Map();
  const holds = new Map(); // accounts whose copy file waits for the owner's decision
  let files = [];
  try { files = readdirSync(path.join(root, 'data', 'copy')).filter((f) => f.endsWith('.json')); } catch {}
  // dates read by hand on the organiser's page (config/accounts.json timing.confirmed)
  try {
    const t = JSON.parse(readFileSync(path.join(root, 'config', 'accounts.json'), 'utf8')).timing?.confirmed ?? {};
    for (const [k, e] of Object.entries(t)) out.set(k, { company_key: k, precision: 'day', city: null, source: 'confirmed', ...e });
  } catch {}
  for (const f of files) {
    try {
      const c = JSON.parse(readFileSync(path.join(root, 'data', 'copy', f), 'utf8'));
      if (c.hold) holds.set(c.company_key, c.hold);
      const claim = c.version === 3 && c.event?.starts_on ? (c.claims ?? []).find((x) => x.id === c.event.claim) : null;
      if (claim?.verified_at) out.set(c.company_key, { company_key: c.company_key, name: c.event.name, starts_on: c.event.starts_on, precision: 'day', city: c.event.city ?? null, url: claim.source, source: 'confirmed', seen_at: claim.verified_at });
    } catch {} // a half-edited copy file: the date stays unknown until it is fixed
  }
  return { confirmed: out, holds };
}
const DAY = 86400000;

export const STAGES = ['Unmapped', 'Mapped', 'Touched', 'Foot in the door', 'Partially covered', 'Covered', 'Warm', 'Opportunity'];
/** accepted threads needed for "Covered", by company size band (a decision-maker among them) */
export const TARGET = { micro: 2, small: 3, mid: 3, large: 4, unknown: 3 };
const UNANSWERED_DAYS = 21;
const SLOT_OF_FIT = { 'Decision-maker': 'DM', Champion: 'CH', Influencer: 'IN' };
const SLOT_RANK = { DM: 0, CH: 1, IN: 2, CO: 3 };
const STATE_RANK = { accepted: 0, pending: 1, queued: 2, unanswered: 3, unknown: 4, not_accepted: 5, known: 6 };

const norm = (s) => String(s ?? '').toLowerCase().replace(/\s*[|–—/].*$/, '').replace(/,?\s+(ltd\.?|limited|llc|inc\.?|gmbh|bv|plc|pty\.? ltd\.?|group|events?|conferences?)$/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** give every invitation its account (docs §9): people_links, then the headline's "at X" matched to a stored company;
 *  invitations that match no events company are your own network (scope 'network') */
export async function attribute(ps, companies) {
  const byName = new Map();
  for (const c of companies.values()) {
    const n = norm(c.name);
    if (n.length >= 3 && !byName.has(n)) byName.set(n, c.company_key);
  }
  let linked = 0;
  let network = 0;
  const rows = ps.db.prepare(`SELECT q.person_key, q.company_key, q.scope, p.headline, p.current_role FROM connect_queue q LEFT JOIN people p USING (person_key)
    WHERE q.scope IS NULL OR (q.company_key IS NULL AND q.scope <> 'network')`).all();
  const upd = q(ps.db, 'UPDATE connect_queue SET company_key = coalesce(company_key, ?), scope = ? WHERE person_key = ?');
  tx(ps.db, () => {
  for (const r of rows) {
    let co = r.company_key ?? ps.db.prepare('SELECT company_key FROM people_links WHERE person_key = ? AND company_key IS NOT NULL ORDER BY seen_at DESC LIMIT 1').get(r.person_key)?.company_key ?? null;
    if (!co) {
      const m = `${r.current_role ?? ''} | ${r.headline ?? ''}`.match(/\s(?:at|@)\s+([^|•·,]+)/i);
      if (m) co = byName.get(norm(m[1])) ?? null;
    }
    const scope = co && companies.has(co) ? 'account' : 'network';
    upd.run(co, scope, r.person_key);
    if (scope === 'account') linked++;
    else network++;
  }
  });
  return { linked, network };
}

/** every account with people or invitations, with its stage, funnel, slots and next action.
 *  The ladder is built once for every view ('all') and the asked-for view is cut from it. The result is shared between
 *  callers: the account rows must not be changed in place (copy them first). nocache forces a rebuild. */
export async function compute({ include = 'touched', nocache = false } = {}) {
  const [ps, cs, as] = await Promise.all([fresh('people-store.js'), fresh('company-store.js'), fresh('accounts/store.js')]);
  const attributed = await attribute(ps, await cs.companiesByKey()); // writes (rarely); outside the cache
  // the clock matters ("unanswered after 21 days", need score decay), so the cache is also keyed by a 5-minute bucket
  const key = `${codeStamp()}|${version(ps.db)}|${version(cs.db)}|${version(as.db)}|${Math.floor(Date.now() / 300000)}`;
  const all = nocache ? await computeFresh(attributed) : await memo('ladder', key, () => computeFresh(attributed));
  return viewOf(all, include);
}

const VIEWS = {
  all: () => true,
  touched: (a) => a.counts.invited || a.counts.queued || a.counts.accepted,
  pool: (a) => a.pool !== null,
  focus: (a) => a.tier === 'focus',
  watch: (a) => a.tier === 'watch',
};
function viewOf(all, include) {
  const keep = VIEWS[include] ?? VIEWS.touched;
  const byRank = ['focus', 'watch'].includes(include);
  const accounts = all.accounts.filter(keep);
  if (include !== 'all') accounts.sort((a, b) => (byRank ? (a.rank ?? 9999) - (b.rank ?? 9999) : 0) || (include === 'pool' ? b.need.score - a.need.score : 0) || b.stage - a.stage || String(b.last_touch ?? '').localeCompare(String(a.last_touch ?? '')));
  return { at: all.at, attributed: all.attributed, accounts, stages: all.stages };
}

async function computeFresh(attributed) {
  const include = 'all';
  const [ps, cs, as, rsM, needM, poolM, camp, { statusOf, CLOSED }] = await Promise.all([fresh('people-store.js'), fresh('company-store.js'), fresh('accounts/store.js'), fresh('accounts/research.js'), fresh('accounts/need.js'), fresh('accounts/pool.js'), fresh('campaigns/store.js'), fresh('campaigns/status.js')]);
  await camp.ready();
  const ends = camp.ends();
  const deals = camp.openDeals();
  const campaignOf = camp.membership();
  const mail = await (await fresh('campaigns/email.js')).overlap().catch(() => new Map()); // companies cold email writes to as well
  const research = rsM.everything();
  const acfg = poolM.config();
  const { confirmed, holds } = confirmedEvents();
  const pool = new Map((await poolM.build()).map((p, i) => [p.company.company_key, { rank: i + 1, vertical: p.vertical }]));
  const inv = ps.inv;
  const companies = await cs.companiesByKey();
  const people = await ps.allPeople(companies);
  const personByKey = new Map(people.map((x) => [x.person_key, x]));
  const cq = new Map(ps.db.prepare(`SELECT * FROM connect_queue WHERE scope = 'account'`).all().map((r) => [r.person_key, r]));
  let outreach = new Map();
  try {
    outreach = new Map(ps.db.prepare('SELECT person_key, stage, step, last_sent_at, stage_at, closed_reason, reply_open, hold_code FROM outreach').all().map((r) => [r.person_key, r]));
  } catch {} // outreach desk not used yet
  let pasted = new Map(); // a message lies in their chat box and was not seen as sent yet
  try {
    pasted = new Map(ps.db.prepare(`SELECT person_key, pasted_at FROM outreach_channel WHERE channel = 'linkedin' AND pasted_at IS NOT NULL`).all().map((r) => [r.person_key, r.pasted_at]));
  } catch {} // outreach desk not used yet
  let works = new Map(); // the owner's word on whether somebody works there
  try {
    works = new Map(ps.db.prepare(`SELECT person_key, v FROM person_notes WHERE k = 'works_here'`).all().map((r) => [r.person_key, r.v]));
  } catch {} // never asked yet
  for (const k of camp.setAside('works')) if (!works.has(k)) works.set(k, 'aside'); // asked, and nobody said: the turn passes on
  const meta = as.all();
  const linked = inv.connections(ps.db); // connected to any login: the company counts the person once
  const answer = inv.answers(ps.db); // the one answer per invitation (src/control/invitations.js)
  const now = Date.now();

  // people per account (each person once per company; invitations attach to their account company)
  const byCo = new Map();
  const add = (co, p) => {
    if (!co || !companies.has(co)) return;
    if (!byCo.has(co)) byCo.set(co, new Map());
    const m = byCo.get(co);
    if (!m.has(p.person_key)) m.set(p.person_key, p);
  };
  for (const p of people) add(p.company_key, p);
  for (const q of cq.values()) {
    if (byCo.get(q.company_key)?.has(q.person_key)) continue;
    const p = personByKey.get(q.person_key) ?? { person_key: q.person_key, name: q.person_key, fit: null };
    add(q.company_key, { ...p, company_key: q.company_key });
  }

  // the research pool shows even before anyone there is known (Phase B)
  if (include === 'pool' || include === 'all') for (const k of pool.keys()) if (!byCo.has(k) && companies.has(k)) byCo.set(k, new Map());
  // Focus / Watch accounts show even when nobody there is known yet (Phase C)
  if (include !== 'touched') for (const [k, m] of meta) if (m.tier !== 'explore' && !byCo.has(k) && companies.has(k)) byCo.set(k, new Map());
  const rows = [];
  for (const [co, pm] of byCo) {
    const c = companies.get(co);
    const list = [...pm.values()].map((p) => {
      const q = cq.get(p.person_key);
      const o = outreach.get(p.person_key);
      let state = 'known';
      if (q) {
        const ans = answer.get(p.person_key)?.state;
        if (ans === 'connected' || linked.has(p.person_key)) state = 'accepted';
        else if (inv.IN_QUEUE.includes(q.state)) state = 'queued';
        else if (ans === 'gone') state = 'not_accepted';
        else if (ans === 'unknown') state = 'unknown'; // left Sent, not proven either way
        else if (ans === 'pending') state = q.done_at && now - new Date(q.done_at).getTime() > UNANSWERED_DAYS * DAY ? 'unanswered' : 'pending';
      } else if (linked.has(p.person_key)) state = 'accepted';
      return {
        person_key: p.person_key, name: p.name, title: p.title || p.headline || '', fit: p.fit ?? null, slot: SLOT_OF_FIT[p.fit] ?? 'CO',
        score: p.score ?? 0, function: p.function ?? null, seniority: p.seniority ?? 0, standing: p.standing ?? null, state, invited_at: q?.done_at ?? null, accepted_at: q?.accepted_at ?? null, source: q?.source ?? null,
        outreach: o?.stage ?? null, step: o?.step ?? 0, last_sent_at: o?.last_sent_at ?? null, stage_at: o?.stage_at ?? null, closed_reason: o?.closed_reason ?? null, reply_open: !!o?.reply_open, pasted_at: pasted.get(p.person_key) ?? null, works: works.get(p.person_key) ?? null, hold_code: o?.hold_code ?? null, profile_url: p.profile_url ?? null,
        via: p.source === 'website' ? 'website' : 'linkedin', location: p.location ?? null,
      };
    });
    list.sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || SLOT_RANK[a.slot] - SLOT_RANK[b.slot] || b.score - a.score);

    const n = (s) => list.filter((p) => p.state === s).length;
    const counts = { people: list.filter((p) => p.via === 'linkedin').length, invited: list.filter((p) => !['known', 'queued'].includes(p.state)).length, queued: n('queued'),
      pending: n('pending'), accepted: n('accepted'), unanswered: n('unanswered'), notAccepted: n('not_accepted'), unknown: n('unknown') };
    const slot = (k) => {
      const ps_ = list.filter((p) => p.slot === k);
      return ps_.length ? ps_.map((p) => p.state).sort((a, b) => STATE_RANK[a] - STATE_RANK[b])[0] : null;
    };
    const slots = { DM: slot('DM'), CH: slot('CH'), IN: slot('IN') };
    const band = c.size_band ?? list.find((p) => p.size_band)?.size_band ?? sizeBand(c);
    const target = TARGET[band] ?? 3;
    const dmAccepted = slots.DM === 'accepted';
    const replied = list.some((p) => ['replied'].includes(p.outreach));
    const meeting = list.some((p) => ['meeting', 'client'].includes(p.outreach));
    let stage = 0;
    if (counts.people || list.length) stage = 1;
    if (counts.invited) stage = 2;
    if (counts.accepted) stage = 3;
    if (dmAccepted || counts.accepted >= 2) stage = 4;
    if (dmAccepted && counts.accepted >= target) stage = 5;
    if (replied) stage = 6;
    if (meeting) stage = 7;

    const m = meta.get(co) ?? {};
    const lastTouch = [...list.map((p) => p.accepted_at), ...list.map((p) => p.invited_at)].filter(Boolean).sort().at(-1) ?? null;
    if (include === 'touched' && !counts.invited && !counts.queued && !counts.accepted) continue;
    if (include === 'pool' && !pool.has(co)) continue;
    if (include === 'focus' && meta.get(co)?.tier !== 'focus') continue;
    if (include === 'watch' && meta.get(co)?.tier !== 'watch') continue;
    // need for an outbound agency, from the research (src/accounts/need.js)
    const team = { total: list.filter((p) => p.via === 'linkedin').length, byFunction: {}, sdr: list.some((p) => /\b(sdr|bdr|sales development|business development rep)/i.test(p.title)) };
    for (const p of list) if (p.function) team.byFunction[p.function] = (team.byFunction[p.function] ?? 0) + 1;
    const own = confirmed.get(co);
    const known = research.get(co) ?? {};
    const need = needM.score(c, own ? { ...known, editions: [own, ...(known.editions ?? [])] } : known, team, counts, acfg);
    const r = research.get(co);
    rows.push({
      company_key: co, name: c.name, linkedin_url: c.linkedin_url, website: c.website, type: c.type_label, tier_label: c.tier, score: c.score,
      hq: c.hq ?? c.location ?? null, size: c.size ?? null, size_band: band, target,
      login: m.login ?? null, tier: m.tier ?? 'explore', status: m.status ?? 'active', owner: m.owner ?? null, owner_by: m.owner_by ?? null, note: m.note ?? null, need_score: m.need_score ?? null,
      people_passes: m.people_passes ?? 0, decision: m.decision ?? null, decided_by: m.decided_by ?? null, reject_reason: m.reject_reason ?? null, cold_until: m.cold_until ?? null, rank: m.rank ?? null, rank_score: m.rank_score ?? null, warnings: (() => { try { return JSON.parse(m.warnings ?? 'null') ?? []; } catch { return []; } })(),
      stage, stage_label: STAGES[stage], counts, slots, last_touch: lastTouch, days_since_touch: lastTouch ? Math.floor((now - new Date(lastTouch).getTime()) / DAY) : null,
      hold: holds.get(c.company_key) ?? null, turn: null, next: { kind: 'map', text: 'Find somebody to ask' }, people: list,
      pool: pool.get(co) ?? null, need, researched: (r?.runs ?? []).filter((x) => x.ok).map((x) => x.collector),
      next_event: need.show ? { name: need.show.name, starts_on: need.show.starts_on } : null,
    });
  }
  // one person at a time (turn.js): whose turn it is, and for accounts nobody answers yet the next step that follows from it
  try {
    const al = await fresh('accounts/allocator.js');
    const acfg2 = await al.withTiming(al.config());
    const pAcc = al.learnAccept(rows, acfg2);
    for (const a of rows) {
      a.turn = al.turn(a, acfg2);
      a.where = statusOf(a, { end: ends.get(a.company_key), deal: deals.get(a.company_key) }); // the one status everybody sees
      a.deal = deals.get(a.company_key)?.id ?? null;
      const c = campaignOf(a.company_key, a.tier);
      a.campaign = c && { id: c.id, name: c.name, state: c.state, login: c.login };
      a.closed = CLOSED.includes(a.where.status);
      a.email = mail.get(a.company_key) ?? null;
      a.next = a.deal ? { kind: 'conversation', text: a.where.text, person_key: a.where.person } : a.closed ? { kind: 'done', text: `${a.where.label}. ${a.where.text}` } : nextStep(a, () => al.nextForAccount(a, pAcc, acfg2), al);
    }
  } catch {}
  rows.sort((a, b) => (['focus', 'watch'].includes(include) ? (a.rank ?? 9999) - (b.rank ?? 9999) : 0) || (include === 'pool' ? b.need.score - a.need.score : 0) || b.stage - a.stage || String(b.last_touch ?? '').localeCompare(String(a.last_touch ?? '')));
  return { at: new Date().toISOString(), attributed, accounts: rows, stages: STAGES };
}

function sizeBand(c) {
  const n = c?.employees_on_linkedin ?? Number((String(c?.size ?? '').match(/([\d,]+)/) ?? [])[1]?.replace(/,/g, '') ?? NaN);
  if (!Number.isFinite(n)) return 'unknown';
  return n <= 10 ? 'micro' : n <= 50 ? 'small' : n <= 200 ? 'mid' : 'large';
}

/** the next step at the account, from whose turn it is */
function nextStep(a, invite, al) {
  const { state, person: p, step } = a.turn;
  const at = p?.person_key ?? null;
  if (state === 'talking') return { kind: 'conversation', text: `In conversation with ${p.name}`, person_key: at };
  if (state === 'waiting' && step > 0 && p.outreach === 'to_message' && !p.pasted_at) return { kind: 'message', text: `Follow up with ${p.name}`, person_key: at };
  if (state === 'waiting') return { kind: 'waiting', text: `Waiting for ${p.name} to answer`, person_key: at };
  if (state === 'write') {
    if (p.hold_code === 'contested') return { kind: 'decide', text: `Two logins are in conversation with ${p.name}: choose who carries on`, person_key: at };
    if (p.hold_code === 'employer') return { kind: 'decide', text: `Check that ${p.name} works here`, person_key: at };
    if (a.hold) return { kind: 'decide', text: `Your decision first: ${a.hold}`, person_key: at };
    return { kind: 'message', text: `Write to ${p.name}, who accepted`, person_key: at };
  }
  if (state === 'invited') return { kind: 'wait', text: `${p.name} was invited ${String(a.turn.since).slice(0, 10)}`, person_key: at };
  if (state === 'planned') return { kind: 'wait', text: `${p.name} is planned for an invitation`, person_key: at };
  if (state === 'none') return { kind: 'map', text: `Find more people: ${a.turn.why}` };
  if (state === 'rest') return { kind: 'done', text: a.turn.why[0].toUpperCase() + a.turn.why.slice(1) };
  const x = invite();
  if (x.person) return { kind: 'invite', text: `Invite ${x.person.name}, ${al.PLACE[x.place]}`, person_key: at, wave: x.wave };
  return { kind: 'invite', text: `${p.name} is next. Not yet: ${x.why}`, person_key: at, waits: x.why };
}
