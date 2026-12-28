// The scorecard: what went out and what came back, counted so the numbers can be trusted (docs/design/outreach-desk.md).
// Every rate carries its denominator, and below MIN_CASES there is a count and no percentage. Acceptance counts
// invitations at least 14 days old, replies count messages at least 10 working days old, so nobody is judged early.
//   scorecard({ weeks })  the figures; markdown(card)  the weekly report (scripts/outreach-report.js)
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const DAY = 86400000;
export const MIN_CASES = 20;
export const rate = (a, n) => ({ a, n, pct: n >= MIN_CASES ? Math.round((100 * a) / n) : null, text: n === 0 ? 'none yet' : n >= MIN_CASES ? `${Math.round((100 * a) / n)}% (${a} of ${n})` : `${a} of ${n}, too few to rate` });
/** the Monday of a date's week */
const weekOf = (iso) => {
  const d = new Date(iso);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.toLocaleDateString('sv-SE');
};
const groupBy = (list, f) => {
  const m = new Map();
  for (const x of list) {
    const k = f(x) ?? 'not recorded';
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(x);
  }
  return m;
};
const HOLDS = { account_hold: 'the account waits for your decision', turn: 'a colleague comes first', monthly_cap: 'monthly cap on accounts', show_window: 'too close to the show', employer: 'headline names another employer', colleague_replied: 'a colleague replied', do_not_contact: 'do not contact', not_connected: 'not confirmed as a connection', replied: 'a reply waits', touch_limit: 'message limit', reply_check_stale: 'reply check out of date', other_login: 'another login holds them', contested: 'two logins are in conversation' };

