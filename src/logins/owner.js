// Who may contact a person: one login at most (table person_owner in people.db). This file is the only writer after the
// migration, every change is written to owner_events, and every overlap between logins to overlap_flags.
//   claim(key, login, via)     a login wants to invite or write to a person: { ok } or { ok: false, code, holder, text }
//   reconcile(key, by)         after a read that touched the person: does what the logins' LinkedIn shows move them?
//   release / handOver         let a person go, or give them to a login (the owner's word)
//   assignCompany              which login works a company: it reads the People tab and invites there
//   lease                      shared reading: one login at a time takes a company page or a search
// Links between a login and a person, strongest first: a conversation, an invitation that is out, a connection, a planned
// invitation. Only a conversation moves somebody who is held; two logins in conversation make them contested, and then
// nobody writes until the owner chooses. An invitation that is being sent right now ('sending') is never touched.
import { open, tx } from '../db.js';
import * as logins from '../logins.js';

const db = open('people.db');
const now = () => new Date().toISOString();
const DAY = 86400000;
const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const marks = (list) => list.map(() => '?').join(',');
const label = (id) => logins.labelOf(id);

/** a person can have two records (an old and a new profile address); the member id says they are one */
export function sameAs(key) {
  const m = db.prepare('SELECT member_id FROM people WHERE person_key = ?').get(key)?.member_id;
  return m ? [...new Set([key, ...db.prepare('SELECT person_key FROM people WHERE member_id = ?').all(m).map((r) => r.person_key)])] : [key];
}
/** the owner row of a person, under whichever record it is; null = nobody holds them */
export const ownerOf = (key) => {
  const keys = sameAs(key);
  return db.prepare(`SELECT * FROM person_owner WHERE person_key IN (${marks(keys)}) ORDER BY person_key = ? DESC, since LIMIT 1`).get(...keys, key) ?? null;
};

// ---------------------------------------------------------------- what each login's LinkedIn shows
/** login -> { talk, wrote, they_wrote, byName, out, connected, planned } with dates, for everything that links it to the person */
export function links(key) {
  const keys = sameAs(key);
  const out = new Map();
  const of = (l) => out.get(l) ?? out.set(l, {}).get(l);
  for (const r of db.prepare(`SELECT * FROM person_login WHERE person_key IN (${marks(keys)})`).all(...keys)) {
    const x = of(r.login);
    if (r.talk_at) Object.assign(x, { talk: [x.talk, r.talk_at].filter(Boolean).sort().at(-1), wrote: x.wrote || !!r.wrote, they_wrote: x.they_wrote || !!r.they_wrote, last_by: r.talk_by });
    if (r.connected || r.degree === '1st') x.connected ??= r.connected_on ?? r.seen_at ?? '';
    // still on that login's Sent page at its last look
    if (r.last_on_sent && r.last_on_sent >= new Date(new Date(db.prepare('SELECT max(last_on_sent) t FROM person_login WHERE login = ?').get(r.login).t) - 3600000).toISOString()) x.out ??= r.invited_at ?? r.last_on_sent;
  }
  const p = db.prepare('SELECT name, member_id FROM people WHERE person_key = ?').get(key);
  for (const r of db.prepare(`SELECT login, connected_on, first_seen FROM login_connections WHERE slug IN (${marks(keys)}) OR (member_id IS NOT NULL AND member_id = ?)`).all(...keys, p?.member_id ?? null)) of(r.login).connected ??= r.connected_on ?? r.first_seen ?? '';
  // a conversation nobody could be matched to yet, under this person's name
  const names = [...new Set([norm(p?.name), norm(String(p?.name ?? '').replace(/\([^)]*\)/g, ' ').split(/[,|]/)[0])])].filter((n) => n.includes(' ') && n !== 'linkedin member');
  if (names.length) for (const r of db.prepare(`SELECT login, last_at, seen_at, last_by, wrote, they_wrote FROM login_conversations WHERE person_key IS NULL AND matched IS NULL AND thread_key IN (${marks(names)})`).all(...names))
    if (!of(r.login).talk) Object.assign(of(r.login), { talk: r.last_at ?? r.seen_at, wrote: !!r.wrote, they_wrote: !!r.they_wrote, last_by: r.last_by, byName: true });
  for (const r of db.prepare(`SELECT login, state, done_at, sending_at, requested_at FROM connect_queue WHERE person_key IN (${marks(keys)})`).all(...keys)) {
    if (!r.login) continue;
    if (['sent', 'pending', 'sending'].includes(r.state)) of(r.login).out ??= r.done_at ?? r.sending_at ?? r.requested_at;
    if (['accepted', 'connected'].includes(r.state)) of(r.login).connected ??= r.done_at ?? '';
    if (r.state === 'queued') of(r.login).planned = r.requested_at;
  }
  return out;
}
const strength = (x) => (x.talk ? 1 : x.out ? 2 : x.connected != null ? 3 : x.planned ? 4 : 9);
/** a name in a login's list that fits several people and is not settled yet: each of them is held for every other login */
export function openQuestion(key, login) {
  const keys = sameAs(key);
  return db.prepare('SELECT login, name, candidates FROM conversation_questions WHERE resolved_at IS NULL AND login IS NOT ?').all(login).find((q) => JSON.parse(q.candidates).some((c) => keys.includes(c))) ?? null;
}

