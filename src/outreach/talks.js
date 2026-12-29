// What the LinkedIn conversation list means for the desk (docs/design/outreach-desk.md). src/tasks/read-conversations.js
// reads the page; this module decides, for each conversation, whether a message went out, a reply came in or the owner
// wrote by hand, and records it through the desk store. No browser here.
//   matcher()        name in the list -> the one connection it can be, or the owner is asked
//   needsOpening()   the preview line cannot settle it: the conversation has to be read
//   settle()         write down what happened
//   note()           a conversation with someone this login does not hold, or nobody we know: name, time and who wrote last
// Every conversation belongs to the login whose list it is in (item.login). Only the login that holds a person writes to
// their desk row; for any other login the conversation is noted, so the lock knows about it.
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import * as logins from '../logins.js';

const store = await import(pathToFileURL(path.join(root, 'src', 'outreach', 'store.js')).href + `?t=${codeStamp()}`);
const { db, inv, owner, threadKey } = await import(pathToFileURL(path.join(root, 'src', 'people-store.js')).href + `?t=${codeStamp()}`);
const chats = await import(pathToFileURL(path.join(root, 'src', 'inbox', 'chats.js')).href + `?t=${codeStamp()}`);
const DAY = 86400000;
const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const row = (key) => db.prepare('SELECT * FROM outreach WHERE person_key = ?').get(key);
const known = (key, login) => db.prepare('SELECT * FROM login_conversations WHERE login = ? AND person_key = ? ORDER BY seen_at DESC LIMIT 1').get(login, key);
const holder = (key) => owner.ownerOf(key)?.login ?? null;
/** does this login keep the person's desk row? */
export const keeps = (key, login) => !!row(key) && [login, null].includes(holder(key));

/** the preview starts with the text we have? (the list cuts it short, so only the beginning is compared) */
export function sameText(preview, text) {
  const a = norm(String(preview ?? '').replace(/(…|\.\.\.)\s*$/, ''));
  const b = norm(text);
  return a.length >= 12 ? b.startsWith(a.slice(0, 80)) : a.length > 0 && a === b;
}

/** a name as written, and without what people add to it: "Jane Doe, PMP" and "Jane Doe (she/her)" are also "Jane Doe" */
const forms = (name) => {
  const s = String(name ?? '');
  const bare = s.replace(/\([^)]*\)/g, ' ').split(/[,|]/)[0];
  return [...new Set([norm(s), norm(bare)])].filter((n) => n.includes(' ') || n === norm(s)).filter(Boolean);
};

/** who can this name be? { key } the one person · { ask: [keys] } several share it and at least one is ours · null nobody
 *  we know. Looked for among this login's own connections and everyone a login holds or has invited. */
export function matcher(login = logins.must()) {
  const by = new Map();
  const put = (name, key) => {
    if (!key) return;
    for (const n of forms(name)) {
      if (!by.has(n)) by.set(n, new Set());
      by.get(n).add(key);
    }
  };
  const never = owner.notSame(login); // the owner said this login's conversation under that name is with somebody else
  for (const r of db.prepare('SELECT slug, name FROM login_connections WHERE login = ?').all(login)) put(r.name, r.slug);
  const ours = new Set();
  for (const r of db.prepare(`SELECT person_key, name FROM people WHERE person_key IN (SELECT person_key FROM outreach UNION SELECT person_key FROM person_owner UNION SELECT person_key FROM connect_queue WHERE state IN ${inv.sql(inv.LIVE)})`).all()) {
    put(r.name, r.person_key);
    ours.add(r.person_key);
  }
  return (name) => {
    const all = [...new Set(forms(name).flatMap((n) => [...(by.get(n) ?? [])]))].filter((k) => !never.has(k));
    if (!all.length || /^linkedin (member|user)$/i.test(name)) return null;
    if (all.length === 1) return { key: all[0] };
    return all.some((k) => ours.has(k)) ? { ask: all } : null;
  };
}

