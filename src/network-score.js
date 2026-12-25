// Connect strategy, local analysis only (docs/design/connect-strategy-spec.md §6, §8, §9): no LinkedIn access.
//   candidates()  ranked, explained, diversified list of people to invite (NA/EU/AU only, never 1st degree)
//   kpis()        acceptance, cohort uplift, coverage, concentration, negative signals
//   guardState()  acceptance guard for the daily sending plan
//   pickCohort()  25 companies for the visibility experiment
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from './settings.js';
import { codeStamp } from './stamp.js';
import * as logins from './logins.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const DAY = 86400000;
const cap5 = (x) => Math.max(0, Math.min(5, x));
const last = (s) => String(s ?? '').split(',').map((x) => x.trim()).filter(Boolean).pop() ?? null;
const ARCH_PRIOR = { events_recruiter: 3, association: 3, event_tech_sales: 3, sponsorship_bd: 2, gtm_agency: 2, target_employee: 1, other: 0 };
// invitation states: the one definition (src/control/invitations.js)
const invs = await import(pathToFileURL(path.join(root, 'src', 'control', 'invitations.js')).href + `?t=${codeStamp()}`);
const LIVE = invs.LIVE;
const FINISHED = invs.ANSWERABLE;

async function load() {
  const [ps, cs, qt, pc, rg] = await Promise.all([fresh('people-store.js'), fresh('company-store.js'), fresh('quota.js'), fresh('people-classify.js'), fresh('regions.js')]);
  return { ps, cs, pc, rg, vcfg: qt.loadVisibility() };
}

/** acceptance by archetype (and overall) over network/button invitations old enough to judge */
function acceptance(ps, minAgeDays = 14, where = '1=1', login = null) {
  const cutoff = new Date(Date.now() - minAgeDays * DAY).toISOString();
  // answered invitations only: connected, or proven gone by a complete read of your connections (src/control/invitations.js).
  // Before the first complete read nobody can be proven gone, so nothing is judged.
  const ans = ps.inv.answers(ps.db, login);
  const read = ps.inv.acceptance(ps.db, { login }).read;
  const rows = read ? ps.db.prepare(`SELECT person_key, archetype, source, path FROM connect_queue WHERE done_at IS NOT NULL AND done_at < ? AND state IN (${FINISHED.map(() => '?').join(',')}) AND (? IS NULL OR login = ?) AND ${where}`).all(cutoff, ...FINISHED, login, login)
    .map((r) => ({ ...r, answer: ans.get(r.person_key)?.state })).filter((r) => r.answer === 'connected' || r.answer === 'gone') : [];
  const agg = (list) => ({ n: list.length, accepted: list.filter((r) => r.answer === 'connected').length, rate: list.length ? list.filter((r) => r.answer === 'connected').length / list.length : null });
  const by = (k) => Object.fromEntries([...new Set(rows.map((r) => r[k] ?? 'unknown'))].map((v) => [v, agg(rows.filter((r) => (r[k] ?? 'unknown') === v))]));
  return { all: agg(rows), archetype: by('archetype'), source: by('source'), path: by('path') };
}

/** the login that would invite: the one passed, else this process's, else the only one that may act */
const asLogin = async (login) => (await fresh('logins/state.js')).acting(login) ?? logins.must();

export async function guardState(login = null) {
  const { ps, vcfg } = await load();
  const g = vcfg.send?.guard ?? { minAgeDays: 14, minSample: 20, halveBelow: 0.25, stopBelow: 0.15 };
  const a = acceptance(ps, g.minAgeDays, `source = 'network'`, await asLogin(login)).all;
  if (a.n < g.minSample) return { state: 'ok', ...a, note: `acceptance not judged yet (${a.n}/${g.minSample} answered invitations ≥${g.minAgeDays} days old)` };
  if (a.rate < g.stopBelow) return { state: 'stop', ...a, note: `acceptance ${Math.round(a.rate * 100)}% < ${g.stopBelow * 100}%: approved invitations paused — review the list` };
  if (a.rate < g.halveBelow) return { state: 'halve', ...a, note: `acceptance ${Math.round(a.rate * 100)}% < ${g.halveBelow * 100}%: daily plan halved` };
  return { state: 'ok', ...a, note: `acceptance ${Math.round(a.rate * 100)}% (n=${a.n})` };
}