// ---------------------------------------------------------------- the lock, as the desk and the pages ask it
const WHY = { conversation: 'in conversation', invitation: 'invited them', connection: 'connected', connected: 'connected', accepted: 'they accepted its invitation', unconfirmed: 'invited them', desk: 'on its message desk', plan: 'planned to invite them', owner: 'you gave them to it', 'closed invitation': 'invited them before', 'failed invitation': 'tried to invite them' };
export const whyHeld = (own) => WHY[own?.via] ?? own?.via ?? 'holds them';
/** (key, login) -> the facts src/outreach/gate.js lock() decides by. What it needs is read once, so it can be asked for
 *  every person on a page; make a new one for every page. */
export function locker() {
  const held = new Map(db.prepare('SELECT * FROM person_owner').all().map((r) => [r.person_key, r]));
  const twins = new Map(); // people with two records
  for (const r of db.prepare('SELECT member_id, group_concat(person_key, char(10)) ks FROM people WHERE member_id IS NOT NULL GROUP BY 1 HAVING count(*) > 1').all()) for (const k of r.ks.split('\n')) twins.set(k, r.ks.split('\n'));
  const asked = db.prepare('SELECT login, name, candidates FROM conversation_questions WHERE resolved_at IS NULL').all().map((q) => ({ ...q, keys: JSON.parse(q.candidates) }));
  const talks = db.prepare('SELECT login, talk_by, they_wrote FROM person_login WHERE person_key = ? AND talk_at IS NOT NULL ORDER BY login');
  return (key, as) => {
    const keys = twins.get(key) ?? [key];
    const own = held.get(key) ?? keys.map((k) => held.get(k)).find(Boolean) ?? null;
    const t = own?.state === 'contested' ? keys.flatMap((k) => talks.all(k)) : [];
    const q = asked.find((x) => x.login !== as && keys.some((k) => x.keys.includes(k)));
    return {
      as, holder: own ? { login: own.login, label: label(own.login), since: own.since, why: whyHeld(own) } : null,
      contested: own?.state === 'contested' ? [...new Set([own.login, ...t.map((x) => x.login)])].map(label).join(' and ') : null,
      mayAnswer: t.some((x) => x.login === as && x.they_wrote && x.talk_by === 'them'),
      question: q ? { login: q.login, label: label(q.login), name: q.name } : null,
    };
  };
}
/** the other logins linked to a person: connected, invited or in a conversation */
export const linkedLogins = (key, but) => [...links(key)].filter(([id, x]) => id !== but && logins.ids().includes(id) && strength(x) < 4).map(([id]) => id);

/** the person is no longer (only) `from`'s to write to: a message put in its chat box is taken off the desk's list, a paste
 *  that still waits is cancelled, and the desk says that a draft may be left in that chat (kind 'draft_left'). */
function dropPaste(key, to, why) {
  const keys = sameAs(key);
  try {
    for (const p of db.prepare(`SELECT person_key, login FROM outreach_channel WHERE person_key IN (${marks(keys)}) AND channel = 'linkedin' AND pasted_at IS NOT NULL AND login IS NOT ?`).all(...keys, to)) {
      db.prepare(`UPDATE outreach_channel SET state = 'due', pasted_at = NULL, draft_ref = NULL, login = NULL WHERE person_key = ? AND channel = 'linkedin'`).run(p.person_key);
      db.prepare(`INSERT INTO outreach_events (person_key, at, kind, channel, text, source, login) VALUES (?, ?, 'draft_left', 'linkedin', ?, 'system', ?)`).run(p.person_key, now(), why, p.login);
    }
  } catch { /* the desk has not been opened yet */ }
  try {
    open('control.db').prepare(`UPDATE work SET state = 'cancelled', finished_at = ?, error = ? WHERE state = 'queued' AND dedupe IN (${marks(keys)}) AND login IS NOT ?`).run(now(), why, ...keys.map((k) => `paste:${k}`), to);
  } catch { /* no queue yet */ }
}

