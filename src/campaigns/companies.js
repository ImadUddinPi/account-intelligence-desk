// What the Companies, Campaigns and Deals pages show (src/routes/desk.js): every company with its one status, one company
// in full, the campaigns with their results, and the deals. Reads the ladder, the message desk and the campaign store.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const camp = await fresh('campaigns/store.js');
const { STATUS } = await fresh('campaigns/status.js');
const { listOf, sampleOf } = await fresh('campaigns/facts.js');
const { thread } = await fresh('campaigns/thread.js');
const { readCopy, slugOf } = await fresh('outreach/copyfile.js');
const db = camp.db;
const ladder = async () => (await fresh('accounts/ladder.js')).compute({ include: 'all' });
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };

/** one line per company */
const line = (a) => ({
  key: a.company_key, name: a.name, type: a.type, tier: a.tier, rank: a.rank, hq: a.hq, size: a.size, status: a.where.status, label: a.where.label, text: a.where.text, person: a.where.person_name, next: a.next.text, until: a.where.until,
  campaign: a.campaign?.name ?? null, campaign_id: a.campaign?.id ?? null, deal: a.deal, email: a.email ? { side: a.email.side, first_on: a.email.first_on, people: a.email.people, why: a.email.why } : null, people: a.counts.people, touched: a.last_touch, need: a.need?.score ?? null, event: a.next_event, login: a.login, hold: !!a.hold,
});
export async function list({ login = null } = {}) {
  const r = await ladder();
  const rows = r.accounts.filter((a) => !login || !a.login || a.login === login).map(line);
  return { at: r.at, status: STATUS, campaigns: camp.campaigns().filter((c) => c.state !== 'ended').map((c) => ({ id: c.id, name: c.name, state: c.state })), companies: rows };
}

