// Need score: how much an events company needs an outbound agency (docs/design/account-coverage.md §3.3).
//   score = 100 × Σ weight × factor, factors 0..1, each with its evidence:
//   capacity  hiring for commercial roles, thin sales team, no SDRs           (Jobs tab, People tab)
//   inventory urgency posts: stands left, deadlines extended, selling; sold out lowers it   (Posts tab, website)
//   timing    next event 12–40 weeks out; a new event launching
//   value     prospectus prices (what one deal is worth)
//   fit       company classification (type, B2B, score)
//   access    accepted / pending invitations, people known
// Weights and word lists: config/accounts.json. Pure function of what the research stored.
import { clip, notASignal } from './quote.js';
const DAY = 86400000;
const decay = (at, halfLife) => (at ? Math.pow(0.5, Math.max(0, (Date.now() - new Date(at).getTime()) / DAY) / (halfLife || 30)) : 1);
const clamp = (x) => Math.max(0, Math.min(1, x));

// words in a show's name that say nothing about whose show it is
const GENERIC = new Set('the and for of in at on by expo expos summit conference conferences event events world international group show shows festival congress forum exhibition exhibitions ltd limited inc llc media global live week awards tech technology uk usa europe london 2025 2026 2027 2028'.split(' '));
const words = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length >= 3 && !GENERIC.has(w));
const plain = (s) => ` ${String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return null; } };
const NOT_THE_SHOW = /\b(tickets?|awards?|early[- ]bird|nominee|nominations?|webinar|deadline|registration|dinner|drinks)\b/i;
/** the account's own next show (docs/outreach/copy-engine-plan.md 1.4): the next one that carries its name, then one its
 *  own site lists. Another organiser's show, an awards night or a ticket deadline
 *  never counts. null when neither exists. */
export function primaryEdition(company, editions, today = new Date().toISOString().slice(0, 10)) {
  const own = new Set(words(company.name));
  const acronym = String(company.name ?? '').match(/\b[A-Z]{3,}\b/g) ?? [];
  const awardsCompany = /award/i.test(company.name ?? '');
  const site = hostOf(company.website);
  const rank = (e) => {
    if (e.source === 'confirmed') return -1; // read on the organiser's own page for the written copy (confirmedEvents in ladder.js)
    if (/\/(legal|terms|privacy|conditions)/i.test(e.url ?? '')) return 9; // a contract names deadlines, not the show
    if (!awardsCompany && NOT_THE_SHOW.test(e.name ?? '')) return 9;
    const w = words(e.name);
    const hits = w.filter((x) => own.has(x)).length;
    const named = plain(e.name).includes(plain(company.name)) || (own.size && hits >= Math.min(2, own.size)) || acronym.some((a) => new RegExp(`\\b${a}\\b`).test(e.name ?? ''));
    // their own page before a calendar site or a post that repeats the date
    if (named) return site && hostOf(e.url) === site ? 0 : 1;
    return e.source === 'web' ? 2 : 9;
  };
  return (editions ?? []).filter((e) => e.starts_on && e.starts_on >= today).map((e) => ({ e, r: rank(e) })).filter((x) => x.r < 9)
    .sort((a, b) => a.r - b.r || a.e.starts_on.localeCompare(b.e.starts_on))[0]?.e ?? null;
}

/** r: research for the company (research.everything() entry), team: { byFunction, total, sdr }, access: ladder counts */
export function score(company, r = {}, team = {}, access = {}, cfg) {
  const w = cfg.weights;
  const F = {};
  const ev = {};
  const researched = (r.runs ?? []).some((x) => x.ok && x.collector !== 'li-about');

  // capacity
  let cap = 0;
  ev.capacity = [];
  for (const j of r.jobs ?? []) {
    const h = cfg.hiring[j.func];
    const sdr = (cfg.hiring.sdrWords ?? []).some((s) => j.title.toLowerCase().includes(s));
    if (h || sdr) {
      cap += sdr ? 0.5 : h.weight;
      ev.capacity.push(`hiring: ${j.title}${j.posted ? ` (${j.posted})` : ''}`);
    }
  }
  const sales = (team.byFunction?.sponsorship ?? 0) + (team.byFunction?.commercial ?? 0);
  const emp = r.facts?.employeesRange ? Number(String(r.facts.employeesRange).split('-')[0]) : company.employees_on_linkedin ?? null;
  if (team.total >= 3 && sales <= 1 && (emp ?? 0) >= 10) {
    cap += 0.3;
    ev.capacity.push(`thin sales team: ${sales} in sponsorship/commercial among ${team.total} people seen`);
  }
  if (team.total >= 3 && !team.sdr) {
    cap += 0.1;
    ev.capacity.push('no SDR / BDR titles seen');
  }
  // news from search: funding / acquisition lifts the ability to pay, trouble lowers it (strongest of each type)
  for (const type of ['news.funding', 'news.risk']) {
    const s = (r.signals ?? []).filter((x) => x.type === type).sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))[0];
    const def = cfg.signals[type];
    if (s && def) {
      const v = def.weight * decay(s.at, def.halfLifeDays);
      cap += v;
      if (Math.abs(v) > 0.03) ev.capacity.push(`news: “${clip(s.evidence)}”`);
    }
  }
  F.capacity = clamp(cap);

  // inventory (urgency)
  let inv = 0;
  ev.inventory = [];
  const seenTypes = new Set();
  // undated website text ("Become a sponsor" in a menu) is boilerplate on most event sites: half weight.
  // One signal per type counts: the strongest (a fresh post beats a menu item)
  const strengthOf = (s) => {
    const def = cfg.signals[s.type];
    const boiler = (!s.at || s.source === 'web') && ['urgency.selling', 'urgency.delegates'].includes(s.type) ? 0.5 : 1;
    return def ? def.weight * decay(s.at, def.halfLifeDays) * boiler : 0;
  };
  for (const s of [...(r.signals ?? [])].sort((a, b) => Math.abs(strengthOf(b)) - Math.abs(strengthOf(a)))) {
    const def = cfg.signals[s.type];
    if (!def || def.factor !== 'inventory' || seenTypes.has(s.type) || notASignal(s.type, s.evidence)) continue;
    seenTypes.add(s.type);
    const v = strengthOf(s);
    inv += v;
    if (Math.abs(v) > 0.02) ev.inventory.push(`${s.type.split('.')[1].replace('_', ' ')}: “${clip(s.evidence)}”`);
  }
  F.inventory = clamp(inv);

  // timing
  const today = new Date().toISOString().slice(0, 10);
  // `show` is the account's own event (what pages and briefs display). The timing score keeps using the earliest date of
  // any kind until the owner has seen how the Focus order moves: config/accounts.json timing.ownShowOnly
  const show = primaryEdition(company, r.editions, today);
  const next = cfg.timing.ownShowOnly ? show : (r.editions ?? []).filter((e) => e.starts_on && e.starts_on >= today).sort((a, b) => a.starts_on.localeCompare(b.starts_on))[0] ?? null;
  ev.timing = [];
  let tm = 0.4;
  if (next) {
    const weeks = (new Date(next.starts_on) - Date.now()) / (7 * DAY);
    const [s0, s1] = cfg.timing.sweetWeeks;
    const [o0, o1] = cfg.timing.okWeeks;
    tm = weeks >= s0 && weeks <= s1 ? 1 : weeks >= o0 && weeks <= o1 ? 0.6 : 0.3;
    ev.timing.push(`next event: ${next.name} on ${next.starts_on} (${Math.round(weeks)} weeks)`);
  }
  const launch = (r.signals ?? []).find((s) => s.type === 'event.launch');
  if (launch) {
    tm += 0.3 * decay(launch.at, cfg.signals['event.launch'].halfLifeDays);
    ev.timing.push(`new event: “${clip(launch.evidence, 100)}”`);
  }
  const exp = (r.signals ?? []).filter((x) => x.type === 'news.expansion').sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))[0];
  if (exp) {
    tm += cfg.signals['news.expansion'].weight * decay(exp.at, cfg.signals['news.expansion'].halfLifeDays);
    ev.timing.push(`news: “${clip(exp.evidence, 100)}”`);
  }
  F.timing = clamp(tm);

  // value
  const prices = r.facts?.prices ?? [];
  const top = prices.filter((p) => !p.perSqm).reduce((m, p) => Math.max(m, p.amount), 0);
  F.value = top >= 10000 ? 1 : top >= 3000 ? 0.7 : top ? 0.5 : 0.4;
  ev.value = top ? [`package prices up to ${top.toLocaleString()} ${prices[0]?.currency ?? ''}`] : [];
  if ((r.facts?.followers ?? 0) >= 10000) {
    F.value = clamp(F.value + 0.1);
    ev.value.push(`${r.facts.followers.toLocaleString()} followers`);
  }

  // fit
  const typeF = { organizer: 1, agency: 0.8, experiential: 0.7 }[company.type] ?? 0.6;
  F.fit = clamp(((company.score ?? 50) / 100) * typeF + ((r.signals ?? []).some((s) => s.type === 'momentum.record') ? 0.1 : 0));
  ev.fit = [`${company.type_label ?? company.type} · ${company.audience ?? '?'} · classification ${company.score}`];

  // access
  F.access = access.accepted ? 0.8 : access.pending ? 0.5 : access.people ? 0.3 : 0.1;
  ev.access = [access.accepted ? `${access.accepted} accepted` : access.pending ? `${access.pending} invitation(s) pending` : access.people ? `${access.people} people known` : 'nobody known yet'];

  const total = Math.round(100 * Object.entries(w).reduce((a, [k, x]) => a + x * (F[k] ?? 0), 0));
  const factors = Object.keys(w).map((k) => ({ factor: k, value: Math.round((F[k] ?? 0) * 100) / 100, weight: w[k], evidence: ev[k] ?? [] }));
  // strongest evidence first: hiring and urgency, then timing, then the weak team-shape hints
  const strength = (t) => (/^hiring/.test(t) ? 3 : /^(inventory left|extended deadline)/.test(t) ? 3 : /^(selling|delegates)/.test(t) ? 2 : /^(next event|new event)/.test(t) ? 2 : /^thin sales/.test(t) ? 1 : 0);
  const top3 = factors.filter((f) => ['capacity', 'inventory', 'timing'].includes(f.factor)).flatMap((f) => f.evidence).sort((a, b) => strength(b) - strength(a)).slice(0, 3);
  return { score: total, provisional: !researched, factors, top: top3, next_event: next, show };
}