// ---------------------------------------------------------------- the working login of a company (accounts.login)
const adb = () => open('accounts.db');
export const workingLogin = (company) => (company ? adb().prepare('SELECT login FROM accounts WHERE company_key = ?').get(company)?.login ?? null : null);
const companyOf = (key) => db.prepare('SELECT company_key FROM connect_queue WHERE person_key = ? AND company_key IS NOT NULL').get(key)?.company_key
  ?? db.prepare('SELECT company_key FROM people_links WHERE person_key = ? AND company_key IS NOT NULL ORDER BY seen_at DESC LIMIT 1').get(key)?.company_key ?? null;

/** the strongest link among the logins: { login } · { contested: [logins] } · null when there is no link */
function strongest(l, company) {
  const all = [...l].filter(([, x]) => strength(x) < 9).sort((a, b) => strength(a[1]) - strength(b[1]));
  if (!all.length) return null;
  const s = strength(all[0][1]);
  const top = all.filter(([, x]) => strength(x) === s);
  if (top.length === 1) return { login: top[0][0] };
  if (s === 1) return { contested: top.map(([id]) => id).sort() };
  if (s === 3) {
    const w = workingLogin(company);
    if (top.some(([id]) => id === w)) return { login: w };
  }
  const when = (x) => String((s === 2 ? x.out : s === 3 ? x.connected : x.planned) || '9');
  return { login: top.sort((a, b) => when(a[1]).localeCompare(when(b[1])) || a[0].localeCompare(b[0]))[0][0] };
}

// ---------------------------------------------------------------- writing it down
const event = (key, from, to, via, by, evidence = null) => db.prepare('INSERT INTO owner_events (at, person_key, from_login, to_login, via, by, evidence) VALUES (?,?,?,?,?,?,?)').run(now(), key, from, to, via, by, evidence ? JSON.stringify(evidence) : null);
const plain = (l) => Object.fromEntries([...l]);
/** what a flag rests on, so the same thing found again does not reopen a flag that was settled */
const signature = (l, ids) => ids.map((id) => { const x = l.get(id) ?? {}; return `${id}:${x.talk ? 't' : ''}${x.out ? 'i' : ''}${x.connected != null ? 'c' : ''}`; }).join(' ');

/** one row per kind, person and set of logins. A settled flag opens again only when the logins' links have changed since. */
export function flag(kind, key, ids, l = links(key)) {
  const who = [...new Set(ids)].sort().join(',');
  const sig = signature(l, who.split(','));
  const evidence = JSON.stringify({ sig, links: plain(l) });
  const old = db.prepare('SELECT * FROM overlap_flags WHERE kind = ? AND subject = ? AND logins = ?').get(kind, key, who);
  if (!old) return db.prepare('INSERT INTO overlap_flags (kind, subject, logins, evidence, opened_at, seen_at) VALUES (?,?,?,?,?,?)').run(kind, key, who, evidence, now(), now()), true;
  if (old.closed_at && JSON.parse(old.evidence ?? '{}').sig !== sig) return db.prepare('UPDATE overlap_flags SET evidence = ?, opened_at = ?, seen_at = ?, closed_at = NULL, closed_by = NULL, closed_how = NULL, notified_at = NULL WHERE id = ?').run(evidence, now(), now(), old.id), true;
  db.prepare('UPDATE overlap_flags SET seen_at = ?, evidence = CASE WHEN closed_at IS NULL THEN ? ELSE evidence END WHERE id = ?').run(now(), evidence, old.id);
  return false;
}
try {
  db.exec('ALTER TABLE overlap_flags ADD COLUMN notified_at TEXT'); // when the owner was told
} catch {} // already there
/** person_key -> their open flags: [{ id, kind, logins }] */
export function flagsFor(keys = null) {
  const out = new Map();
  for (const f of db.prepare('SELECT id, kind, subject, logins FROM overlap_flags WHERE closed_at IS NULL').all()) {
    if (keys && !keys.includes(f.subject)) continue;
    out.set(f.subject, [...(out.get(f.subject) ?? []), { id: f.id, kind: f.kind, logins: f.logins.split(',') }]);
  }
  return out;
}
/** connected to, invited by or talking with more than one login: worth the owner's eye even when nothing is blocked */
function overlaps(key, l) {
  const having = (f) => [...l].filter(([, x]) => f(x)).map(([id]) => id);
  for (const [kind, f] of [['connected_several', (x) => x.connected != null], ['invited_several', (x) => x.out], ['talk_several', (x) => x.talk]]) if (having(f).length > 1) flag(kind, key, having(f), l);
  for (const [id, x] of l) if (x.byName) flag('name_match', key, [id], l);
}