/** the owner decides who it was; asked once per message */
export function ask(item, keys) {
  note(item, null);
  if (db.prepare('SELECT 1 FROM conversation_questions WHERE login = ? AND name = ? AND (snippet = ? OR resolved_at IS NULL)').get(item.login, item.name, item.snippet)) return false;
  db.prepare('INSERT INTO conversation_questions (name, candidates, snippet, last_at, last_by, asked_at, login) VALUES (?,?,?,?,?,?,?)').run(item.name, JSON.stringify(keys), item.snippet, item.at, item.by, new Date().toISOString(), logins.must(item.login, 'a conversation'));
  return true;
}
/** the owner's answer: this person (key), or none of them (no key) */
export function answer(id, key) {
  const x = db.prepare('SELECT * FROM conversation_questions WHERE id = ? AND resolved_at IS NULL').get(id);
  if (!x) return { ok: false, error: 'already answered' };
  if (key && !JSON.parse(x.candidates).includes(key)) return { ok: false, error: 'not one of the people asked about' };
  if (key) {
    const it = { login: x.login, name: x.name, snippet: x.snippet, at: x.last_at, by: x.last_by, precision: 'day' };
    if (keeps(key, x.login)) settle(key, it, { messages: null });
    note(it, key, 'person');
  } else db.prepare(`UPDATE login_conversations SET person_key = NULL, matched = 'nobody' WHERE login = ? AND thread_key = ?`).run(x.login, threadKey(x.name));
  db.prepare('UPDATE conversation_questions SET resolved_at = ?, person_key = ? WHERE id = ?').run(new Date().toISOString(), key ?? null, id);
  // settled: the one it was may move to that login, and the others are free of the question
  if (key) owner.reconcile(key, 'your answer');
  return { ok: true };
}

const unchanged = (k, item) => !!k?.settled && k.last_by === item.by && k.snippet === item.snippet;
const paste = (key) => store.pasteOf(key);
const lastSent = (key) => db.prepare(`SELECT * FROM outreach_events WHERE person_key = ? AND kind = 'sent' ORDER BY coalesce(occurred_at, at) DESC, id DESC LIMIT 1`).get(key);
const recordedByOwner = (key, item) => {
  const s = lastSent(key);
  if (!s) return false;
  // written down already: the same words, or "Mark sent" clicked around the time the list shows
  return sameText(item.snippet, s.text) || (s.source === 'click' && item.at && Math.abs(new Date(item.at) - new Date(s.occurred_at ?? s.at)) < DAY);
};

/** what was saved of a conversation, by the name in the list; `same` when the list still says the same */
export function saved(login, item) {
  const r = db.prepare('SELECT * FROM login_conversations WHERE login = ? AND thread_key = ?').get(login, threadKey(item.name));
  return { row: r ?? null, same: !!r && r.last_by === item.by && (r.snippet != null ? r.snippet === item.snippet : !!item.at && r.last_at?.slice(0, 10) === item.at.slice(0, 10)) };
}
/** their messages the desk knows since our last word */
const sinceUs = (key) => { const l = db.prepare(`SELECT kind FROM outreach_events WHERE person_key = ? AND kind IN ('sent', 'answered', 'replied') ORDER BY id DESC LIMIT 40`).all(key); const n = l.findIndex((e) => e.kind !== 'replied'); return n < 0 ? l.length : n; };
/** One row of the inbox list that says something new, seen by the lookout (src/inbox/lookout.js). The list holds the whole last
 *  message, so it is written down from there and the conversation stays unopened and unread. watched: it changed under our
 *  eyes, so no message in between was missed. Returns { what, reply? } or { open: true } when the list cannot tell all of it. */
export function live(key, item, { watched = false } = {}) {
  const o = row(key);
  if (!o) return { what: 'not on the desk' };
  if (!keeps(key, item.login)) return note(item, key), { what: 'held by another login' };
  if (item.by === 'note') return note(item, key, 'name', true), { what: 'a reaction, not a message' };
  const talking = ['replied', 'meeting', 'client'].includes(o.stage);
  if (item.by === 'me') {
    if (needsOpening(key, item) === 'preview') return { what: settle(key, item) };
    if (/^you (?:sent|shared) /i.test(item.snippet)) return { open: true }; // a file: its name stands only in the conversation
    if (talking && !paste(key)) {
      const r = store.recordAnswer(key, { login: item.login, text: item.snippet, occurred_at: item.at, precision: item.precision });
      return note(item, key, 'name', true), { what: r.already ? 'already recorded' : 'answered by you' };
    }
    return { what: settle(key, item, { messages: [{ by: 'me', text: item.snippet, at: item.at, precision: item.precision }] }) };
  }
  // more unread ones than the desk knows: those before the last are read in the conversation, all together and in their order
  const known_ = sinceUs(key);
  if (item.count != null ? item.count > known_ + 1 : !watched) return { open: true };
  const r = store.recordReply(key, { login: item.login, text: item.snippet, occurred_at: item.at, precision: item.precision, source: 'detected', confidence: 'read in the inbox list' });
  note(item, key, 'name', true);
  return r.ok && !r.already ? { what: 'reply', reply: { key, name: item.name, text: item.snippet } } : { what: 'already recorded' };
}