/** everything about one company: its people in the order they are asked, the conversations, what is known and where from */
export async function one(key) {
  const r = await ladder();
  const a = r.accounts.find((x) => x.company_key === key);
  if (!a) return null;
  const [rs, as, turn, al] = await Promise.all([fresh('accounts/research.js'), fresh('accounts/store.js'), fresh('accounts/turn.js'), fresh('accounts/allocator.js')]);
  const d = rs.dossier(key);
  const keys = a.people.map((p) => p.person_key);
  const marks = keys.map(() => '?').join(',');
  const ev = keys.length ? db.prepare(`SELECT e.*, p.name FROM outreach_events e LEFT JOIN people p USING (person_key) WHERE e.person_key IN (${marks}) AND e.kind IN ('sent', 'replied', 'closed', 'answered') AND NOT (e.kind = 'closed' AND e.source = 'system' AND e.text <> 'no reply') ORDER BY e.id`).all(...keys) : [];
  const tried = new Map((a.turn?.tried ?? []).map((t) => [t.person_key, t]));
  const people = a.people.map((p) => ({ key: p.person_key, name: p.name, title: p.title, standing: p.standing, slot: p.slot, place: turn.placeOf(p), affiliation: al.affiliation(p, a), state: p.state, outreach: p.outreach, invited_at: p.invited_at, accepted_at: p.accepted_at, last_sent_at: p.last_sent_at, closed_reason: p.closed_reason, profile: p.profile_url, location: p.location, tried: tried.get(p.person_key)?.why ?? null, now: a.turn?.person?.person_key === p.person_key }))
    .sort((x, y) => y.now - x.now || !!y.invited_at - !!x.invited_at || (x.place ?? 9) - (y.place ?? 9));
  const log = [
    ...a.people.flatMap((p) => [p.invited_at && { at: p.invited_at, text: `${p.name} was invited` }, p.accepted_at && { at: p.accepted_at, text: `${p.name} accepted` }]).filter(Boolean),
    ...ev.map((e) => ({ at: e.occurred_at ?? e.at, text: { sent: `Message to ${e.name}`, replied: `${e.name} answered`, closed: `${e.name}: ${e.text ?? 'closed'}`, answered: `You answered ${e.name}` }[e.kind], body: ['sent', 'replied', 'answered'].includes(e.kind) ? e.text : null, them: e.kind === 'replied' })),
    ...db.prepare('SELECT * FROM company_ends WHERE company_key = ?').all(key).flatMap((e) => [{ at: e.at, text: `${STATUS[e.kind]}${e.why ? `: ${e.why}` : ''}` }, e.ended_at && { at: e.ended_at, text: 'Taken up again' }]).filter(Boolean),
    ...as.events(key, 40).filter((e) => ['tier', 'decision', 'status', 'login'].includes(e.kind)).map((e) => ({ at: e.at, text: `${{ tier: 'List', decision: 'Your decision', status: 'Status', login: 'Login' }[e.kind]}: ${e.detail}` })),
  ].sort((x, y) => String(y.at).localeCompare(String(x.at)));
  const { saying } = await fresh('accounts/quote.js');
  const copy = readCopy(slugOf(key));
  const list = listOf(key);
  return {
    ...line(a), website: a.website, linkedin: a.linkedin_url, need_why: reasons(a, d, copy), turn: { state: a.turn?.state, why: a.turn?.why ?? null, tried: a.turn?.tried ?? [] }, hold: a.hold, closed: a.closed, decision: a.decision, warnings: a.warnings,
    people: people.slice(0, 40), log: log.slice(0, 60),
    claims: copy?.version === 3 ? (copy.claims ?? []).map(({ id, says, source, evidence, verified_at, verified_by, expires_on, why_not }) => ({ id, says, source, evidence, verified_at, verified_by, expires_on, why_not })) : [], slug: slugOf(key), notes: copy?.notes ?? [], hold_answer: copy?.hold_answer ?? null,
    sample: ((x) => x && { n: x.n, show: x.show, slug: x.slug, top: x.top.map((t) => t.name), old: x.old })(sampleOf(key)),
    list: list && { n: list.n, rivals: list.rivals, built_at: list.built_at, slug: list.slug, exists: list.exists, companies: list.companies.slice(0, 60).map((c) => ({ name: c.name, at: c.seen_at.map((s) => s.rival), url: c.seen_at[0].url })) },
    signals: once(d.signals.filter((s) => s.type !== 'change.page').slice(0, 40).map((s) => ({ type: s.type, at: s.at, text: saying(s.type, s.evidence, 220), url: s.url, source: s.source }))).slice(0, 25), jobs: d.jobs.slice(0, 12), events: d.editions.filter((e) => e.starts_on >= new Date().toISOString().slice(0, 10)).slice(0, 5),
    messages: keys.length ? db.prepare(`SELECT m.id, m.person_key, m.kind, m.text, m.score, m.state, m.written_at, p.name FROM messages m LEFT JOIN people p USING (person_key) WHERE m.company_key = ? ORDER BY m.id DESC LIMIT 12`).all(key) : [], deals: camp.deals().filter((x) => x.company_key === key),
  };
}
/** the same job seen again on another day is one line */
const once = (list) => { const seen = new Set(); return list.filter((s) => { const k = `${s.type} ${String(s.text).replace(/\s*[·|]\s*posted.*$/i, '').toLowerCase()}`; return !seen.has(k) && seen.add(k); }); };
const SALES = /sponsor|exhibit|partnership|commercial|business development|\bsales\b|account (?:executive|manager)|revenue/i;
/** why this company may need us now: news found on its page, then sales roles it is hiring for, then what the account file says */
function reasons(a, d, copy) {
  const today = new Date().toISOString().slice(0, 10);
  const news = (copy?.version === 3 ? copy.claims ?? [] : []).filter((c) => c.kind === 'news' && c.verified_at && (!c.expires_on || c.expires_on >= today)).map((c) => ({ text: c.says, url: c.source }));
  const roles = [...new Map(d.jobs.filter((j) => SALES.test(j.title ?? '')).map((j) => [String(j.title).toLowerCase(), { text: `Hiring: ${j.title}` }])).values()].slice(0, 2);
  const rest = (a.need?.top ?? []).filter((r) => { const t = typeof r === 'string' ? r : r?.text ?? r?.reason ?? r?.why ?? r?.label ?? ''; return !/^delegates:/i.test(t) && !(/^hiring/i.test(t) && (roles.length || !SALES.test(t))); });
  return [...news, ...roles, ...rest];
}
/** action: end { kind, until, why } · reopen · campaign { id } · deal { person_key } · login { to } · focus actions (approve, reject, pause, resume, note) */
export async function act(b = {}) {
  const key = String(b.key ?? '');
  const a = (await ladder()).accounts.find((x) => x.company_key === key);
  if (!a) return { ok: false, error: 'no such company' };
  if (b.action === 'reopen') {
    camp.reopenCompany(key);
    if (['cold', 'paused', 'disqualified'].includes(a.status)) (await fresh('accounts/store.js')).update(key, { status: 'active', status_reason: null, cold_until: null });
    return { ok: true };
  }
  if (b.action === 'end') {
    if (!['lost', 'later'].includes(b.kind)) return { ok: false, error: 'lost or later?' };
    const until = b.kind === 'later' ? new Date(`${String(b.until ?? '').slice(0, 10)}T08:00:00`) : null;
    if (until && (isNaN(until) || until <= new Date())) return { ok: false, error: 'pick a date after today' };
    if (a.deal) return camp.closeDeal(a.deal, b.kind, { until: b.until, why: b.why ? String(b.why).slice(0, 300) : null });
    camp.endCompany(key, b.kind, { until: until?.toISOString() ?? null, why: b.why ? String(b.why).slice(0, 300) : null });
    return { ok: true };
  }
  if (b.action === 'campaign') {
    if (!b.id) camp.takeOut(key);
    else if (!camp.campaign(Number(b.id))) return { ok: false, error: 'no such campaign' };
    else camp.putIn(key, Number(b.id));
    return { ok: true };
  }
  if (b.action === 'deal') return camp.openDeal(key, b.person_key ?? a.turn?.person?.person_key ?? null, { from: 'Opened by you' });
  if (b.action === 'login') return (await fresh('people-store.js')).owner.handCompany(key, String(b.to ?? ''));
  return (await fresh('accounts/focus.js')).act(key, String(b.action ?? ''), { by: 'owner', reason: b.reason ?? null, note: b.note ?? null });
}