const put = (key, login, via, state = 'held') => db.prepare(`INSERT INTO person_owner (person_key, login, since, via, state) VALUES (?,?,?,?,?)
  ON CONFLICT(person_key) DO UPDATE SET login = excluded.login, since = excluded.since, via = excluded.via, state = excluded.state`).run(key, login, now(), via, state);
/** the invitation another login had only planned goes with the person */
const dropPlanned = (key, keep = null) => db.prepare(`DELETE FROM connect_queue WHERE person_key IN (${marks(sameAs(key))}) AND state = 'queued' AND login IS NOT ?`).run(...sameAs(key), keep).changes;
const sending = (key) => !!db.prepare(`SELECT 1 FROM connect_queue WHERE person_key IN (${marks(sameAs(key))}) AND state = 'sending'`).get(...sameAs(key));
/** a conversation matched by name alone is written down as theirs, so the next look finds it at once */
function keepNameMatches(key, l) {
  const name = norm(db.prepare('SELECT name FROM people WHERE person_key = ?').get(key)?.name);
  for (const [id, x] of l) {
    if (!x.byName) continue;
    db.prepare(`UPDATE login_conversations SET person_key = ?, matched = 'name' WHERE login = ? AND person_key IS NULL AND matched IS NULL AND (thread_key = ? OR ? LIKE thread_key || ' %')`).run(key, id, name, name);
    db.prepare(`INSERT INTO person_login (login, person_key, talk_by, talk_at, wrote, they_wrote) VALUES (?,?,?,?,?,?) ON CONFLICT(login, person_key) DO UPDATE SET talk_by = excluded.talk_by, talk_at = excluded.talk_at, wrote = max(wrote, excluded.wrote), they_wrote = max(they_wrote, excluded.they_wrote)`)
      .run(id, key, x.last_by ?? null, x.talk, x.wrote ? 1 : 0, x.they_wrote ? 1 : 0);
  }
}

const refuse = (code, text, holder = null) => ({ ok: false, code, holder, text });
/** everything in here happens in one transaction; when the database is not free in time the answer is no */
const guarded = (f) => {
  try {
    return tx(db, f);
  } catch (e) {
    if (/busy|locked/i.test(e.message)) return refuse('busy', 'the database was busy, try again');
    throw e;
  }
};
const suppressed = (key) => {
  try {
    if (db.prepare(`SELECT 1 FROM outreach_suppress WHERE person_key IN (${marks(sameAs(key))})`).get(...sameAs(key))) return true;
    const name = norm(db.prepare('SELECT name FROM people WHERE person_key = ?').get(key)?.name);
    return !!name && db.prepare('SELECT company_key FROM people_links WHERE person_key = ?').all(key).some((r) => db.prepare('SELECT 1 FROM outreach_suppress WHERE name_company = ?').get(`${name}|${r.company_key}`));
  } catch {
    return false; // the desk has not been opened yet
  }
};