/** day number of the experiment (0 = start) or null */
export function experimentDay(vcfg) {
  const s = vcfg.experiment?.startedAt;
  return s ? Math.floor((Date.now() - new Date(s).getTime()) / DAY) : null;
}
/** true while the groups test runs (no approved invitations) */
export function groupsWindow(vcfg) {
  const g = vcfg.experiment?.groupsTest ?? {};
  if (!g.joinedAt) return false;
  const d = experimentDay(vcfg);
  return d != null && d < (g.noInvitesUntilDay ?? 42);
}

/** login: who would invite; distance and mutual connections are that login's own */
export async function candidates({ limit = 80, includeBelow = true, login = null } = {}) {
  const { ps, cs, pc, rg, vcfg } = await load();
  login = await asLogin(login);
  const regions = vcfg.regions ?? ['NA', 'EU', 'AU'];
  const W = vcfg.weights ?? { relevance: 0.3, bridge: 0.25, acceptance: 0.2, diversity: 0.15, longterm: 0.1 };
  const P = vcfg.portfolio ?? { maxPerCompany: 3, maxCountryShare: 0.4, maxArchetypeShare: 0.5 };
  const companies = await cs.companiesByKey();
  const queue = ps.connectStates();
  const linked = ps.inv.connections(ps.db); // connected to any login: nobody else invites them
  const mutuals = ps.mutualNames(login);
  const distance = new Map(ps.db.prepare('SELECT person_key, degree, mutual FROM person_login WHERE login = ?').all(login).map((r) => [r.person_key, r]));

  // pool: saved people + every visible card seen at a company
  const pool = new Map();
  const add = (r, company) => {
    if (!r.person_key?.startsWith('in/')) return;
    let x = pool.get(r.person_key);
    if (!x) pool.set(r.person_key, (x = { person_key: r.person_key, name: r.name, headline: r.headline, location: r.location, degree: distance.get(r.person_key)?.degree ?? null, mutual: distance.get(r.person_key)?.mutual ?? null, status: r.status ?? 'new', saved: false, companies: new Set() }));
    for (const f of ['name', 'headline', 'location']) x[f] ??= r[f];
    if (r.status) x.status = r.status;
    if (company) x.companies.add(company);
  };
  for (const r of ps.db.prepare('SELECT p.*, l.company_key FROM people p LEFT JOIN people_links l USING (person_key)').all()) {
    add(r, r.company_key);
    pool.get(r.person_key) && (pool.get(r.person_key).saved = true);
  }
  for (const r of ps.db.prepare('SELECT * FROM seen_cards').all()) add(r, r.company_key);

  // 1st-degree connections and live invitations per company (diversity)
  const perCompany = new Map();
  const bump = (ck) => perCompany.set(ck, (perCompany.get(ck) ?? 0) + 1);
  for (const x of pool.values()) {
    const live = queue.get(x.person_key);
    if (linked.has(x.person_key) || (live && LIVE.includes(live.state) && live.state !== 'queued')) for (const ck of x.companies) bump(ck);
  }
  const queuedPerCompany = new Map();
  for (const x of pool.values()) if (queue.get(x.person_key)?.state === 'queued') for (const ck of x.companies) queuedPerCompany.set(ck, (queuedPerCompany.get(ck) ?? 0) + 1);

  const measured = acceptance(ps, vcfg.send?.guard?.minAgeDays ?? 14).archetype;
  const isTarget = (c) => !!c && (c.tier === 'target' || c.tier === 'secondary');
  // people another login holds, and companies another login works, are not this login's to invite
  const other = new Set(ps.owner.heldByOthers(login));
  const elsewhere = new Set(ps.owner.workedByOthers(login));
  const list = [];
  for (const x of pool.values()) {
    if (other.has(x.person_key)) continue;
    if (linked.has(x.person_key)) continue;
    const q = queue.get(x.person_key);
    if (q && q.state !== 'failed') continue;
    if (['skip', 'not now', 'invited', 'contacted', 'replied', 'meeting'].includes(x.status)) continue;
    const comps = [...x.companies].map((k) => companies.get(k)).filter(Boolean);
    // main company: best tier, then score
    const main = comps.sort((a, b) => (isTarget(b) - isTarget(a)) || (b.tier === 'target') - (a.tier === 'target') || (b.score ?? 0) - (a.score ?? 0))[0] ?? {};
    if (main.company_key && elsewhere.has(main.company_key)) continue;
    const region = rg.regionOf(x.location) ?? rg.companyRegion(main);
    if (region === 'OTHER' || (region && !regions.includes(region))) continue;
    const country = last(x.location) ?? last(main.location) ?? '?';
    const arch = pc.archetypeOf(x.headline, main);
    const cl = pc.classifyPerson(x, main);
    const ev = {};

    let R = main.tier === 'target' ? 3 : main.tier === 'secondary' ? 2 : 0;
    if (['Decision-maker', 'Champion'].includes(cl.fit)) R += 1;
    if (region && regions.includes(region)) R += 1;
    if (['association', 'event_tech_sales', 'events_recruiter'].includes(arch.key)) R = Math.max(R, 2);
    R = cap5(R);
    ev.R = `${main.name ?? '?'} (${main.tier ?? 'no tier'}), ${cl.fit}, ${region ?? 'region unknown'}`;

    const nTargets = comps.filter(isTarget).length;
    const nScore = nTargets >= 3 ? 4 : nTargets === 2 ? 3 : nTargets === 1 ? 1 : 0;
    const asMutual = mutuals.get(x.name)?.size ?? 0;
    const B = cap5(Math.max(nScore, ARCH_PRIOR[arch.key] ?? 0) + (asMutual >= 2 ? 1 : 0));
    ev.B = `seen at ${nTargets} target companies; ${arch.label}${asMutual ? `; links you to people at ${asMutual} companies` : ''}`;

    let A = x.degree === '2nd' ? 4 : x.degree === '3rd' ? 2 : 1;
    if (x.mutual && /mutual/i.test(x.mutual)) A += 1;
    const m = measured[arch.key];
    if (m && m.n >= 10) A = 0.5 * A + 0.5 * (5 * m.rate);
    A = cap5(A);
    ev.A = `${x.degree ?? 'degree unknown'}${x.mutual ? ` · ${x.mutual}` : ''}${m && m.n >= 10 ? ` · ${arch.label} acceptance ${Math.round(m.rate * 100)}%` : ''}`;

    const k = Math.max(...[...x.companies].map((ck) => perCompany.get(ck) ?? 0), 0);
    const D = k === 0 ? 5 : k === 1 ? 3 : k === 2 ? 1 : 0;
    ev.D = k ? `${k} of your connections/invitations already at ${main.name ?? 'the company'}` : 'no one there yet';

    const L = cap5(({ 'Decision-maker': 5, Champion: 4, Influencer: 2 }[cl.fit] ?? 1) + ((main.score ?? 0) >= 70 ? 1 : 0));
    ev.L = `${cl.standing}${(main.score ?? 0) >= 70 ? ', strong company' : ''}`;

    const score = Math.round(20 * (W.relevance * R + W.bridge * B + W.acceptance * A + W.diversity * D + W.longterm * L) * 10) / 10;
    const known = [x.headline, x.location, x.degree].filter(Boolean).length;
    const confidence = known === 3 && (nTargets >= 2 || asMutual) ? 'high' : known <= 1 ? 'low' : 'medium';
    const strongest = [['B', B], ['R', R], ['A', A], ['L', L]].sort((a, b) => b[1] - a[1])[0][0];
    const reason = strongest === 'B' && nTargets >= 2 ? `Seen at ${nTargets} target companies (${comps.filter(isTarget).slice(0, 3).map((c) => c.name).join(', ')})`
      : strongest === 'B' ? `${arch.label}: likely to know many people at event companies`
      : strongest === 'A' ? `${x.degree === '2nd' ? '2nd degree' : 'Close in network'}${x.mutual ? ` — ${x.mutual}` : ''} at ${main.name ?? 'a target'}`
      : `${cl.title || x.headline || 'Role'} at ${main.name ?? 'a target company'}`;
    list.push({
      person_key: x.person_key, name: x.name, headline: x.headline, location: x.location, country, region,
      company: main.company_key ?? null, company_name: main.name ?? null, companies: [...x.companies], saved: x.saved,
      archetype: arch.key, archetype_label: arch.label, degree: x.degree, fit: cl.fit,
      factors: { R, B, A: Math.round(A * 10) / 10, D, L }, evidence: ev, score, confidence, reason,
      profile_url: `https://www.linkedin.com/${x.person_key}/`,
    });
  }
  list.sort((a, b) => b.score - a.score);

  // portfolio limits (greedy): people past a limit stay below the line with the reason
  const picked = [];
  const below = [];
  const n = { company: new Map(queuedPerCompany), country: new Map(), arch: new Map() };
  for (const c of list) {
    const why = (n.company.get(c.company) ?? 0) + (perCompany.get(c.company) ?? 0) >= P.maxPerCompany ? `already ${P.maxPerCompany} at ${c.company_name}`
      : picked.length >= 10 && ((n.country.get(c.country) ?? 0) + 1) / (picked.length + 1) > P.maxCountryShare ? `too many from ${c.country}`
      : picked.length >= 10 && ((n.arch.get(c.archetype) ?? 0) + 1) / (picked.length + 1) > P.maxArchetypeShare ? `too many ${c.archetype_label}`
      : null;
    if (why) {
      below.push({ ...c, belowLine: true, whyBelow: why });
      continue;
    }
    picked.push(c);
    if (c.company) n.company.set(c.company, (n.company.get(c.company) ?? 0) + 1);
    n.country.set(c.country, (n.country.get(c.country) ?? 0) + 1);
    n.arch.set(c.archetype, (n.arch.get(c.archetype) ?? 0) + 1);
    if (picked.length >= limit) break;
  }
  return { list: includeBelow ? [...picked, ...below.slice(0, 20)] : picked, total: list.length, sendPaused: groupsWindow(vcfg) };
}

