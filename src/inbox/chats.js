// Every LinkedIn chat of the owner's inbox, for the Chats page (docs/design/chats.md): people on the desk and everybody else.
// No browser here. What is known of a chat comes from two places and is shown as one conversation:
//   chat_messages     the messages as they stand on LinkedIn, kept when a chat was opened, and the last one from the inbox list
//   outreach_events   what the desk wrote down about it, with the labels
//   heard(item)       a row of the inbox list that says something new (outreach/talks.js note)
//   keep(...)         a chat that was opened and read
//   list(), one()     for the page
//   read(id), all()   queue the reading of one chat, or of the whole list of chats
//   target(id)        whom a message in this chat would go to, for the sending
// A chat is named <login>:<name in the list>. Whole inboxes are kept only for the logins in config/accounts.json
// conversations.wholeInbox; of any other login only the people it holds are shown.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import * as logins from '../logins.js';
import * as Q from '../control/queue.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const ps = await fresh('people-store.js');
const { db, threadKey, owner } = ps;
db.exec(`CREATE TABLE IF NOT EXISTS chat_messages (
  login TEXT NOT NULL, thread_key TEXT NOT NULL, n INTEGER NOT NULL,       -- n: their order in the chat
  by TEXT, text TEXT, at TEXT, precision TEXT, file TEXT, PRIMARY KEY (login, thread_key, n)
)`);
for (const c of ['thread_url TEXT', 'read_at TEXT']) try { db.exec(`ALTER TABLE login_conversations ADD COLUMN ${c}`); } catch {} // there already

const now = () => new Date().toISOString();
export const plain = (t) => { const s = String(t ?? '').normalize('NFKC'); return s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase() || s.replace(/\s+/g, ''); };
/** the same words; the list may give a long message cut short */
const same = (a, b) => { const [x, y] = [plain(a), plain(b)]; return !!x && (x === y || (Math.min(x.length, y.length) >= 60 && (x.startsWith(y) || y.startsWith(x)))); };
export const whole = (login) => { try { return (JSON.parse(readFileSync(path.join(root, 'config', 'accounts.json'), 'utf8')).conversations?.wholeInbox ?? []).includes(login); } catch { return false; } };
const idOf = (login, name) => `${login}:${threadKey(name)}`;
const split = (id) => { const i = String(id ?? '').indexOf(':'); return i < 1 ? null : { login: id.slice(0, i), thread: id.slice(i + 1) }; };
const rowOf = (id) => { const t = split(id); return t ? db.prepare('SELECT * FROM login_conversations WHERE login = ? AND thread_key = ?').get(t.login, t.thread) ?? null : null; };
const saved = (login, thread) => db.prepare('SELECT * FROM chat_messages WHERE login = ? AND thread_key = ? ORDER BY n').all(login, thread);
const put = db.prepare('INSERT INTO chat_messages (login, thread_key, n, by, text, at, precision, file) VALUES (?,?,?,?,?,?,?,?)');