/** may this login invite or write to this person? Whoever has no holder gets one here, by the strongest link. */
export function claim(key, login, via = 'plan') {
  logins.must(login, 'a claim');
  return guarded(() => {
    if (suppressed(key)) return refuse('do_not_contact', 'asked not to be contacted');
    const own = ownerOf(key);
    if (own?.state === 'contested') return refuse('contested', 'two logins are in conversation with them: choose one under Overlaps', own.login);
    if (own?.login === login) return { ok: true, holder: login, already: true };
    if (own) {
      if (own.person_key !== key) flag('two_records', key, [own.login, login]);
      return refuse('other_login', `${label(own.login)} holds this person since ${String(own.since ?? '').slice(0, 10) || 'the start'}`, own.login);
    }
    const q = openQuestion(key, login);
    if (q) return refuse('question', `${label(q.login)} has a conversation with "${q.name}", which may be this person: answer "Who was this?" first`, q.login);
    const l = links(key);
    const best = strongest(l, companyOf(key));
    overlaps(key, l);
    keepNameMatches(key, l);
    if (best?.contested) {
      put(key, best.contested[0], 'conversation', 'contested');
      event(key, null, best.contested[0], 'contested', 'system', plain(l));
      return refuse('contested', 'two logins are in conversation with them: choose one under Overlaps', best.contested[0]);
    }
    const to = best?.login ?? login;
    put(key, to, to === login ? via : { 1: 'conversation', 2: 'invitation', 3: 'connection', 4: 'plan' }[strength(l.get(to))]);
    event(key, null, to, to === login ? via : 'strongest link', 'system', plain(l));
    if (to === login) return { ok: true, holder: login };
    flag('linked_elsewhere', key, [to, login], l);
    return refuse('other_login', `${label(to)} is already linked to this person${l.get(to).talk ? ' (a conversation)' : l.get(to).out ? ' (an invitation)' : ' (a connection)'}`, to);
  });
}

/** after a read: move or contest the person when the logins' conversations say so; returns what changed, or null */
export function reconcile(key, by = 'read') {
  return guarded(() => {
    if (sending(key)) return null; // settled first (src/tasks/invite-tracker.js)
    const l = links(key);
    if (!l.size) return null;
    overlaps(key, l);
    const own = ownerOf(key);
    const talking = [...l].filter(([, x]) => x.talk).map(([id]) => id).sort();
    if (!own) {
      // a mere connection waits until somebody wants to write; an invitation or a conversation makes a holder at once
      const best = strongest(new Map([...l].filter(([, x]) => x.talk || x.out)), companyOf(key));
      if (!best || !db.prepare('SELECT 1 FROM people WHERE person_key = ?').get(key)) return null;
      const to = best.login ?? best.contested[0];
      keepNameMatches(key, l);
      put(key, to, talking.length ? 'conversation' : 'invitation', best.contested ? 'contested' : 'held');
      event(key, null, to, best.contested ? 'contested' : talking.length ? 'conversation' : 'invitation', by, plain(l));
      dropPlanned(key, best.contested ? null : to);
      return { to, contested: !!best.contested };
    }
    if (own.state === 'contested') return null; // the owner's choice
    // the owner settled it before: only a message newer than that opens it again
    const settled = db.prepare(`SELECT max(at) t FROM owner_events WHERE person_key IN (${marks(sameAs(key))}) AND by = 'owner'`).get(...sameAs(key)).t ?? '';
    const others = talking.filter((id) => id !== own.login && String(l.get(id).talk) > settled);
    if (!others.length) return null;
    keepNameMatches(key, l);
    if (talking.includes(own.login) || others.length > 1) {
      db.prepare(`UPDATE person_owner SET state = 'contested' WHERE person_key = ?`).run(own.person_key);
      event(own.person_key, own.login, null, 'contested', by, plain(l));
      dropPaste(key, null, `${[...new Set([own.login, ...others])].map(label).join(' and ')} are both in conversation with them`);
      flag('talk_several', key, [...new Set([own.login, ...others])], l);
      dropPlanned(key);
      return { contested: true, login: own.login };
    }
    put(own.person_key, others[0], 'conversation');
    dropPaste(key, others[0], `${label(others[0])} is in conversation with them and holds them now`);
    event(own.person_key, own.login, others[0], 'conversation', by, plain(l));
    flag('linked_elsewhere', key, [own.login, others[0]], l);
    dropPlanned(key, others[0]);
    return { from: own.login, to: others[0] };
  });
}

// ---------------------------------------------------------------- the list of overlaps, and the owner's choices
const KIND = {
  connected_several: (who) => `connected to ${who}`, invited_several: (who) => `invited by ${who}`, talk_several: (who) => `in conversation with ${who}`,
  name_match: (who) => `${who} has a conversation matched by name only`, two_records: () => 'two records with one LinkedIn id', linked_elsewhere: (who) => `linked to more than one of ${who}`,
};
/** a flag in words, with the names of the logins: for the list and for a person's row on any page */
export const flagText = (f) => (KIND[f.kind] ?? ((who) => `${f.kind}: ${who}`))(f.logins.map(label).join(' and '));

