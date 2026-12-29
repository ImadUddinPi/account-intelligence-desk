// Sends the one message the owner pressed Send for on Today, Chats or a deal page, and writes it down. Queued by
// src/outreach/paste.js for the login that holds the person; nothing else queues it, no schedule and no batch.
// It works in the system's own tab, so nothing opens in front of the owner. How it is sent, and what stops it: src/outreach/send.js.
// args: { key, text, url, member, name, pass?, answer?, file?, seen?, draft, asked_at }, or with { chat, thread } a chat outside
// the campaign (src/inbox/chats.js): it is kept with that chat and counts as no step.
// How it ended is kept under send:<person> for the page (paste.js wait), also when this process ends half way.
import path from 'node:path';
import { root } from '../settings.js';
import { fresh } from '../net-browse.js';

const OUTBOX = path.join(root, 'data', 'outbox') + path.sep; // the only folder a file is taken from
const TOO_OLD_MINUTES = 15; // whoever pressed Send expects it now, not an hour later

export default async function run({ page, log, args }) {
  const { key, chat = null, thread = null, text, url, member, name, pass = null, answer = false, file = null, seen = null, draft = {}, asked_at, __login: login, __work: work } = args;
  const [store, cs, pace, Q, { send, plain }, chats] = await Promise.all([fresh('outreach/store.js'), fresh('company-store.js'), fresh('pacing.js'), fresh('control/queue.js'), fresh('outreach/send.js'), fresh('inbox/chats.js')]);
  const keep = (r) => Q.kvSet(`send:${key}`, { work, at: new Date().toISOString(), ...r });
  const end = (r) => { keep(r); return { summary: `${{ sent: 'sent', already: 'it had gone out already', unclear: 'pressed, but not seen in the conversation' }[r.state] ?? 'not sent'}${r.attached ? ', file attached' : ''}${r.why ? `: ${r.why}` : ''}`, ...r }; };
  const no = (why) => (log(`not sent: ${why}`), end({ state: 'not_sent', why }));
  if (asked_at && Date.now() - new Date(asked_at) > TOO_OLD_MINUTES * 60000) return no(`it had to wait longer than ${TOO_OLD_MINUTES} minutes, so press Send again`);
  if (file && !path.resolve(file).startsWith(OUTBOX)) return no('the file is not one of ours');
  // it may have waited behind other work: is it still allowed?
  const c = chat ? await chats.target(chat) : null;
  const g = chat ? { hold: c ? c.hold : { text: 'this chat is not known any more' } } : await store.gateFor(key, login, pass, { answer });
  if (g.hold ?? g.confirm) return no(`on hold: ${(g.hold ?? g.confirm).text}`);

  cs.countView(1, login);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  const blocked = await pace.blockedPage(page);
  if (blocked) return pace.startCooldown(blocked, login), no(blocked);

  const person = chat ? c.key : key;
  const known = [...(person ? store.theirWords(person) : []), ...chats.theirWords(chat ?? chats.idFor(key))].map(plain);
  const r = await send(page, {
    text, name, member, thread, file, seen, log,
    knows: (t) => known.some((k) => k.includes(plain(t))),
    stopped: () => { const w = Q.get(work); return !!w?.cancel || w?.state === 'cancelled'; },
    pressing: () => keep({ state: 'pressing' }),
  });
  if (r.heard && person) store.withParagraphs(person, r.heard);
  delete r.heard;
  const what = { ...draft, text, login, file: r.attached ? path.basename(file) : null };
  if (chat) {
    if (r.state === 'sent' && person) store.recordAnswer(person, { login, text, occurred_at: new Date().toISOString(), source: 'desk' });
    if (r.state === 'sent') chats.sent(chat, text);
    if (r.state === 'unclear' || r.theirs) await chats.read(chat); // what stands there is read, for the page
    return end(r);
  }
  if (r.state === 'sent' || r.state === 'already') {
    const at = new Date().toISOString();
    // an old text pressed again may stand there from an earlier step: it is on the desk already, and no new step went out
    if (!(r.state === 'already' && store.saidBefore(key, text))) {
      const talking = ['replied', 'meeting', 'client'].includes(g.row?.stage); // in a running talk it is an answer, no step of the campaign
      const s = talking ? null : store.recordSent(key, { ...what, source: 'desk', occurred_at: at }, g.row);
      if (!s?.ok || s.already) store.recordAnswer(key, { login, text, occurred_at: at, file: what.file, message_id: draft.message_id, source: 'desk' });
    }
  }
  if (r.state === 'sent') chats.sent(chats.idFor(key), text);
  if (r.attached && r.state !== 'not_sent') (await fresh('campaigns/own.js')).went(store.companyFor(key)); // a file of the owner's own goes along by itself only once
  if (r.state === 'unclear') store.recordPaste(key, { ...what, pasted: true }); // the next read of the conversations settles it
  if (r.state === 'unclear' || r.theirs) Q.enqueue({ login, kind: 'network', task: 'src/tasks/read-conversations.js', args: { mode: 'read' }, priority: Q.PRIORITY.button, source: 'button', dedupe: 'conversations' });
  return end(r);
}