// ---------------------------------------------------------------- keeping
/** the last message, as the inbox list shows it */
export function heard({ login, name, by, snippet, at, precision }) {
  if (!['me', 'them'].includes(by) || !snippet) return;
  const thread = threadKey(name);
  const last = db.prepare('SELECT * FROM chat_messages WHERE login = ? AND thread_key = ? ORDER BY n DESC LIMIT 1').get(login, thread);
  if (last && last.by === by && same(last.text, snippet)) return;
  put.run(login, thread, (last?.n ?? -1) + 1, by, snippet, at ?? now(), precision ?? 'day', null);
}
/** a chat that was opened: its messages, oldest first. What LinkedIn no longer loaded at the top stays */
export function keep(login, name, messages, { url = null } = {}) {
  const thread = threadKey(name);
  const news = messages.filter((m) => m.text);
  if (!news.length) return 0;
  const old = saved(login, thread);
  // where the new ones begin among the old: the first two in a row that are the same
  const at = old.findIndex((m, i) => m.by === news[0].by && same(m.text, news[0].text) && (!old[i + 1] || !news[1] || same(old[i + 1].text, news[1].text)));
  const before = at >= 0 ? old.slice(0, at) : old.filter((m) => m.at && news[0].at && m.at < news[0].at && !news.some((x) => x.by === m.by && same(x.text, m.text)));
  db.exec('SAVEPOINT chat');
  try {
    db.prepare('DELETE FROM chat_messages WHERE login = ? AND thread_key = ?').run(login, thread);
    [...before, ...news].forEach((m, i) => put.run(login, thread, i, m.by, m.text, m.at ?? null, m.precision ?? 'day', m.file ?? null));
    const link = /\/messaging\/thread\/[^/?#]+/.test(url ?? '') ? url.split(/[?#]/)[0] : null;
    db.prepare('UPDATE login_conversations SET read_at = ?, unread = 0, thread_url = coalesce(?, thread_url) WHERE login = ? AND thread_key = ?').run(now(), link, login, thread);
    db.exec('RELEASE chat');
  } catch (e) { db.exec('ROLLBACK TO chat; RELEASE chat'); throw e; }
  return news.length;
}
/** a message of ours that went out from the desk */
export function sent(id, text) {
  const c = rowOf(id);
  if (!c) return;
  heard({ login: c.login, name: c.name, by: 'me', snippet: text, at: now(), precision: 'time' });
  db.prepare(`UPDATE login_conversations SET last_by = 'me', last_at = ?, precision = 'time', snippet = ?, unread = 0, seen_at = ?, wrote = 1 WHERE login = ? AND thread_key = ?`).run(now(), text.replace(/\s+/g, ' ').trim(), now(), c.login, c.thread_key);
}

// ---------------------------------------------------------------- the conversation as one
const EVENTS = `SELECT id, kind, text, at, occurred_at, occurred_precision, reply_class, suggested FROM outreach_events WHERE person_key = ? AND kind IN ('sent', 'replied', 'answered') AND text IS NOT NULL ORDER BY id`;
/** the messages as they stand on LinkedIn, with the desk's labels on them; what only the desk knows stands at its time.
 *  The desk writes several messages of theirs down as one reply: the last of them carries the label */
export function weave(messages, events) {
  const out = messages.map((m) => ({ id: null, by: m.by === 'me' ? 'us' : 'them', text: m.text, at: m.at, timed: m.precision === 'time', label: null, suggested: null, file: m.file ?? null }));
  const left = [];
  for (const e of events) {
    let hit = out.filter((m) => m.by === e.by && m.id == null && same(m.text, e.text));
    if (!hit.length && e.by === 'them') {
      const theirs = out.filter((m) => m.by === 'them' && m.id == null);
      for (let i = 0; i < theirs.length && !hit.length; i++) for (let j = i + 1; j < theirs.length; j++) if (plain(theirs.slice(i, j + 1).map((m) => m.text).join(' ')) === plain(e.text)) { hit = theirs.slice(i, j + 1); break; }
    }
    const m = hit.at(-1);
    if (!m) { left.push(e); continue; }
    if (hit.length === 1 && e.text.includes('\n') && !m.text.includes('\n')) m.text = e.text; // the inbox list leaves the paragraphs out
    Object.assign(m, { id: e.id, label: e.label, suggested: e.suggested, ...(e.timed && !m.timed ? { at: e.at, timed: true } : {}) });
  }
  for (const e of left) {
    const i = out.findLastIndex((m) => (m.at ?? '') <= (e.at ?? ''));
    out.splice(i + 1, 0, { ...e, file: null });
  }
  return out;
}

// ---------------------------------------------------------------- for the page
const people = `SELECT p.person_key, p.name, p.headline, p.profile_url, p.member_id, o.stage, o.step, o.cycle, o.closed_reason, o.next_due_at FROM people p LEFT JOIN outreach o USING (person_key) WHERE p.person_key = ?`;
const mayShow = (r) => whole(r.login) || (r.person_key && owner.ownerOf(r.person_key)?.login === r.login);
let names = null;
/** one line for each chat, the newest first */
export async function list({ login = null } = {}) {
  const [store, cs] = await Promise.all([fresh('outreach/store.js'), fresh('company-store.js')]);
  const rows = db.prepare('SELECT * FROM login_conversations WHERE ? IS NULL OR login = ?').all(login, login).filter(mayShow);
  const has = new Set(rows.map((r) => r.person_key).filter(Boolean));
  // somebody the desk wrote to whose chat was not seen in the list yet
  for (const e of db.prepare(`SELECT e.person_key, p.name, coalesce(w.login, max(e.login)) login, max(e.id) id FROM outreach_events e JOIN people p USING (person_key) LEFT JOIN person_owner w USING (person_key) WHERE e.kind IN ('sent', 'replied', 'answered') GROUP BY e.person_key`).all()) {
    if (has.has(e.person_key) || (login && e.login !== login) || !e.login || !e.name) continue;
    rows.push({ login: e.login, thread_key: threadKey(e.name), name: e.name, person_key: e.person_key, seen_at: '' });
  }
  const last = db.prepare(`SELECT kind, text, at, occurred_at, occurred_precision, reply_class FROM outreach_events WHERE person_key = ? AND kind IN ('sent', 'replied', 'answered') ORDER BY id DESC LIMIT 1`);
  const deals = new Map(db.prepare('SELECT id, person_key FROM deals WHERE outcome IS NULL AND person_key IS NOT NULL').all().map((d) => [d.person_key, d.id]));
  names ??= cs.db.prepare('SELECT name FROM companies WHERE company_key = ?');
  const chats = rows.map((r) => {
    const p = r.person_key ? db.prepare(people).get(r.person_key) : null;
    const e = r.person_key ? last.get(r.person_key) : null;
    const newer = e && e.at > (r.seen_at || ''); // written down by the desk after the list was looked at
    const l = newer || !r.last_at ? e && { by: e.kind === 'replied' ? 'them' : 'us', at: e.occurred_at ?? e.at, timed: (e.occurred_precision ?? 'time') === 'time', text: e.text } : { by: r.last_by === 'me' ? 'us' : r.last_by, at: r.last_at, timed: r.precision === 'time', text: r.snippet };
    const company = p?.stage ? store.companyFor(p.person_key) : null;
    return { id: `${r.login}:${r.thread_key}`, login: r.login, key: r.person_key ?? null, name: r.name, title: p?.headline ?? null, company_key: company, company: company ? names.get(company)?.name ?? null : null, last: l ?? null, label: e?.kind === 'replied' ? e.reply_class : null, unread: !!r.unread && l?.by === 'them', stage: p?.stage ?? null, deal: deals.get(r.person_key) ?? null };
  });
  const several = new Set(chats.map((c) => c.login)).size > 1;
  return { chats: chats.sort((a, b) => String(b.last?.at ?? '').localeCompare(String(a.last?.at ?? ''))), logins: several ? logins.all().map((l) => ({ id: l.id, label: l.label })) : [], stamp: stamp(login), listing: busyWith(`chats:list`), readable: (login ? [login] : logins.workable().map((l) => l.id)).filter(whole) };
}
/** changes when a chat did: an open page looks at it */
export const stamp = (login = null) => `${db.prepare('SELECT max(seen_at) t FROM login_conversations WHERE ? IS NULL OR login = ?').get(login, login).t ?? ''}|${db.prepare('SELECT max(read_at) t FROM login_conversations').get().t ?? ''}|${db.prepare(`SELECT max(id) n FROM outreach_events WHERE kind IN ('sent', 'replied', 'answered')`).get().n ?? 0}`;

/** the chat of a person: the one that is in the list, else the name it would have there */
export function idFor(key) {
  const r = db.prepare('SELECT login, thread_key FROM login_conversations WHERE person_key = ? ORDER BY last_at DESC LIMIT 1').get(key);
  if (r) return `${r.login}:${r.thread_key}`;
  const p = db.prepare('SELECT name FROM people WHERE person_key = ?').get(key);
  const login = owner.ownerOf(key)?.login ?? logins.workable()[0]?.id;
  return p?.name && login ? idOf(login, p.name) : null;
}
/** a row for somebody the desk knows and the list has not shown yet */
function standIn(id) {
  const t = split(id);
  if (!t) return null;
  const p = db.prepare(`SELECT p.person_key, p.name FROM people p WHERE p.person_key IN (SELECT person_key FROM outreach_events WHERE kind IN ('sent', 'replied', 'answered') UNION SELECT person_key FROM person_owner WHERE login = ?)`).all(t.login).find((x) => threadKey(x.name) === t.thread);
  return p ? { login: t.login, thread_key: t.thread, name: p.name, person_key: p.person_key } : null;
}
const nobody = (key) => (key && db.prepare('SELECT 1 FROM outreach_suppress WHERE person_key = ?').get(key) ? { code: 'do_not_contact', text: 'they asked not to be contacted' } : null);

/** one chat with all that is needed to answer it. null: there is none of that name */
export async function one(id) {
  const c = rowOf(id) ?? standIn(id);
  if (!c || !mayShow(c)) return null;
  const [store, camp, facts, { thread }] = await Promise.all([fresh('outreach/store.js'), fresh('campaigns/store.js'), fresh('campaigns/facts.js'), fresh('campaigns/thread.js')]);
  const p = c.person_key ? db.prepare(people).get(c.person_key) : null;
  const conversation = weave(saved(c.login, c.thread_key), p ? thread(db.prepare(EVENTS).all(p.person_key)) : []);
  if (!conversation.length && c.snippet && ['me', 'them'].includes(c.last_by)) conversation.push({ id: null, by: c.last_by === 'me' ? 'us' : 'them', text: c.snippet, at: c.last_at, timed: c.precision === 'time', label: null, suggested: null });
  const company = p?.stage ? store.companyFor(p.person_key) : null;
  const stop = nobody(p?.person_key);
  // answer: a running talk · step: the next message of the campaign · free: anybody else, in the owner's own words
  const talking = ['replied', 'meeting', 'client'].includes(p?.stage);
  const kind = stop ? 'none' : talking ? 'answer' : ['to_message', 'waiting'].includes(p?.stage) && p.step < 3 ? 'step' : 'free';
  const theirs = conversation.filter((m) => m.by === 'them' && m.id != null).at(-1);
  const m = kind === 'answer' && theirs ? camp.replyFor(theirs.id) : kind === 'step' ? camp.messageFor(p.person_key, p.step + 1, p.cycle ?? 1) : null;
  const since = conversation.at(-1)?.at ?? '';
  const next = m && m.written_at > since ? m : null;
  return {
    id: `${c.login}:${c.thread_key}`, login: c.login, name: c.name, key: p?.person_key ?? null, person: p && { name: p.name, headline: p.headline, profile: p.profile_url }, company_key: company, company: company ? (await fresh('company-store.js')).db.prepare('SELECT name FROM companies WHERE company_key = ?').get(company)?.name ?? null : null,
    stage: p?.stage ?? null, step: p?.step ?? 0, due_at: kind === 'step' ? p.next_due_at : null, deal: p ? db.prepare('SELECT id, step FROM deals WHERE person_key = ? AND outcome IS NULL ORDER BY id DESC').get(p.person_key) ?? null : null,
    conversation, unread: !!c.unread && c.last_by === 'them', whole: !!c.read_at, read_at: c.read_at ?? null, may_read: !!c.name, reading: reading(id),
    url: c.thread_url ?? (p ? ps.messageUrl(p) : null), kind, stop, message: next, left: p && !stop ? camp.left(p.person_key, next?.id) : [], // what was written before the last words is no answer to them: it stays among the suggestions
    file: facts.fileOf(company),
  };
}

// ---------------------------------------------------------------- reading on LinkedIn (src/tasks/read-chat.js, read-conversations.js)
/** is it on its way? { state: queued | running, why } or how the last try ended, when it failed */
function busyWith(dedupe) {
  const w = Q.db.prepare(`SELECT * FROM work WHERE dedupe = ? ORDER BY id DESC LIMIT 1`).get(dedupe);
  if (!w) return null;
  if (['queued', 'running'].includes(w.state)) return { state: w.state, why: w.waiting ?? null };
  return w.state === 'failed' && Date.now() - new Date(w.finished_at) < 10 * 60000 ? { state: 'failed', why: String(w.error ?? 'no answer').split('\n')[0].slice(0, 200) } : null;
}
const reading = (id) => busyWith(`chat:${id}`);
export async function read(id) {
  const c = rowOf(id) ?? standIn(id);
  if (!c || !mayShow(c)) return { ok: false, error: 'no such chat' };
  const no = await (await fresh('outreach/paste.js')).cannot(c.login);
  if (no) return { ok: false, error: no };
  for (const w of Q.queued(c.login)) if (w.dedupe?.startsWith('chat:') && w.dedupe !== `chat:${id}`) Q.cancel(w.id, 'another chat was opened'); // only the one that is looked at
  Q.enqueue({ login: c.login, kind: 'adhoc', task: 'src/tasks/read-chat.js', args: { chat: id, ignoreQuiet: true }, priority: Q.PRIORITY.button, source: 'button', dedupe: `chat:${id}` });
  Q.wake(c.login);
  return { ok: true };
}
/** the whole list of chats, down to the oldest: names, times and last messages. It opens none of them */
export async function all(login = null) {
  const l = login ?? logins.workable().map((x) => x.id).find(whole);
  if (!l || !whole(l)) return { ok: false, error: 'the whole inbox is not kept for this login (config/accounts.json conversations.wholeInbox)' };
  const no = await (await fresh('outreach/paste.js')).cannot(l);
  if (no) return { ok: false, error: no };
  Q.enqueue({ login: l, kind: 'network', task: 'src/tasks/read-conversations.js', args: { mode: 'list', ignoreQuiet: true }, priority: Q.PRIORITY.button, source: 'button', dedupe: 'chats:list' });
  Q.wake(l);
  return { ok: true };
}

// ---------------------------------------------------------------- writing in a chat that is no part of the campaign
/** who a message in this chat goes to, and what stands in the way */
export async function target(id) {
  const c = rowOf(id);
  if (!c || !mayShow(c)) return null;
  const { lock } = await fresh('outreach/gate.js');
  const p = c.person_key ? db.prepare(people).get(c.person_key) : null;
  return { login: c.login, name: c.name, key: p?.person_key ?? null, member: p?.member_id ?? null, thread: decodeURIComponent(c.thread_url?.match(/\/messaging\/thread\/([^/?#]+)/)?.[1] ?? '') || null, url: c.thread_url ?? (p?.member_id ? ps.messageUrl(p) : null), hold: nobody(p?.person_key) ?? (p ? lock(owner.locker()(p.person_key, c.login)) : null) };
}
/** was this chat read before, with this message in it? Then everything above it is here already */
export const holds = (id, m) => { const c = rowOf(id); return !!c?.read_at && !!m && saved(c.login, c.thread_key).some((x) => x.by === m.by && same(x.text, m.text)); };
export const theirWords = (id) => { const t = split(id); return t ? saved(t.login, t.thread).filter((m) => m.by === 'them').map((m) => m.text) : []; };