/** open flags, one entry per person, whoever two logins talk to first: what overlaps, the evidence per login, who holds them */
export function overlapList() {
  const by = new Map();
  for (const f of db.prepare('SELECT * FROM overlap_flags WHERE closed_at IS NULL ORDER BY opened_at').all()) by.set(f.subject, [...(by.get(f.subject) ?? []), { ...f, logins: f.logins.split(',') }]);
  return [...by].map(([key, flags]) => {
    const p = db.prepare('SELECT name, headline FROM people WHERE person_key = ?').get(key);
    const own = ownerOf(key);
    const byName = new Set(db.prepare(`SELECT login FROM login_conversations WHERE matched = 'name' AND person_key IN (${marks(sameAs(key))})`).all(...sameAs(key)).map((r) => r.login));
    const seen = [...links(key)].map(([id, x]) => ({
      login: id, label: label(id), by_name: !!x.byName || byName.has(id),
      has: [x.talk && { what: x.they_wrote && x.wrote ? 'a conversation' : x.they_wrote ? 'they wrote to it' : 'it wrote to them', at: x.talk }, x.out && { what: 'an invitation is out', at: x.out }, x.connected != null && { what: 'connected', at: x.connected || null }, x.planned && { what: 'an invitation is planned', at: x.planned }].filter(Boolean),
    })).sort((a, b) => a.login.localeCompare(b.login));
    return { key, name: p?.name ?? key, headline: p?.headline ?? '', company: companyOf(key), contested: own?.state === 'contested', holder: own ? { login: own.login, label: label(own.login), since: own.since, why: whyHeld(own) } : null,
      flags: flags.map((f) => ({ id: f.id, kind: f.kind, text: flagText(f), at: f.opened_at })), links: seen };
  }).sort((a, b) => b.contested - a.contested || String(a.flags[0].at).localeCompare(String(b.flags[0].at)));
}
/** an open flag is settled; it opens again only when the logins' links to the person have changed since */
function closeFlags(key, by, how) {
  const l = links(key);
  const keys = sameAs(key);
  for (const f of db.prepare(`SELECT id, logins FROM overlap_flags WHERE closed_at IS NULL AND subject IN (${marks(keys)})`).all(...keys))
    db.prepare('UPDATE overlap_flags SET closed_at = ?, closed_by = ?, closed_how = ?, evidence = ? WHERE id = ?').run(now(), by, how, JSON.stringify({ sig: signature(l, f.logins.split(',')), links: plain(l) }), f.id);
}
/** the conversation in this login's list belongs to somebody else of the same name. Remembered: the name is not matched to
 *  them again for that login (src/outreach/talks.js), and whoever was held only because of it is let go. */
function notTheSame(key, login, by) {
  const keys = sameAs(key);
  const names = [norm(db.prepare('SELECT name FROM people WHERE person_key = ?').get(key)?.name)];
  names.push(...db.prepare(`SELECT thread_key FROM login_conversations WHERE login = ? AND person_key IN (${marks(keys)})`).all(login, ...keys).map((r) => r.thread_key));
  const n = db.prepare(`UPDATE login_conversations SET person_key = NULL, matched = 'nobody' WHERE login = ? AND coalesce(matched, '') <> 'person' AND (person_key IN (${marks(keys)}) OR (person_key IS NULL AND thread_key IN (${marks(names)})))`).run(login, ...keys, ...names).changes;
  if (!n) return refuse('not_by_name', `${label(login)} has no conversation with them that was matched by name`);
  db.prepare(`UPDATE person_login SET talk_by = NULL, talk_at = NULL, wrote = 0, they_wrote = 0 WHERE login = ? AND person_key IN (${marks(keys)})`).run(login, ...keys);
  const own = ownerOf(key);
  let to = own?.login ?? null;
  if (own && (own.state === 'contested' || (own.login === login && own.via === 'conversation'))) {
    const best = strongest(links(key), companyOf(key));
    if (best?.login) put(own.person_key, best.login, { 1: 'conversation', 2: 'invitation', 3: 'connection', 4: 'plan' }[strength(links(key).get(best.login))]);
    else if (!best) db.prepare('DELETE FROM person_owner WHERE person_key = ?').run(own.person_key);
    to = best?.contested ? own.login : best?.login ?? null;
  }
  event(own?.person_key ?? key, login, to, NOT_SAME, by, plain(links(key)));
  if (to !== own?.login) dropPaste(key, to, 'the conversation was with somebody else of the same name');
  return { ok: true, to };
}
const NOT_SAME = 'not the same person';
/** the people whose name this login's conversations were found not to be with */
export const notSame = (login) => new Set(db.prepare('SELECT person_key FROM owner_events WHERE via = ? AND from_login = ?').all(NOT_SAME, login).map((r) => r.person_key));
/** the owner settles an overlap: give (to a login: keep or hand over) · release · different (login: whose conversation is
 *  with somebody else). Closes the person's open flags, with who and when. */
