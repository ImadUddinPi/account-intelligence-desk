// What needs the owner today, in one list (docs/design/campaign-system.md "Screens"). Built from the message desk
// (outreach/store.js), the ladder, the deals and what is waiting for a yes or no.
//   data({ login }) -> { reply, first, follow, deals, decide, aside, pasted, waiting, counts, ... }
// Order: replies, first messages, follow-ups, deal steps, Decide. Nothing here opens LinkedIn.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const camp = await fresh('campaigns/store.js');
const { readCopy, copyPath, writeJson, slugOf } = await fresh('outreach/copyfile.js');
const { STATUS } = await fresh('campaigns/status.js');
const { fileOf } = await fresh('campaigns/facts.js');
const { thread: read } = await fresh('campaigns/thread.js');
const db = camp.db;
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };

/** the conversation with one person, as far as it was read */
const thread = (row) => read(row.history);
/** when somebody answered their last words: by a click, or read in the conversation list. null: the last word is theirs */
function answered(row) {
  const i = row.history.findLastIndex((e) => e.kind === 'replied');
  const mine = i < 0 ? null : row.history.slice(i + 1).filter((e) => ['answered', 'sent'].includes(e.kind)).at(-1);
  return mine ? mine.occurred_at ?? mine.at : null;
}
const LIMIT = /\d+ characters \(aim/;
/** one person's row for the page */
export function shape(row) {
  const d = row.draft;
  return {
    key: row.key, name: row.person.name, title: row.person.title || row.person.headline || '', profile: row.person.profile_url, location: row.person.location,
    company: row.account?.name ?? row.person.company ?? null, company_key: row.account?.key ?? row.person.company_key ?? null, tier: row.account?.tier ?? null, where: row.account?.where ?? null, campaign: row.account?.campaign ?? null, email: row.account?.email ?? null, deal: row.account?.deal ?? null,
    login: row.login, holder: row.holder, flags: row.flags, lock: row.lock ?? null, gate: row.gate ? { code: row.gate.code, text: row.gate.text, until: row.gate.until ?? null } : null,
    step: row.step, next_step: row.next_step, due_at: row.due_at, overdue: row.overdue, send_after: row.send_after ?? null, planned_for: row.planned_for ?? null, q: row.q, account: row.account ? { key: row.account.key, tier: row.account.tier } : null, role: row.role, why: row.why,
    file: row.step > 0 ? fileOf(row.account?.key ?? row.person.company_key ?? null) : null,
    left: camp.left(row.key, d?.id ?? null),
    draft: d ? { ...d, older: d.source !== 'written for them', checks: d.checks.filter((x) => !LIMIT.test(x.msg)) } : null, thread: thread(row), note: row.note ?? null, pasted_at: row.pasted_at,
  };
}

// ---------------------------------------------------------------- Decide: a yes or no each, with a recommendation
const OUTSIDE = /outside your NA\/EU\/AU/i;
const NOT_ORGANISER = /not an event organi[sz]er|exhibit[- ]building|suppl(?:y|ies) |contractor|competitor|do not run shows|rather than running events/i;
function askCompany(a, person) {
  const said = OUTSIDE.test(a.hold) ? ['no', 'Your rule is North America, Europe and Australia only'] : NOT_ORGANISER.test(a.hold) ? ['no', 'The offer is for companies that run events'] : [null, 'Look at the source first'];
  return { id: `company:${a.company_key}`, kind: 'company', title: a.name, company_key: a.company_key, text: a.hold, person: person?.name ?? null, person_key: person?.person_key ?? null, profile: person?.profile_url ?? null, link: a.website ?? a.linkedin_url, recommend: said[0], because: said[1], yes: 'Write to them', no: 'Leave them out', urgent: !!person };
}
function questions(desk, ladder) {
  const out = [];
  const byKey = new Map(desk.contacts.map((c) => [c.key, c]));
  const passed = new Set(camp.setAside('works')); // their turn has passed on; the question can still be answered
  for (const c of desk.contacts) {
    if (c.gate?.code !== 'employer' || (c.account?.turn !== c.key && !passed.has(c.key))) continue;
    const other = /names another employer|profile says they work at|said they do not work/.test(c.gate.text);
    out.push({ id: `works:${c.key}`, kind: 'works', title: `Does ${c.person.name} work at ${c.account.name}?`, company_key: c.account.key, person: c.person.name, person_key: c.key, profile: c.person.profile_url, text: `Their headline: "${c.person.headline ?? c.person.title ?? 'empty'}"${c.employer_seen ? `. Their profile says they work at ${c.employer_seen}` : ''}`,
      recommend: other ? 'no' : null, because: other ? 'They name another employer. The next person there gets the turn' : 'Nothing read so far says so. Look at the profile', yes: 'Yes, they do', no: 'No', urgent: true });
  }
  for (const a of ladder.accounts) if (a.hold && !a.closed) out.push(askCompany(a, a.turn?.state === 'write' ? a.turn.person : null));
  for (const x of desk.ask ?? []) out.push({ id: `who:${x.id}`, kind: 'who', ask: x.id, title: `Which ${x.name} is this?`, text: `${x.last_by === 'them' ? 'They wrote' : 'You wrote'}${x.snippet ? `: "${x.snippet}"` : ''}`, options: [...x.candidates.map((p) => ({ key: p.key, label: `${p.name}, ${p.title || p.company}` })), { key: '', label: 'Somebody else' }], recommend: null, because: null, urgent: true });
  for (const x of desk.overlaps ?? []) if (x.contested || x.kind === 'contested') out.push({ id: `overlap:${x.key}`, kind: 'overlap', overlap: x, title: `Two logins are in touch with ${byKey.get(x.key)?.person.name ?? x.name ?? x.key}`, text: x.text ?? null, person_key: x.key, recommend: null, because: null, urgent: true });
  for (const x of desk.referrals ?? []) out.push({ id: `referral:${x.id}`, kind: 'referral', referral: x.id, title: `${x.by} pointed us to ${x.name}`, text: x.account ? `At ${x.account}. Find them and send an invitation` : 'Find them and send an invitation', link: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${x.name} ${x.account ?? ''}`.trim())}`, recommend: null, because: null, urgent: true });
  for (const x of desk.drafts ?? []) out.push({ id: `left:${x.key}:${x.login}`, kind: 'left', title: `A message is still in the chat box with ${x.name}`, text: `In ${x.label}: delete it there. ${x.why ?? ''}`, person_key: x.key, login: x.login, recommend: null, because: null, urgent: true });
  return out;
}
/** b: { id, answer: yes | no | <key> , ... } from the page */
export async function decide({ id, answer, login = null }) {
  const [kind, ...rest] = String(id ?? '').split(':');
  const key = rest.join(':');
  const desk = await fresh('outreach/store.js');
  let r = { ok: true };
  if (answer === 'undo') {
    if (kind === 'works') r = await desk.act(key, 'undo', { login });
    else if (kind === 'company') {
      const copy = readCopy(slugOf(key));
      if (!copy?.hold_answer) return { ok: false, error: 'there is nothing to take back' };
      const { hold_answer, ...rest } = copy;
      writeJson(copyPath(slugOf(key)), { ...rest, hold: hold_answer.was });
      if (hold_answer.answer === 'no') camp.reopenCompany(key);
    } else return { ok: false, error: 'this one cannot be taken back' };
    if (r.ok) db.prepare('UPDATE decisions SET answered_at = NULL, answer = NULL WHERE key = ?').run(id);
    return r;
  }
  if (kind === 'works') r = await desk.act(key, 'works_here', { yes: answer === 'yes', login });
  else if (kind === 'company') {
    const file = copyPath(slugOf(key));
    const copy = readCopy(slugOf(key));
    if (!copy?.hold) return { ok: false, error: 'this question was answered already' };
    if (answer === 'yes') writeJson(file, { ...copy, hold: null, hold_answer: { was: copy.hold, answer: 'yes', at: new Date().toISOString() } });
    else {
      writeJson(file, { ...copy, hold: null, hold_answer: { was: copy.hold, answer: 'no', at: new Date().toISOString() } });
      camp.endCompany(key, 'lost', { why: 'You left them out' });
    }
  } else if (kind === 'who') r = (await fresh('outreach/talks.js')).answer(Number(key), answer || null);
  else if (kind === 'referral') r = await desk.act(null, 'referral_done', { id: Number(key) });
  else if (kind === 'left') r = await desk.act(rest.slice(0, -1).join(':'), 'draft_deleted', { from: rest.at(-1) });
  else return { ok: false, error: 'unknown question' };
  if (r.ok) camp.answered(id, String(answer));
  return r;
}

export async function data({ login = null } = {}) {
  const [desk, ladder, w] = await Promise.all([fresh('outreach/store.js').then((m) => m.list({ login })), fresh('accounts/ladder.js').then((m) => m.compute({ include: 'all' })), fresh('campaigns/writer.js')]);
  const today = new Date().toLocaleDateString('sv-SE');
  const rows = desk.contacts.filter((c) => !c.elsewhere && c.audience !== 'network');
  const names = new Map(ladder.accounts.map((a) => [a.company_key, a]));
  // ---- replies: not labelled yet, or a question nobody answered
  const reply = []; // they spoke last, or nobody said yet what kind of reply it is
  const quiet = []; // we spoke last, and it has been still for some days
  for (const c of rows) {
    if (c.stage !== 'replied' && !c.reply_open) continue;
    const last = c.reply ?? c.history.filter((e) => e.kind === 'replied').at(-1) ?? null;
    const done = answered(c);
    const open = !!c.reply_open;
    if (!open && c.account?.deal) continue; // the deal page has it now
    const written = last ? camp.replyFor(last.id) : null;
    const next = written && written.written_at > (done ?? last.occurred_at ?? last.at) ? written : null; // else the talk went on without it
    const x = { ...shape(c), left: camp.left(c.key, next?.id), reply: last && { id: last.id, text: last.text, at: last.occurred_at ?? last.at, label: last.reply_class ?? null, suggested: parse(last.suggested) }, answered_at: done, unlabelled: open, answer: next, list: c.list ?? null, file: fileOf(c.account?.key ?? c.person.company_key ?? null) };
    if (!done || open) reply.push(x);
    if (done && camp.workingDays(done) >= w.config().quietDays) quiet.push(x);
  }
  // ---- messages to send
  const first = rows.filter((c) => c.step === 0 && ['overdue', 'first', 'nocopy', 'later'].includes(c.q)).map(shape);
  const follow = [...quiet.map((x) => ({ ...x, quiet: true })), ...rows.filter((c) => c.step > 0 && ['follow', 'nocopy', 'later'].includes(c.q)).map(shape)];
  const pasted = rows.filter((c) => c.q === 'pasted').map(shape);
  // ---- deals with a step that is due, or with none planned
  const person = db.prepare('SELECT name, profile_url, headline FROM people WHERE person_key = ?');
  const deals = camp.deals().filter((d) => !d.outcome).map((d) => ({ ...d, company: names.get(d.company_key)?.name ?? d.company_key, person: person.get(d.person_key ?? '')?.name ?? null, step_name: camp.DEAL_STEPS[d.step] }));
  const due = deals.filter((d) => !d.next_on || d.next_on <= today);
  // ---- questions
  const asked = questions(desk, ladder);
  const known = camp.decisions(asked.map((q) => q.id));
  const open = asked.map((q) => ({ ...q, since: known.get(q.id).since, aside: known.get(q.id).set_aside_at })).sort((a, b) => b.urgent - a.urgent);
  const decide = open.filter((q) => !q.aside);
  const waiting = rows.filter((c) => c.stage === 'waiting').sort((a, b) => String(a.next_due_at).localeCompare(String(b.next_due_at)));
  return {
    at: new Date().toISOString(), view: login, logins: desk.logins, queue: desk.queue, reader: desk.reader, lint: desk.lint, replyLines: desk.replyLines,
    reply: reply.sort((a, b) => String(a.reply?.at).localeCompare(String(b.reply?.at))), quiet, first, follow, pasted, deals: due, decide, aside: open.filter((q) => q.aside),
    waiting: waiting.map((c) => ({ key: c.key, name: c.person.name, company: c.account?.name ?? null, company_key: c.account?.key ?? null, last_sent_at: c.last_sent_at, next_due_at: c.next_due_at, step: c.step, login: c.login })),
    later: { deals: deals.length - due.length }, writer: { ...w.config(), last: lastRun() }, status: STATUS,
    counts: { reply: reply.length, first: first.length, follow: follow.length, deals: due.length, decide: decide.length },
  };
}
/** the last morning run, for the line at the top */
export function lastRun() {
  const f = path.join(root, 'data', 'morning.json');
  return existsSync(f) ? parse(readFileSync(f, 'utf8')) : null;
}
/** how many things wait, for the number in the top bar; kept for 45 seconds, since every open page asks */
let was = { t: 0, login: null, v: null };
export async function count({ login = null } = {}) {
  if (was.v && was.login === login && Date.now() - was.t < 45000) return was.v;
  const d = await data({ login });
  was = { t: Date.now(), login, v: { ...d.counts, total: Object.values(d.counts).reduce((a, b) => a + b, 0) } };
  return was.v;
}