/** nothing new · settled from the preview · or the conversation must be opened */
export function needsOpening(key, item, { baseline = false } = {}) {
  if (unchanged(known(key, item.login), item) || item.by === 'note') return 'nothing';
  const o = row(key);
  if (baseline && o && o.step === 0 && !paste(key) && (item.by === 'me' || !item.at || Date.now() - new Date(item.at) > 30 * DAY)) return 'preview';
  if (item.by === 'them') return 'open'; // a reply: its whole text belongs on the desk
  const p = paste(key);
  if (p && sameText(item.snippet, p.text)) return 'preview';
  if (recordedByOwner(key, item)) return 'preview';
  return 'open'; // the owner wrote something we know nothing about: did they answer a reply, or write by hand?
}

/** keep what the list shows of one conversation. The preview text only for a person this login holds, or where the owner wants the
 *  whole inbox on the desk (config/accounts.json conversations.wholeInbox) */
export function note(item, key, matched = key ? 'name' : null, settled = false) {
  const login = logins.must(item.login, 'a conversation');
  const now = new Date().toISOString();
  const mine = item.by === 'me' ? 1 : 0;
  const theirs = item.by === 'them' ? 1 : 0;
  const shown = chats.whole(login) || (key && holder(key) === login);
  if (shown) chats.heard(item);
  db.prepare(`INSERT INTO login_conversations (login, thread_key, person_key, name, last_by, last_at, precision, snippet, unread, seen_at, settled, wrote, they_wrote, matched) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(login, thread_key) DO UPDATE SET person_key = coalesce(excluded.person_key, person_key), name = excluded.name, last_by = excluded.last_by, last_at = excluded.last_at, precision = excluded.precision, snippet = excluded.snippet, unread = excluded.unread, seen_at = excluded.seen_at,
      settled = excluded.settled, wrote = max(coalesce(wrote, 0), excluded.wrote), they_wrote = max(coalesce(they_wrote, 0), excluded.they_wrote), matched = CASE WHEN matched = 'person' OR excluded.matched IS NULL THEN matched ELSE excluded.matched END`).run(
    login, threadKey(item.name), key, item.name, item.by, item.at, item.precision, shown ? item.snippet : null, item.unread ? 1 : 0, now, settled ? 1 : 0, mine, theirs, matched);
  if (key) db.prepare(`INSERT INTO person_login (login, person_key, talk_by, talk_at, wrote, they_wrote) VALUES (?,?,?,?,?,?)
    ON CONFLICT(login, person_key) DO UPDATE SET talk_by = excluded.talk_by, talk_at = excluded.talk_at, wrote = max(wrote, excluded.wrote), they_wrote = max(they_wrote, excluded.they_wrote)`).run(login, key, item.by, item.at ?? now, mine, theirs);
  touched.add(key);
}
/** people whose conversations this read touched, for owner.reconcile() at its end */
export const touched = new Set();

/** messages: [{ by, text, at, precision }] oldest first when the conversation was opened, null when it was not.
 *  Returns what was written down, for the log. */