export function settle(key, action, login = null, by = 'owner') {
  if (['give', 'different'].includes(action)) logins.get(login);
  const r = { give: () => handOver(key, login, by), release: () => release(key, by), different: () => guarded(() => notTheSame(key, login, by)) }[action]?.();
  if (!r) return { ok: false, error: 'unknown choice' };
  if (!r.ok) return { ...r, error: r.text };
  guarded(() => closeFlags(key, by, action === 'give' ? `${r.from === login ? 'kept with' : 'given to'} ${login}` : action === 'release' ? 'released' : `${login}: ${NOT_SAME}`));
  return r;
}
/** people two logins are in conversation with, whom the owner has not been told about yet; told once per opening of the flag */
export function untold() {
  const rows = db.prepare(`SELECT f.id, f.subject, f.logins FROM overlap_flags f WHERE f.kind = 'talk_several' AND f.closed_at IS NULL AND f.notified_at IS NULL`).all().filter((f) => ownerOf(f.subject)?.state === 'contested');
  for (const f of rows) db.prepare('UPDATE overlap_flags SET notified_at = ? WHERE id = ?').run(now(), f.id);
  return rows.map((f) => ({ key: f.subject, company: companyOf(f.subject), labels: f.logins.split(',').map(label) }));
}
export const openOverlaps = () => db.prepare('SELECT count(DISTINCT subject) n FROM overlap_flags WHERE closed_at IS NULL').get().n;

export const heldByOthers = (login) => db.prepare(`SELECT person_key FROM person_owner WHERE login <> ? OR state = 'contested'`).all(login).map((r) => r.person_key);
export const workedByOthers = (login) => adb().prepare('SELECT company_key FROM accounts WHERE login IS NOT NULL AND login <> ?').all(login).map((r) => r.company_key);

/** let a person go: any login may claim them again. Never while their invitation is being sent. */
export function release(key, by = 'owner', why = 'released') {
  return guarded(() => {
    const own = ownerOf(key);
    if (!own) return { ok: true, already: true };
    if (sending(key)) return refuse('sending', 'their invitation is being sent right now: try again in a few minutes');
    dropPlanned(key);
    db.prepare('DELETE FROM person_owner WHERE person_key = ?').run(own.person_key);
    event(own.person_key, own.login, null, why, by, plain(links(key)));
    dropPaste(key, null, 'nobody holds them any more');
    return { ok: true, from: own.login };
  });
}
/** the owner's word: this login holds them from now on (also "keep with", when it already does) */
export function handOver(key, to, by = 'owner') {
  logins.get(to);
  return guarded(() => {
    if (sending(key)) return refuse('sending', 'their invitation is being sent right now: try again in a few minutes');
    const own = ownerOf(key);
    const l = links(key);
    put(own?.person_key ?? key, to, own?.login === to ? own.via : 'owner');
    event(own?.person_key ?? key, own?.login ?? null, to, own?.login === to ? 'kept' : 'handed over', by, plain(l));
    dropPlanned(key, to);
    dropPaste(key, to, `${label(to)} holds them now`);
    return { ok: true, from: own?.login ?? null, to };
  });
}

