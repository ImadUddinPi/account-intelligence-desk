// The one status of a company (docs/design/campaign-system.md). Worked out from what happened, never typed in:
//   not_started · invited · accepted · messaged · replied · deal, and it ends as won · lost · later · do_not_contact
// Input: the ladder's account row with its turn (accounts/turn.js), the end in force and the open deal (store.js).
export const STATUS = {
  not_started: 'Not started', invited: 'Invited', accepted: 'Accepted', messaged: 'Messaged', replied: 'Replied', deal: 'Deal',
  won: 'Won', lost: 'Lost', later: 'Later', do_not_contact: 'Do not contact',
};
/** closed for now: nobody there is invited or written to */
export const CLOSED = ['won', 'lost', 'later', 'do_not_contact'];
const day = (s) => (s ? new Date(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : null);

/** -> { status, label, person, text, until, since } */
export function statusOf(a, { end = null, deal = null } = {}) {
  const t = a.turn ?? { state: 'none', tried: [] };
  const nameOf = (k) => a.people.find((p) => p.person_key === k)?.name ?? null;
  const is = (status, text, more = {}) => ({ status, label: STATUS[status], person: t.person?.person_key ?? null, person_name: t.person?.name ?? null, text, until: null, since: null, ...more });
  if (deal) return is('deal', `In conversation with ${nameOf(deal.person_key) ?? 'them'}`, { person: deal.person_key, person_name: nameOf(deal.person_key), since: deal.opened_at });
  if (end) {
    const text = end.kind === 'later' ? `Comes back on ${day(end.until)}` : end.why ?? (end.kind === 'won' ? `A client since ${day(end.at)}` : `Closed ${day(end.at)}`);
    return is(end.kind, text, { person: end.person_key, person_name: nameOf(end.person_key), until: end.until, since: end.at });
  }
  if (a.status === 'client') return is('won', 'A client');
  if (a.status === 'disqualified') return is('lost', a.status_reason ?? 'Not a fit');
  if (a.status === 'paused') return is('later', 'Paused by you');
  if (a.status === 'cold' || t.state === 'rest') {
    const until = a.cold_until ?? t.until;
    return is('later', until ? `Three people did not answer. Rests until ${day(until)}` : 'Resting', { until });
  }
  const p = t.person;
  switch (t.state) {
    case 'talking': return is('replied', `${p.name} answered`, { since: t.since });
    case 'waiting': return is('messaged', p.pasted_at && !p.last_sent_at ? `In ${p.name}'s chat box, not seen as sent yet` : `Waiting for ${p.name} since ${day(t.since)}`, { since: t.since });
    case 'write': return t.step ? is('messaged', `Follow-up due to ${p.name}`, { since: p.last_sent_at }) : is('accepted', `${p.name} accepted${t.since ? ` ${day(t.since)}` : ''}`, { since: t.since });
    case 'invited': return is('invited', `${p.name}, since ${day(t.since)}`, { since: t.since, until: t.until });
  }
  const n = t.tried.length;
  const before = n ? `${n} of 3 did not answer. ` : '';
  if (t.state === 'planned') return is('not_started', `${before}${p.name} is planned for an invitation`);
  if (t.state === 'invite') return is('not_started', `${before}Next: ${p.name}`);
  return is('not_started', before + (t.why ? t.why[0].toUpperCase() + t.why.slice(1) : 'Nobody to ask'));
}