export async function scorecard({ days = 7 } = {}) {
  const store = await fresh('outreach/store.js');
  const ps = await fresh('people-store.js');
  const { db, inv } = ps;
  const list = await store.list();
  const t = Date.now();
  const since = new Date(t - days * DAY).toISOString();
  const people = new Map(list.contacts.map((c) => [c.key, c]));
  const when = (e) => e.occurred_at ?? e.at;

  // ---- invitations: the same answer per invitation, and the same rate, as `npm run status`
  const all = inv.acceptance(db);
  const old = new Date(t - 14 * DAY).toISOString();
  const answers = [...inv.answers(db)].map(([key, a]) => ({ key, ...a })).filter((a) => a.row.done_at && a.row.state !== 'connected');
  const judged = answers.filter((a) => a.row.done_at < old && ['connected', 'gone'].includes(a.state));
  const yes = (l) => l.filter((x) => x.state === 'connected').length;
  const acceptWeeks = [...groupBy(answers.filter((a) => a.row.done_at < old), (a) => weekOf(a.row.done_at))].sort(([a], [b]) => b.localeCompare(a)).slice(0, 8)
    .map(([week, l]) => ({ week, sent: l.length, connected: yes(l), gone: l.filter((x) => x.state === 'gone').length, open: l.filter((x) => ['pending', 'unknown'].includes(x.state)).length }));
  // days from invitation to the day the acceptance was seen (the lists are read once or twice a day)
  const lag = answers.filter((a) => a.state === 'connected' && a.row.accepted_at).map((a) => (new Date(a.row.accepted_at) - new Date(a.row.done_at)) / DAY).filter((d) => d >= 0).sort((a, b) => a - b);
  const at = (p) => (lag.length ? Math.round(lag[Math.min(lag.length - 1, Math.ceil(p * lag.length) - 1)] * 10) / 10 : null);

  // ---- acceptances written to within two days, out of those that could be
  const events = db.prepare('SELECT * FROM outreach_events ORDER BY at').all();
  const sent = events.filter((e) => e.kind === 'sent');
  const firstSent = new Map();
  for (const e of sent) if (e.step === 1 && !firstSent.has(e.person_key)) firstSent.set(e.person_key, e);
  const acceptedLately = answers.filter((a) => a.state === 'connected' && a.row.accepted_at >= new Date(t - 28 * DAY).toISOString() && a.row.accepted_at < new Date(t - 2 * DAY).toISOString()).map((a) => ({ ...a, c: people.get(a.key) })).filter((a) => a.c && a.c.audience === 'events');
  const inTwo = (a) => { const s = firstSent.get(a.key); return !!s && new Date(when(s)) - new Date(a.row.accepted_at) <= 2 * DAY; };
  const wasHeld = (a) => !inTwo(a) && (!!a.c.hold_code || (a.c.hold_days ?? 0) > 0.5);
  const heldWhy = Object.fromEntries([...groupBy(acceptedLately.filter(wasHeld), (a) => HOLDS[a.c.hold_code ?? a.c.hold_last] ?? a.c.hold_code ?? 'held')].map(([k, l]) => [k, l.length]));
  const free = acceptedLately.filter((a) => !wasHeld(a));

  // ---- replies: messages at least ten working days old, by the week they went out
  const replies = events.filter((e) => e.kind === 'replied');
  const repliedTo = (e) => replies.find((r) => r.person_key === e.person_key && (r.cycle ?? 1) === (e.cycle ?? 1) && r.step === e.step);
  const ripe = sent.filter((e) => store.addBusinessDays(new Date(when(e)), 10) <= new Date()).map((e) => ({ ...e, reply: repliedTo(e) }));
  const answered = (l) => l.filter((x) => x.reply).length;
  const positive = (l) => l.filter((x) => x.reply?.reply_class === 'interested').length;
  const by = (f) => [...groupBy(ripe, f)].map(([k, l]) => ({ k: String(k), sent: l.length, replies: answered(l), positive: positive(l) })).sort((a, b) => b.sent - a.sent);

  // with several logins, each one's part of the same figures; the totals above them stay the headline
  const { all: allLogins, labelOf } = await fresh('logins.js');
  const several = allLogins().length > 1;
  const byLogin = !several ? [] : allLogins().map((l) => {
    const a = inv.acceptance(db, { where: (r) => r.login === l.id });
    const mine = ripe.filter((e) => e.login === l.id);
    return { login: l.id, label: l.label, connected: a.connected, gone: a.gone, pending: a.pending, unknown: a.unknown, rate: a.read ? rate(a.connected, a.decided).text : 'no rate yet', sent: sent.filter((e) => e.login === l.id).length, ripe: mine.length, replies: answered(mine), positive: positive(mine) };
  });

  const recent = (l) => l.filter((e) => e.at >= since);
  const edits = recent(sent).map((e) => { try { return { ...e, drafted: JSON.parse(e.reason ?? '{}').drafted }; } catch { return e; } }).filter((e) => e.drafted && e.drafted !== e.text);
  return {
    at: list.at, days,
    invitations: { ...all, rate_text: all.read ? rate(all.connected, all.decided).text : 'no rate yet: your connections have not been read to the end', mature: rate(yes(judged), judged.length), weeks: acceptWeeks, lag: { n: lag.length, half: at(0.5), most: at(0.8), last: at(1) } },
    speed: { rate: rate(free.filter(inTwo).length, free.length), held: heldWhy, held_n: acceptedLately.length - free.length },
    week: { sent: recent(sent).length, people: new Set(recent(sent).map((e) => e.person_key)).size, steps: Object.fromEntries([...groupBy(recent(sent), (e) => e.step)].map(([k, l]) => [k, l.length])), replies: recent(replies).length, meetings: recent(events.filter((e) => e.kind === 'meeting')).length },
    replies: {
      messages: ripe.length, rate: rate(answered(ripe), ripe.length), positive: rate(positive(ripe), ripe.length), meetings: new Set(events.filter((e) => e.kind === 'meeting').map((e) => e.person_key)).size,
      weeks: [...groupBy(ripe, (e) => weekOf(when(e)))].sort(([a], [b]) => b.localeCompare(a)).slice(0, 8).map(([week, l]) => ({ week, sent: l.length, replies: answered(l), positive: positive(l) })),
    },
    // descriptive only: the numbers are too small to choose between
    by_login: byLogin,
    breakdown: { ...(several ? { login: by((e) => labelOf(e.login)) } : {}), channel: by((e) => e.channel), step: by((e) => ({ 1: 'first message', 2: 'follow-up 1', 3: 'follow-up 2' })[e.step] ?? `message ${e.step}`), tier: by((e) => e.tier), role: by((e) => e.role), signal: by((e) => e.signal_type ?? 'no signal') },
    apart: {
      inferred: sent.filter((e) => e.source === 'inferred').length, by_hand: sent.filter((e) => e.source === 'manual').length,
      unclassified: replies.filter((e) => !e.reply_class).length, ambiguous: list.ask.length,
    },
    edits: edits.map((e) => ({ name: people.get(e.person_key)?.person.name ?? e.person_key, at: e.at.slice(0, 10), id: e.message_id ?? e.template, drafted: e.drafted, sent: e.text })),
    worked: sent.map((e) => ({ ...e, reply: repliedTo(e) })).filter((e) => e.reply && !['not_now', 'wrong_person', 'do_not_contact', 'out_of_office'].includes(e.reply.reply_class)).map((e) => ({ id: e.message_id ?? e.template ?? 'by hand', step: e.step, role: e.role, text: e.text })),
    next: { due: list.contacts.filter((c) => ['overdue', 'first', 'follow', 'later'].includes(c.q)).length, held: list.contacts.filter((c) => c.q === 'held').length, replies: list.contacts.filter((c) => c.q === 'reply').length },
  };
}

