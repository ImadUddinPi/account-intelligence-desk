// "Send", "Open in LinkedIn" and "Open chat", as work for the login that holds the person: the only way any page reaches a chat.
//   ask({ key, text?, login?, pass?, answer?, file?, send?, seen?, ...draft })   may it, and can that login's browser do it now? then it is queued
//     answer: the text answers their reply. file: the company whose spreadsheet goes along; it must be this person's company
//     send: it is sent (src/tasks/send-chat.js), only ever because the owner pressed Send for this one message. seen: their
//     newest message, when the page has shown it to the owner after a first try
//     chat: a chat of the Chats page instead of a person on the desk (src/inbox/chats.js): somebody outside the campaign, written to by hand
//   wait(id)                                       how it ended, for as long as a page waits
//   stop(id)                                       the owner changed their mind; works until LinkedIn's Send is pressed
// With a text the whole touch gate is asked (store.gateFor); without one the chat is only opened, so only the lock between
// the logins is asked: reading an answer needs no permission to write. The broker opens the tab, src/tasks/fill-chat.js
// pastes into that tab and writes it down. Without `send` nothing goes out.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import * as logins from '../logins.js';
import * as Q from '../control/queue.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const WAIT_SECONDS = 40;
const WAIT_WITH_FILE = 95; // LinkedIn has to take the file before the text goes in
const WAIT_TO_SEND = 25; // the page asks again until it has ended
const DRAFT = ['step', 'template', 'variant', 'message_id', 'fp', 'reason', 'opens_with', 'claims', 'drafted', 'edited', 'signal_type', 'signal_ref', 'account_key', 'tier', 'role'];

/** can this login's browser take a paste now? null, or why not in plain words */
export async function cannot(login) {
  const [state, policy] = await Promise.all([fresh('logins/state.js'), fresh('control/policy.js')]);
  const v = state.view(login);
  const who = logins.ids().length > 1 ? `${v?.label ?? login}: ` : '';
  if (!v?.browser) return `${who}no browser is set up here for this login`;
  if (v.paused) return `${who}paused`;
  if (['waiting_for_person', 'browser_closed', 'offline', 'starting'].includes(v.state)) return `${who}${v.cause_text ?? v.state_label.toLowerCase()}${v.do ? ` (${v.do})` : ''}`;
  const c = await policy.can('adhoc', { __login: login, ignoreQuiet: true });
  if (!c.ok) return `${who}${c.reason}`;
  const st = await fetch(`http://127.0.0.1:${logins.get(login).ports.api}/status`, { signal: AbortSignal.timeout(2500) }).then((r) => r.json()).catch(() => null);
  return st?.connected ? null : `${who}its browser is not connected`;
}

/** a message in a chat outside the campaign: no step is counted, only the lock between logins and "do not contact" are asked */
async function inChat({ chat, text, send, seen }) {
  const c = await (await fresh('inbox/chats.js')).target(chat);
  if (!c) return { queued: false, reason: 'no such chat' };
  if (!send || !text?.trim()) return { queued: false, reason: 'the message is empty' };
  if (c.hold) return { queued: false, held: true, hold: c.hold, reason: `on hold: ${c.hold.text}` };
  if (!c.url) return { queued: false, reason: 'the address of this chat is not known yet: press "Read it on LinkedIn" first' };
  const no = await cannot(c.login);
  if (no) return { queued: false, reason: no };
  const now = [...Q.queued(c.login), Q.running(c.login)].find((w) => w?.dedupe === `send:${chat}`);
  if (now) return now.args.text === text ? { queued: true, id: now.id, login: c.login, label: logins.labelOf(c.login), file: null } : { queued: false, reason: 'the message before this one is still on its way' };
  const r = Q.enqueue({ login: c.login, kind: 'adhoc', task: 'src/tasks/send-chat.js', args: { ignoreQuiet: true, chat, key: chat, text, url: c.url, member: c.member, thread: c.thread, name: c.name, seen, asked_at: new Date().toISOString() }, priority: Q.PRIORITY.button, source: 'send', dedupe: `send:${chat}` });
  Q.wake(c.login);
  return { queued: true, id: r.id, login: c.login, label: logins.labelOf(c.login), file: null };
}