/** nightly: people nobody has a reason to hold any more (data/logins.json releaseUnsentDays, releaseClosedDays; 0 = never) */
export function releaseDue() {
  const { releaseUnsentDays: unsent, releaseClosedDays: closed } = logins.registry();
  const before = (d) => new Date(Date.now() - d * DAY).toISOString();
  const desk = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'outreach'`).get() ? `AND NOT EXISTS (SELECT 1 FROM outreach d WHERE d.person_key = o.person_key AND d.stage <> 'closed')` : '';
  const free = (x) => !x.talk && x.connected == null && !x.out;
  let n = 0;
  for (const o of db.prepare(`SELECT o.person_key, o.login, o.since, o.via, q.state, q.requested_at, q.done_at, q.closed_at FROM person_owner o LEFT JOIN connect_queue q ON q.person_key = o.person_key AND q.login = o.login WHERE o.state = 'held' ${desk}`).all()) {
    const x = links(o.person_key).get(o.login) ?? {};
    if (!free({ ...x, planned: null })) continue;
    const why = o.state === 'queued' ? unsent && o.requested_at < before(unsent) && `not sent within ${unsent} days`
      : ['closed', 'left_sent'].includes(o.state) || o.via === 'failed invitation' ? closed && (o.closed_at ?? o.done_at ?? o.since ?? '9') < before(closed) && `no answer, ${closed} days ago`
      : !o.state ? ['plan', 'owner'].includes(o.via) && unsent && o.since < before(o.via === 'plan' ? 0 : unsent) && 'the plan was cancelled'
      : o.state === 'failed' && unsent && 'the invitation failed';
    if (why && release(o.person_key, 'nightly', why).ok) n++;
  }
  return n;
}

// ---------------------------------------------------------------- which login works a company, and shared reading
/** the login that works this company; one without gets one now: a login already connected or talking there, else the one
 *  with the most weekly invitation room, a tie at random. by: who asked. */
export function assignCompany(company, able, room, by = 'plan') {
  const have = workingLogin(company);
  if (have || !able.length) return have;
  const known = able.length > 1 ? db.prepare(`SELECT l.login, count(*) n FROM person_login l JOIN people_links k USING (person_key) WHERE k.company_key = ? AND (l.connected = 1 OR l.talk_at IS NOT NULL) GROUP BY 1 ORDER BY n DESC`).all(company).filter((r) => able.includes(r.login)) : [];
  let to = known[0]?.login;
  let arm = to ? `known there: ${to}` : null;
  if (!to) {
    const most = Math.max(...able.map((id) => room(id)));
    const tied = able.filter((id) => room(id) === most);
    to = tied[Math.floor(Math.random() * tied.length)];
    arm = tied.length > 1 ? `drawn from ${tied.join(' ')}: ${to}` : `most room: ${to}`;
  }
  const a = adb();
  const t = now();
  a.prepare('INSERT INTO accounts (company_key, tier_since) VALUES (?, ?) ON CONFLICT(company_key) DO NOTHING').run(company, t);
  if (a.prepare('UPDATE accounts SET login = ?, login_since = ?, login_by = ? WHERE company_key = ? AND login IS NULL').run(to, t, by, company).changes && logins.ids().length > 1)
    a.prepare('INSERT INTO allocator_log (at, company_key, tier, reason, arm, login) VALUES (?,?,?,?,?,?)').run(t, company, 'assign', 'working login', arm, to);
  return workingLogin(company);
}
/** the owner gives a company to another login: the old one's planned invitations there are dropped and those people let go */
export function handCompany(company, to, by = 'owner') {
  logins.get(to);
  const from = workingLogin(company);
  if (from === to) return { ok: true, already: true };
  const a = adb();
  const t = now();
  a.prepare('INSERT INTO accounts (company_key, tier_since) VALUES (?, ?) ON CONFLICT(company_key) DO NOTHING').run(company, t);
  a.prepare('UPDATE accounts SET login = ?, login_since = ?, login_by = ? WHERE company_key = ?').run(to, t, by, company);
  a.prepare('INSERT INTO account_events (company_key, at, kind, detail) VALUES (?,?,?,?)').run(company, t, 'login', `${from ?? 'none'} → ${to} (${by})`);
  let dropped = 0;
  for (const r of db.prepare(`SELECT person_key FROM connect_queue WHERE company_key = ? AND state = 'queued' AND login IS NOT ?`).all(company, to)) if (release(r.person_key, by, `company handed to ${to}`).ok) dropped++;
  return { ok: true, from, to, dropped };
}

/** take an item for this login for a while; false when another login has it */
export function lease(item, login = logins.must(), minutes = 30) {
  return tx(db, () => {
    const r = db.prepare('SELECT login, until FROM read_leases WHERE item = ?').get(item);
    if (r && r.login !== login && r.until > now()) return false;
    db.prepare('INSERT INTO read_leases (item, login, until) VALUES (?,?,?) ON CONFLICT(item) DO UPDATE SET login = excluded.login, until = excluded.until').run(item, login, new Date(Date.now() + minutes * 60000).toISOString());
    return true;
  });
}
