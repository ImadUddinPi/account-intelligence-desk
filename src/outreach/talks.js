// What the LinkedIn conversation list means for the desk (docs/design/outreach-desk.md). src/tasks/read-conversations.js
// reads the page; this module decides, for each conversation, whether a message went out, a reply came in or the owner
// wrote by hand, and records it through the desk store. No browser here.
//   matcher()        name in the list -> the one connection it can be, or the owner is asked
//   needsOpening()   the preview line cannot settle it: the conversation has to be read
//   settle()         write down what happened
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import * as logins from '../logins.js';

const store = await import(pathToFileURL(path.join(root, 'src', 'outreach', 'store.js')).href + `?t=${codeStamp()}`);
const { db } = await import(pathToFileURL(path.join(root, 'src', 'people-store.js')).href + `?t=${codeStamp()}`);
const DAY = 86400000;
const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const row = (key) => db.prepare('SELECT * FROM outreach WHERE person_key = ?').get(key);
const known = (key) => db.prepare('SELECT * FROM conversations WHERE person_key = ?').get(key);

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

/** who can this name be? { key } the one desk contact · { ask: [keys] } several connections share it · null not ours */
export function matcher() {
  const by = new Map();
  const put = (name, key) => {
    if (!key) return;
    for (const n of forms(name)) {
      if (!by.has(n)) by.set(n, new Set());
      by.get(n).add(key);
    }
  };
  for (const r of db.prepare('SELECT slug, name FROM my_connections').all()) put(r.name, r.slug);
  const desk = new Set(db.prepare('SELECT person_key FROM outreach').all().map((r) => r.person_key));
  for (const r of db.prepare('SELECT o.person_key, p.name FROM outreach o JOIN people p USING (person_key)').all()) put(r.name, r.person_key);
  return (name) => {
    const all = [...new Set(forms(name).flatMap((n) => [...(by.get(n) ?? [])]))];
    if (!all.some((k) => desk.has(k))) return null;
    return all.length === 1 ? { key: all[0] } : { ask: all };
  };
}

/** the owner decides who it was; asked once per message */
export function ask(item, keys) {
  if (db.prepare('SELECT 1 FROM conversation_questions WHERE name = ? AND snippet = ?').get(item.name, item.snippet)) return false;
  db.prepare('INSERT INTO conversation_questions (name, candidates, snippet, last_at, last_by, asked_at, login) VALUES (?,?,?,?,?,?,?)').run(item.name, JSON.stringify(keys), item.snippet, item.at, item.by, new Date().toISOString(), logins.must(item.login, 'a conversation'));
  return true;
}
/** the owner's answer: this person (key), or none of them (no key) */
export function answer(id, key) {
  const x = db.prepare('SELECT * FROM conversation_questions WHERE id = ? AND resolved_at IS NULL').get(id);
  if (!x) return { ok: false, error: 'already answered' };
  if (key && !JSON.parse(x.candidates).includes(key)) return { ok: false, error: 'not one of the people asked about' };
  if (key) {
    const it = { name: x.name, snippet: x.snippet, at: x.last_at, by: x.last_by, precision: 'day' };
    settle(key, it, { messages: null });
  }
  db.prepare('UPDATE conversation_questions SET resolved_at = ?, person_key = ? WHERE id = ?').run(new Date().toISOString(), key ?? null, id);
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

/** nothing new · settled from the preview · or the conversation must be opened */
export function needsOpening(key, item, { baseline = false } = {}) {
  if (unchanged(known(key), item) || item.by === 'note') return 'nothing';
  const o = row(key);
  if (baseline && o && o.step === 0 && !paste(key) && (item.by === 'me' || !item.at || Date.now() - new Date(item.at) > 30 * DAY)) return 'preview';
  if (item.by === 'them') return 'open'; // a reply: its whole text belongs on the desk
  const p = paste(key);
  if (p && sameText(item.snippet, p.text)) return 'preview';
  if (recordedByOwner(key, item)) return 'preview';
  return 'open'; // the owner wrote something we know nothing about: did they answer a reply, or write by hand?
}

function remember(key, item, settled) {
  db.prepare(`INSERT INTO conversations (person_key, name, last_by, last_at, precision, snippet, unread, seen_at, settled) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(person_key) DO UPDATE SET name = excluded.name, last_by = excluded.last_by, last_at = excluded.last_at, precision = excluded.precision, snippet = excluded.snippet, unread = excluded.unread, seen_at = excluded.seen_at, settled = excluded.settled`).run(
    key, item.name, item.by, item.at, item.precision, item.snippet, item.unread ? 1 : 0, new Date().toISOString(), settled ? 1 : 0);
}

/** messages: [{ by, text, at, precision }] oldest first when the conversation was opened, null when it was not.
 *  Returns what was written down, for the log. */
export function settle(key, item, { messages = null, baseline = false } = {}) {
  const o = row(key);
  if (!o) return 'not on the desk';
  if (unchanged(known(key), item)) return 'nothing new';
  const done = (what, settled = true) => (remember(key, item, settled), what);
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
  const manual = (m, why) => store.recordSent(key, { text: m.text, source: 'manual', confidence: why, occurred_at: m.at ?? at, precision: m.precision ?? item.precision, account_key: o.account_key });

  if (item.by === 'them') {
    // they answered something the owner wrote by hand: that message comes first
    const mine = fresh.find((m) => m.by === 'me');
    if (mine && !p && o.step === 0) manual(mine, 'read in the conversation');
    const theirs = fresh.filter((m) => m.by === 'them').map((m) => m.text).filter(Boolean);
    store.recordReply(key, { text: (theirs.length ? theirs.slice(-6).join('\n') : item.snippet) || null, occurred_at: at, precision: item.precision, source: 'detected', confidence: messages ? 'read in the conversation' : 'preview line only' });
    return done('reply');
  }
  // the owner wrote last
  if (p && (sameText(item.snippet, p.text) || messages?.some((m) => m.by === 'me' && sameText(m.text.slice(0, 60), p.text)))) {
    store.recordSent(key, { ...p, source: 'detected', occurred_at: new Date(at) < new Date(p.at) ? p.at : at, precision: item.precision });
    return done('sent');
  }
  if (!messages && recordedByOwner(key, item)) return done('already recorded');
  if (!messages) return done('not settled: the conversation has not been read', false);
  const theirs = fresh.filter((m) => m.by === 'them').map((m) => m.text).filter(Boolean);
  if (theirs.length) {
    if (p) store.recordSent(key, { ...p, source: 'inferred', confidence: 'they replied after it was pasted', occurred_at: p.at, precision: 'day' });
    const r = store.recordReply(key, { text: theirs.slice(-6).join('\n'), occurred_at: fresh.filter((m) => m.by === 'them').at(-1).at ?? at, precision: 'day', source: 'detected', confidence: 'the owner has answered it already' });
    if (!r.already) return done('reply, already answered by you');
    return done('nothing new');
  }
  const mine = fresh.filter((m) => m.by === 'me').at(-1);
  if (p && mine) { // the pasted text, changed before it was sent
    store.recordSent(key, { ...p, text: mine.text, drafted: p.text, edited: true, source: 'detected', occurred_at: mine.at ?? at, precision: mine.precision ?? item.precision });
    return done('sent, changed before sending');
  }
  if (mine && !['replied', 'meeting', 'client'].includes(o.stage)) {
    manual(mine, 'written by hand');
    return done('written by hand');
  }
  return done('nothing to record');
}