export async function ask({ key, chat = null, text = null, login = null, pass = null, answer = false, file = null, send = false, seen = null, ...rest }) {
  if (chat) return inChat({ chat: String(chat), text, send, seen });
  const [ps, state, store, { lock }] = await Promise.all([fresh('people-store.js'), fresh('logins/state.js'), fresh('outreach/store.js'), fresh('outreach/gate.js')]);
  const p = ps.db.prepare('SELECT * FROM people WHERE person_key = ?').get(key);
  const url = p && (ps.messageUrl(p) ?? p.profile_url);
  if (!url || !/^https:\/\/www\.linkedin\.com\//.test(url)) return { queued: false, reason: 'no LinkedIn address is known for this person' };
  if (send && !text?.trim()) return { queued: false, reason: 'the message is empty' };
  if (send && !p.member_id) return { queued: false, reason: 'the address of their chat is not known yet: use Open in LinkedIn' };
  const as = login ?? ps.owner.ownerOf(key)?.login ?? state.acting();
  if (!as) return { queued: false, reason: 'choose a login first' };
  if (text) {
    const g = await store.gateFor(key, as, pass, { answer: !!answer });
    if (g.hold) return { queued: false, held: true, hold: g.hold, reason: `on hold: ${g.hold.text}` };
    if (g.confirm) return { queued: false, confirm: g.confirm };
  } else {
    const l = lock(ps.owner.locker()(key, as));
    if (l) return { queued: false, held: true, hold: l, reason: l.text };
  }
  const no = await cannot(as);
  if (no) return { queued: false, reason: no };
  let along = null;
  if (text && file) {
    if (store.companyFor(key) !== file) return { queued: false, reason: 'that list was made for another company' };
    along = (await fresh('campaigns/sample.js')).outbox(file);
    if (!along) return { queued: false, reason: 'there is no list for their company yet' };
  }
  // somebody nobody holds yet: opening a chat to write is a claim like any other
  const c = ps.owner.ownerOf(key) ? { ok: true } : ps.owner.claim(key, as, 'plan');
  if (!c.ok) return { queued: false, held: true, hold: { code: c.code, text: c.text }, reason: c.text };
  const now = text && [...Q.queued(as), Q.running(as)].find((w) => w?.dedupe === `send:${key}`);
  if (now && !send) return { queued: false, reason: 'it is being sent right now' };
  if (send) {
    if (now) return now.args.text === text ? { queued: true, id: now.id, login: as, label: logins.labelOf(as), file: along?.name ?? null } : { queued: false, reason: 'the message before this one is still on its way' };
  }
  // a newer text replaces one that still waits
  for (const w of Q.queued(as)) if (w.dedupe === `paste:${key}`) Q.cancel(w.id, 'asked again');
  const draft = Object.fromEntries(DRAFT.filter((k) => rest[k] !== undefined).map((k) => [k, rest[k]]));
  if (send) {
    const r = Q.enqueue({ login: as, kind: 'adhoc', task: 'src/tasks/send-chat.js', args: { ignoreQuiet: true, key, text, url, member: p.member_id, name: p.name, pass, answer: !!answer, file: along?.path ?? null, seen, draft, asked_at: new Date().toISOString() }, priority: Q.PRIORITY.button, source: 'send', dedupe: `send:${key}` });
    Q.wake(as);
    return { queued: true, id: r.id, login: as, label: logins.labelOf(as), file: along?.name ?? null };
  }
  const r = Q.enqueue({ login: as, kind: 'adhoc', task: 'src/tasks/fill-chat.js', args: { __open: url, ignoreQuiet: true, key, text, pass, answer: !!answer, file: along?.path ?? null, draft, asked_at: new Date().toISOString() }, priority: Q.PRIORITY.button, source: 'paste', dedupe: `paste:${key}` });
  // the page copies the text the moment it has this answer: the new tab takes the keyboard away a little later
  setTimeout(() => Q.wake(as), 500);
  return { queued: true, id: r.id, login: as, label: logins.labelOf(as), file: along?.name ?? null };
}

/** how a sending ended: { state, why, theirs, attached } as send.js says it. A job that broke off after the press is unclear */
function ending(w) {
  const r = Q.kvGet(`send:${w.args.key}`);
  if (r?.work === w.id) return r.state === 'pressing' ? { state: 'unclear', why: 'the job broke off right after Send was pressed' } : r;
  return { state: 'not_sent', why: w.state === 'cancelled' ? 'stopped by you' : w.error ?? 'no answer' };
}
export function stop(id) {
  const w = Q.get(id);
  if (w?.source !== 'send') return { ok: false };
  const ok = Q.cancel(id);
  if (ok) Q.db.prepare('UPDATE work SET cancel = ? WHERE id = ?').run('stopped by you', id); // also when it is being started this very moment: the job looks here before it presses
  return { ok };
}

export async function wait(id, seconds = null) {
  for (let i = 0; ; i++) {
    const w = Q.get(id);
    if (w?.source === 'send') {
      if (['done', 'failed', 'cancelled'].includes(w.state)) return ending(w);
      if (i >= (seconds ?? WAIT_TO_SEND) * 2) return { waiting: true, running: w.state === 'running', reason: w.waiting };
      await sleep(500);
      continue;
    }
    if (!w || w.source !== 'paste') return { pasted: false, reason: 'no such paste' };
    if (['done', 'failed', 'cancelled'].includes(w.state)) return { pasted: /^pasted/.test(w.summary ?? ''), attached: /, file attached$/.test(w.summary ?? ''), no_file: w.summary?.match(/, file not attached: (.*)$/)?.[1] ?? null, opened: /^(pasted|chat opened|chat box not empty)/.test(w.summary ?? ''), reason: w.error ?? w.summary };
    if (i >= (seconds ?? (JSON.stringify(w.args ?? '').includes('outbox') ? WAIT_WITH_FILE : WAIT_SECONDS)) * 2) return { pasted: false, waiting: true, reason: w.state === 'running' ? 'the chat is still opening' : `it waits behind the work that runs now${w.waiting ? ` (${w.waiting})` : ''} and is pasted when that reaches a safe step` };
    await sleep(500);
  }
}