export async function kpis() {
  const { ps, cs, rg, vcfg } = await load();
  const minAge = vcfg.send?.guard?.minAgeDays ?? 14;
  const acc = acceptance(ps, minAge);
  const counts = Object.fromEntries(ps.db.prepare('SELECT state, count(*) n FROM connect_queue GROUP BY state').all().map((r) => [r.state, r.n]));
  const flagAfter = vcfg.send?.flagPendingAfterDays ?? 21;
  const oldPending = ps.db.prepare(`SELECT q.person_key, p.name, q.done_at FROM connect_queue q LEFT JOIN people p USING (person_key)
    WHERE q.state IN ${invs.sql(invs.ON_SENT)} AND q.done_at < ? ORDER BY q.done_at`).all(new Date(Date.now() - flagAfter * DAY).toISOString());

  // cohort uplift: per day, sum of hidden over cohort companies read that day
  const reads = ps.db.prepare('SELECT r.company_key, r.day, o.hidden, o.seen FROM cohort_reads r JOIN vis_obs o ON o.id = r.obs_id').all();
  const byDay = {};
  for (const r of reads) (byDay[r.day] ??= new Map()).set(r.company_key, r);
  const base = byDay[0];
  const uplift = {};
  for (const [day, m] of Object.entries(byDay)) {
    if (!base || day === '0') continue;
    let h0 = 0;
    let gained = 0;
    for (const [ck, r] of m) {
      const b = base.get(ck);
      if (!b) continue;
      h0 += b.hidden;
      gained += Math.max(0, b.hidden - r.hidden);
    }
    uplift[day] = { companies: m.size, hiddenDay0: h0, unhidden: gained, rate: h0 ? gained / h0 : null };
  }
  const accepted = counts.accepted ?? 0;

  // coverage from the latest snapshot per company
  const companies = await cs.companiesByKey();
  const latest = ps.db.prepare(`SELECT o.* FROM vis_obs o JOIN (SELECT company_key, max(at) at FROM vis_obs GROUP BY company_key) m USING (company_key, at)`).all();
  const cov = {};
  for (const o of latest) {
    const k = rg.companyRegion(companies.get(o.company_key)) ?? 'unknown';
    const c = (cov[k] ??= { companies: 0, seen: 0, hidden: 0 });
    c.companies++;
    c.seen += o.seen;
    c.hidden += o.hidden;
  }
  // concentration of accepted connections
  const acc2 = ps.db.prepare(`SELECT archetype, company_key FROM connect_queue WHERE state = 'accepted'`).all();
  const top = (k) => {
    const m = new Map();
    for (const r of acc2) m.set(r[k] ?? '?', (m.get(r[k] ?? '?') ?? 0) + 1);
    const best = [...m].sort((a, b) => b[1] - a[1])[0];
    return best ? { value: best[0], share: best[1] / acc2.length } : null;
  };
  const day = experimentDay(vcfg);
  return {
    experiment: { startedAt: vcfg.experiment?.startedAt ?? null, day, cohort: (vcfg.experiment?.cohort ?? []).length, groupsWindow: groupsWindow(vcfg), groupJoinedAt: vcfg.experiment?.groupsTest?.joinedAt ?? null },
    invitations: counts,
    acceptance: acc,
    uplift,
    noise: uplift['1'] ?? null,
    unhiddenPerAccepted: Object.fromEntries(Object.entries(uplift).map(([d, u]) => [d, accepted ? u.unhidden / accepted : null])),
    coverage: cov,
    concentration: { archetype: top('archetype'), company: top('company_key') },
    negative: { oldPending, closed: counts.closed ?? 0, limitHit: !!(await fresh('tasks/connect-people.js')).connectLimit(await asLogin()) },
    guard: await guardState(),
  };
}

