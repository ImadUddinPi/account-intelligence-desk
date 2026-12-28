// One person at a time (docs/design/campaign-system.md, "Who we approach"). One question, one answer, for every part that
// asks it: the daily invitations (allocator.js), the message desk (outreach/store.js) and the status of a company.
//   turnOf(account, opts) -> { state, person, tried, until, why, others }
//     talking   somebody there answered
//     waiting   somebody was written to and has not answered; the next follow-up is theirs too
//     write     somebody accepted and gets the first message
//     invited   an invitation is open (acceptDays at most)
//     planned   an invitation is planned
//     invite    `person` is the next one to invite
//     rest      three people without an answer: nobody until `until`
//     none      nobody is left to ask
// The order: the decision-maker, then the next most senior person, then managers. People who sell stands or sponsorship
// below director level come last: an outside agency can look like a threat to their commission.
// Plain functions; the ladder's account rows are the only input.
export const RULE = { acceptDays: 14, maxPeople: 3, restDays: 90, since: null };
const DAY = 86400000;
const SELLERS = ['sponsorship', 'commercial'];
const OWNS = ['sponsorship', 'commercial', 'audience', 'marketing', 'portfolio', 'leadership', 'revops'];

/** 0 decision-maker · 1 other director · 2 manager · 3 specialist · 4 sells below director level · null not somebody to ask */
export function placeOf(p) {
  if (p.slot === 'DM') return 0;
  if (p.slot === 'CO' || p.seniority === 5) return null; // no say in it, or an assistant
  if (p.seniority <= 2 && p.seniority > 0) return 1;
  if (SELLERS.includes(p.function)) return 4;
  return p.seniority === 3 ? 2 : 3;
}
export const PLACE = ['the decision-maker', 'a director', 'a manager', 'a specialist', 'sells stands or sponsorship'];

/** what became of one person: { at: open | failed | known, ... } */
function standing(p, r, now, planned) {
  if (p.works === 'no') return { kind: 'failed', why: 'does not work there', at: p.stage_at ?? p.accepted_at ?? null, began: p.invited_at };
  if (p.works === 'aside' && !p.step) return { kind: 'past' }; // nobody knows whether they work there, and the question was set aside
  const o = p.outreach;
  const began = p.invited_at ?? p.accepted_at ?? null;
  if (['replied', 'meeting', 'client'].includes(o) || p.reply_open) return { kind: 'open', state: 'talking', since: p.stage_at };
  // written to once already: still theirs when the follow-up falls due, or a colleague would get a first message instead
  if (o === 'waiting' || (o === 'to_message' && (p.pasted_at || p.step > 0))) return { kind: 'open', state: 'waiting', since: p.pasted_at ?? p.last_sent_at, step: p.step ?? 0 };
  if (o === 'closed' && p.closed_reason === 'already in conversation') return { kind: 'past' };
  if (o === 'closed' && !/^(invitation not accepted|not confirmed as a connection)$/.test(p.closed_reason ?? '')) return { kind: 'failed', why: p.closed_reason ?? 'closed', at: p.stage_at, began: p.last_sent_at ?? began };
  if (p.state === 'accepted') return { kind: 'open', state: 'write', since: p.accepted_at, step: p.step ?? 0 };
  if (p.state === 'queued') return planned ? { kind: 'open', state: 'planned', since: null } : { kind: 'known' };
  if (p.state === 'known') return { kind: 'known' };
  // invited, and not accepted as far as anybody can tell
  const t = p.invited_at ? new Date(p.invited_at).getTime() : 0;
  const until = t + r.acceptDays * DAY;
  if (p.state !== 'not_accepted' && t && now < until) return { kind: 'open', state: 'invited', since: p.invited_at, until: new Date(until).toISOString() };
  return { kind: 'failed', why: 'did not accept', at: t ? new Date(until).toISOString() : null, began };
}

const STATES = ['talking', 'waiting', 'write', 'invited', 'planned'];

/** opts: rule; affiliation(person, account) -> match | unknown | other; signals: Map(person -> what they did lately);
 *  planned: false = look past the planned invitations (is the planned one still the right one?) */
export function turnOf(a, { rule = {}, affiliation = () => 'match', signals = null, planned = true, now = Date.now() } = {}) {
  const r = { ...RULE, ...rule };
  const people = a.people.map((p) => ({ p, s: standing(p, r, now, planned), place: placeOf(p) }));
  // LinkedIn lists speakers and guests under a show too: a title without the company in it counts for less than the next
  // person down whose headline names it
  const rank = (x) => (x.place ?? 9) + (x.aff === 1 ? 1.5 : 0);
  const order = (x, y) => rank(x) - rank(y) || !!signals?.get(y.p.person_key) - !!signals?.get(x.p.person_key) || (y.p.score ?? 0) - (x.p.score ?? 0);
  // rounds of three: what counts began under this rule; after the rest the count starts again
  const failed = people.filter((x) => x.s.kind === 'failed' && (!r.since || (x.s.began ?? '') >= r.since)).sort((x, y) => String(x.s.at ?? '').localeCompare(String(y.s.at ?? '')));
  let tried = [];
  let until = null;
  for (const x of failed) {
    if (until && (x.s.at ?? '') > until) [tried, until] = [[], null];
    tried.push({ person_key: x.p.person_key, name: x.p.name, why: x.s.why, at: x.s.at });
    if (tried.length >= r.maxPeople) until = new Date(new Date(x.s.at ?? now).getTime() + r.restDays * DAY).toISOString();
  }
  if (until && new Date(until).getTime() <= now) [tried, until] = [[], null];

  const open = people.filter((x) => x.s.kind === 'open').sort((x, y) => STATES.indexOf(x.s.state) - STATES.indexOf(y.s.state) || order(x, y));
  if (open.length) {
    const x = open[0];
    return { state: x.s.state, person: x.p, since: x.s.since ?? null, until: x.s.until ?? null, step: x.s.step ?? null, tried, others: open.slice(1).map((y) => y.p) };
  }
  if (until) return { state: 'rest', person: null, until, tried, others: [], why: `${tried.length} people without an answer: the company rests until ${until.slice(0, 10)}` };
  const AFF = { match: 2, unknown: 1, other: 0 };
  const next = people.filter((x) => x.s.kind === 'known' && x.place !== null && String(x.p.person_key).startsWith('in/')).map((x) => ({ ...x, aff: AFF[affiliation(x.p, a)] ?? 1 })).filter((x) => x.aff > 0).sort(order)[0];
  if (next) return { state: 'invite', person: next.p, place: next.place, n: tried.length + 1, tried, until: null, others: [] };
  return { state: 'none', person: null, tried, until: null, others: [], why: people.length ? 'nobody else there to ask' : 'nobody known there yet' };
}

/** what a colleague is told while it is somebody else's turn */
export function whyWait(t) {
  const n = t.person?.name ?? 'a colleague';
  return `one person at a time: ${n} ${{ talking: 'is in conversation with you', waiting: 'was written to and has not answered yet', write: 'is the one to write to', invited: 'has an open invitation', planned: 'is about to be invited' }[t.state] ?? 'comes first'}`;
}