const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
export function markdown(s) {
  const i = s.invitations;
  const L = [`# Outreach scorecard, ${s.at.slice(0, 10)}`, ''];
  L.push('## Invitations');
  L.push(`- Accepted: ${i.rate_text}. Still pending: ${i.pending}. Not known yet: ${i.unknown}.`);
  if (i.read) L.push(`- Invitations at least 14 days old: ${i.mature.text}.`);
  if (i.lag.n) L.push(`- Days until an acceptance is seen (${i.lag.n} acceptances): half within ${i.lag.half}, four in five within ${i.lag.most}, the slowest ${i.lag.last}.`);
  if (i.weeks.length) L.push('', table(['Week sent', 'Sent', 'Accepted', 'Not accepted', 'Open or unknown'], i.weeks.map((w) => [w.week, w.sent, w.connected, w.gone, w.open])));
  if (s.by_login.length) L.push('', '## By login', '', table(['Login', 'Accepted', 'Not accepted', 'Pending', 'Unknown', 'Messages', 'Replies', 'Interested'], s.by_login.map((r) => [r.label, r.connected, r.gone, r.pending, r.unknown, r.sent, r.replies, r.positive])), '', 'Replies and interested count messages at least ten working days old.');
  L.push('', '## First message within two days of an acceptance', `- ${s.speed.rate.text} (acceptances of the last four weeks that nothing held back).`);
  for (const [k, n] of Object.entries(s.speed.held)) L.push(`- Held, not counted: ${n}, ${k}.`);
  L.push('', `## Last ${s.days} days`, `- ${s.week.sent} messages to ${s.week.people} people${Object.keys(s.week.steps).length ? ` (${Object.entries(s.week.steps).map(([k, n]) => `message ${k}: ${n}`).join(', ')})` : ''}. ${s.week.replies} replies, ${s.week.meetings} meetings.`);
  L.push('', '## What came back', `- Replies to messages at least ten working days old: ${s.replies.rate.text}. Interested: ${s.replies.positive.text}. Meetings to date: ${s.replies.meetings}.`);
  if (s.replies.weeks.length) L.push('', table(['Week sent', 'Messages', 'Replies', 'Interested'], s.replies.weeks.map((w) => [w.week, w.sent, w.replies, w.positive])));
  if (s.replies.messages) {
    L.push('', '## Where the replies came from', 'Counts only. They describe what happened and are too few to choose by.');
    for (const [k, rows] of Object.entries(s.breakdown)) L.push('', table([k[0].toUpperCase() + k.slice(1), 'Messages', 'Replies', 'Interested'], rows.map((r) => [r.k, r.sent, r.replies, r.positive])));
  }
  L.push('', '## Counted apart', `- Sent, worked out from a reply: ${s.apart.inferred}. Written by hand: ${s.apart.by_hand}. Replies not classified yet: ${s.apart.unclassified}. Names that fit two people: ${s.apart.ambiguous}.`);
  L.push('', '## For docs/outreach/what-worked.md');
  if (s.worked.length) L.push(...s.worked.map((w) => `- Got a reply (${w.id}, message ${w.step}${w.role ? `, ${w.role}` : ''}): ${w.text ?? 'text not recorded'}`));
  if (s.edits.length) L.push(...s.edits.flatMap((e) => [`- You changed ${e.id ?? 'a message'} (${e.at})`, `  - Draft: ${e.drafted}`, `  - Sent: ${e.sent}`]));
  if (!s.worked.length && !s.edits.length) L.push('- Nothing to add yet.');
  L.push('', '## Next', `- ${s.next.replies} replies to answer, ${s.next.due} messages due, ${s.next.held} held.`);
  return L.join('\n') + '\n';
}