/** the campaigns with what came of them. Counted over everything done at their companies, before there were campaigns too */
export async function campaigns() {
  const r = await ladder();
  const zero = () => ({ companies: 0, invited: 0, accepted: 0, messaged: 0, replied: 0, deals: 0, won: 0, status: {} });
  const by = new Map(camp.campaigns().map((c) => [c.id, { ...c, results: zero(), people: { invited: 0, accepted: 0 } }]));
  const wrote = new Set(db.prepare(`SELECT DISTINCT person_key FROM outreach_events WHERE kind = 'sent'`).all().map((x) => x.person_key));
  const said = new Set(db.prepare(`SELECT DISTINCT person_key FROM outreach_events WHERE kind = 'replied'`).all().map((x) => x.person_key));
  const deals = Map.groupBy(camp.deals(), (d) => d.company_key);
  const none = [];
  for (const a of r.accounts) {
    const c = by.get(a.campaign?.id);
    if (!c) { none.push(a.company_key); continue; }
    const s = c.results;
    s.companies++;
    s.status[a.where.status] = (s.status[a.where.status] ?? 0) + 1;
    s.invited += a.people.some((p) => p.invited_at) ? 1 : 0;
    s.accepted += a.people.some((p) => p.state === 'accepted' && p.invited_at) ? 1 : 0;
    s.messaged += a.people.some((p) => wrote.has(p.person_key)) ? 1 : 0;
    s.replied += a.people.some((p) => said.has(p.person_key)) ? 1 : 0;
    s.deals += deals.has(a.company_key) ? 1 : 0;
    s.won += (deals.get(a.company_key) ?? []).some((d) => d.outcome === 'won') ? 1 : 0;
    c.people.invited += a.people.filter((p) => p.invited_at).length;
    c.people.accepted += a.people.filter((p) => p.state === 'accepted' && p.invited_at).length;
  }
  const L = await fresh('logins.js');
  // the owner's tripwires (docs/design/campaign-system.md "Goal")
  const people = { written: wrote.size, answered: said.size, lists: db.prepare(`SELECT count(*) n FROM deals WHERE step IN ('list_sent', 'offer_made')`).get().n };
  return { campaigns: [...by.values()], uncovered: none.length, people, ways: { ...camp.ways(), enough: camp.ENOUGH, winner: camp.winner() }, status: STATUS, logins: L.all().map((l) => ({ id: l.id, label: l.label })) };
}

const who = (key) => key && db.prepare('SELECT person_key, name, headline, profile_url, location FROM people WHERE person_key = ?').get(key);
export async function deals() {
  const names = new Map((await ladder()).accounts.map((a) => [a.company_key, a]));
  const said = db.prepare(`SELECT reply_class label, COALESCE(occurred_at, at) at FROM outreach_events WHERE person_key = ? AND kind = 'replied' ORDER BY id DESC LIMIT 1`); // the flag of their last reply
  return { steps: camp.DEAL_STEPS, outcomes: camp.OUTCOMES, deals: camp.deals().map((d) => ({ ...d, company: names.get(d.company_key)?.name ?? d.company_key, person: who(d.person_key)?.name ?? null, said: (d.person_key && said.get(d.person_key)) || null, event: names.get(d.company_key)?.next_event ?? null, last: db.prepare('SELECT at, kind, text FROM deal_log WHERE deal_id = ? ORDER BY id DESC LIMIT 1').get(d.id) ?? null })) };
}
/** one deal with everything needed to go deep: the conversation, the company, what was sent, the drafted answer */
export async function dealPage(id) {
  const d = camp.deal(id);
  if (!d) return null;
  const c = await one(d.company_key);
  const conv = d.person_key ? thread(db.prepare(`SELECT id, kind, text, at, occurred_at, occurred_precision, reply_class, suggested FROM outreach_events WHERE person_key = ? AND kind IN ('sent', 'replied', 'answered') ORDER BY id`).all(d.person_key)) : []; // timed: the hour is known, not only the day
  const last = conv.filter((e) => e.by === 'them').at(-1);
  const copy = readCopy(slugOf(d.company_key));
  const first = String(who(d.person_key)?.name ?? '').split(' ')[0];
  const answer = last ? camp.replyFor(last.id) : d.person_key ? camp.messageFor(d.person_key, conv.length + 1, db.prepare('SELECT cycle FROM outreach WHERE person_key = ?').get(d.person_key)?.cycle ?? 1) : null;
  const next = answer && answer.written_at > (conv.at(-1)?.at ?? '') ? answer : null;
  return { left: d.person_key ? camp.left(d.person_key, next?.id) : [], ...d, step_name: camp.DEAL_STEPS[d.step], steps: camp.DEAL_STEPS, person: who(d.person_key), conversation: conv, // before they have said anything, the message is the next one of the sequence
    answer: next, reply_id: last?.id ?? null, delivery: copy?.delivery?.text ? copy.delivery.text.replace(/\{first\}/g, first) : null, company: c, replyLines: (await fresh('outreach/store.js')).config().replyLines ?? {} };
}