export function settle(key, item, { messages = null, baseline = false } = {}) {
  const o = row(key);
  if (!o) return 'not on the desk';
  const { login } = item;
  if (!keeps(key, login)) return note(item, key), 'held by another login';
  if (unchanged(known(key, login), item)) return 'nothing new';
  // opened and read: the reader checked whose conversation it is
  const done = (what, settled = true) => (note(item, key, messages ? 'person' : 'name', settled), what);
  if (item.by === 'note') return done('a reaction, not a message');
  const p = paste(key);
  const at = item.at ?? new Date().toISOString();

  if (baseline && o.step === 0 && !p && (item.by === 'me' || Date.now() - new Date(at) > 30 * DAY)) {
    if (o.stage === 'to_message') store.alreadyTalking(key, `last message ${at.slice(0, 10)}`);
    return done('already in conversation');
  }
  const sent = lastSent(key);
  const sentAt = sent ? new Date(sent.occurred_at ?? sent.at) : null;
  const sentIndex = messages && sent ? messages.findLastIndex((m) => m.by === 'me' && sameText(String(m.text).slice(0, 60), sent.text)) : -1;
  // everything after the last message we know we sent
  const fresh = messages ? messages.filter((m, i) => (sentIndex >= 0 ? i > sentIndex : !sentAt || !m.at || new Date(m.at) >= new Date(sentAt - DAY))) : [];
  const manual = (m, why) => store.recordSent(key, { login, text: m.text, source: 'manual', confidence: why, occurred_at: m.at ?? at, precision: m.precision ?? item.precision, account_key: o.account_key });

  if (item.by === 'them') {
    // they answered something the owner wrote by hand: that message comes first
    const mine = fresh.find((m) => m.by === 'me');
    if (mine && !p && o.step === 0) manual(mine, 'read in the conversation');
    // only what is new: they may have written more than once since our last words
    const all = fresh.filter((m) => m.by === 'them' && m.text);
    const unread = all.filter((m) => m.precision !== 'time' || !store.hasReply(key, m.at));
    const theirs = (unread.length ? unread : all).map((m) => m.text);
    store.recordReply(key, { login, text: (theirs.length ? theirs.slice(-6).join('\n') : item.snippet) || null, occurred_at: at, precision: item.precision, source: 'detected', confidence: messages ? 'read in the conversation' : 'preview line only' });
    return done('reply');
  }
  // the owner wrote last
  if (p && (sameText(item.snippet, p.text) || messages?.some((m) => m.by === 'me' && sameText(m.text.slice(0, 60), p.text)))) {
    // when it stands in the conversation with its hour, that is when it went out: it may have been sent by hand before this paste
    const own = messages?.findLast((m) => m.by === 'me' && m.precision === 'time' && m.at && sameText(m.text.slice(0, 60), p.text));
    store.recordSent(key, { ...p, login, source: 'detected', occurred_at: own?.at ?? (new Date(at) < new Date(p.at) ? p.at : at), precision: own ? 'time' : item.precision });
    return done('sent');
  }
  if (!messages && recordedByOwner(key, item)) return done('already recorded');
  if (!messages) return done('not settled: the conversation has not been read', false);
  const theirs = fresh.filter((m) => m.by === 'them').map((m) => m.text).filter(Boolean);
  if (theirs.length) {
    const theirLast = fresh.filter((m) => m.by === 'them').at(-1);
    if (p && theirLast.at && new Date(p.at) < new Date(theirLast.at)) store.recordSent(key, { ...p, login, source: 'inferred', confidence: 'they replied after it was pasted', occurred_at: p.at, precision: 'day' });
    // the same reply read once more, perhaps with a file named that was not seen before, is no new one
    const r = store.hasReply(key, theirLast.at) ? { already: true } : store.recordReply(key, { login, text: theirs.slice(-6).join('\n'), occurred_at: theirLast.at ?? at, precision: 'day', source: 'detected', confidence: 'the owner has answered it already' });
    const last = fresh.at(-1);
    const a = last?.by === 'me' ? store.recordAnswer(key, { login, text: last.text, occurred_at: last.at ?? at, precision: last.precision ?? item.precision, file: last.file ?? (/attachment/i.test(item.snippet) ? 'a file' : null) }) : { already: true };
    if (!r.already) return done('reply, already answered by you');
    return done(a.already ? 'nothing new' : 'answered by you');
  }
  const mine = fresh.filter((m) => m.by === 'me').at(-1);
  if (p && mine) { // the pasted text, changed before it was sent
    store.recordSent(key, { ...p, login, text: mine.text, drafted: p.text, edited: true, source: 'detected', occurred_at: mine.at ?? at, precision: mine.precision ?? item.precision });
    return done('sent, changed before sending');
  }
  if (mine && !['replied', 'meeting', 'client'].includes(o.stage)) {
    manual(mine, 'written by hand');
    return done('written by hand');
  }
  return done('nothing to record');
}