/** 25 companies with hidden members, stratified by size, country-capped (§8) */
export async function pickCohort(size) {
  const { ps, cs, rg, vcfg } = await load();
  size ??= vcfg.experiment?.cohortSize ?? 25;
  const regions = vcfg.regions ?? ['NA', 'EU', 'AU'];
  const companies = await cs.companiesByKey();
  const latest = ps.db.prepare(`SELECT o.* FROM vis_obs o JOIN (SELECT company_key, max(at) at FROM vis_obs GROUP BY company_key) m USING (company_key, at)`).all();
  // companies read before capture existed: people_runs has hidden counts too
  const runs = ps.db.prepare('SELECT company_key, members, hidden FROM people_runs WHERE error IS NULL').all();
  const obs = new Map(runs.map((r) => [r.company_key, r]));
  for (const o of latest) obs.set(o.company_key, o);
  const band = (m) => (m == null ? 'unknown' : m <= 10 ? 'micro' : m <= 50 ? 'small' : m <= 200 ? 'mid' : 'large');
  const pool = [...obs.values()]
    .map((o) => ({ o, c: companies.get(o.company_key) }))
    .filter(({ o, c }) => c && (c.tier === 'target' || c.tier === 'secondary') && o.hidden >= 3 && regions.includes(rg.companyRegion(c)))
    .map(({ o, c }) => ({ key: c.company_key, name: c.name, band: band(o.members ?? c.employees_on_linkedin), country: last(c.location) ?? '?', hidden: o.hidden, score: c.score ?? 0 }))
    .sort((a, b) => b.hidden - a.hidden || b.score - a.score);
  const bands = [...new Set(pool.map((p) => p.band))];
  const picked = [];
  const nCountry = new Map();
  // round-robin over size bands, country share capped at 40% once 5 are in
  for (let progress = true; picked.length < size && progress; ) {
    progress = false;
    for (const b of bands) {
      const next = pool.find((p) => p.band === b && !picked.includes(p) && !(picked.length >= 5 && ((nCountry.get(p.country) ?? 0) + 1) / (picked.length + 1) > 0.4));
      if (!next) continue;
      picked.push(next);
      nCountry.set(next.country, (nCountry.get(next.country) ?? 0) + 1);
      progress = true;
      if (picked.length >= size) break;
    }
  }
  return { picked, available: pool.length };
}
