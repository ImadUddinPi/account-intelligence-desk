// Sends the one message the owner pressed Send for on Today or a deal page, and writes it down. Queued by
// src/outreach/paste.js for the login that holds the person; nothing else queues it, no schedule and no batch.
// It works in the system's own tab, so nothing opens in front of the owner. How it is sent, and what stops it: src/outreach/send.js.
// args: { key, text, url, member, name, pass?, answer?, file?, seen?, draft, asked_at }
// How it ended is kept under send:<person> for the page (paste.js wait), also when this process ends half way.
import path from 'node:path';
import { root } from '../settings.js';
import { fresh } from '../net-browse.js';

const OUTBOX = path.join(root, 'data', 'outbox') + path.sep; // the only folder a file is taken from
const TOO_OLD_MINUTES = 60;

export default async function run({ page, log, args }) {
  const { key, text, url, member, name, pass = null, answer = false, file = null, seen = null, draft = {}, asked_at, __login: login, __work: work } = args;
  const [store, cs, pace, Q, { send, plain }] = await Promise.all([fresh('outreach/store.js'), fresh('company-store.js'), fresh('pacing.js'), fresh('control/queue.js'), fresh('outreach/send.js')]);
  const keep = (r) => Q.kvSet(`send:${key}`, { work, at: new Date().toISOString(), ...r });
  const end = (r) => { keep(r); return { summary: `${{ sent: 'sent', already: 'it had gone out already', unclear: 'pressed, but not seen in the conversation' }[r.state] ?? 'not sent'}${r.attached ? ', file attached' : ''}${r.why ? `: ${r.why}` : ''}`, ...r }; };
  const no = (why) => (log(`not sent: ${why}`), end({ state: 'not_sent', why }));
  if (asked_at && Date.now() - new Date(asked_at) > TOO_OLD_MINUTES * 60000) return no('it waited for more than an hour, so press Send again');
  if (file && !path.resolve(file).startsWith(OUTBOX)) return no('the file is not one of ours');
  // it may have waited behind other work: is it still allowed?
  const g = await store.gateFor(key, login, pass, { answer });
  if (g.hold ?? g.confirm) return no(`on hold: ${(g.hold ?? g.confirm).text}`);

  cs.countView(1, login);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  const blocked = await pace.blockedPage(page);
  if (blocked) return pace.startCooldown(blocked, login), no(blocked);

  const known = store.theirWords(key).map(plain);
  const r = await send(page, {
    text, name, member, file, seen, log,
    knows: (t) => known.some((k) => k.includes(plain(t))),
    stopped: () => !!Q.get(work)?.cancel,
    pressing: () => keep({ state: 'pressing' }),
  });
  const what = { ...draft, text, login, file: r.attached ? path.basename(file) : null };
  if (r.state === 'sent' || r.state === 'already') {
    const at = new Date().toISOString();
    const s = store.recordSent(key, { ...what, source: 'desk', occurred_at: at }, g.row);
    if (!s.ok || s.already) store.recordAnswer(key, { login, text, occurred_at: at, file: what.file }); // the step was written down before: the words are not
  }
  if (r.state === 'unclear') store.recordPaste(key, { ...what, pasted: true }); // the next read of the conversations settles it
  if (r.state === 'unclear' || r.theirs) Q.enqueue({ login, kind: 'network', task: 'src/tasks/read-conversations.js', args: { mode: 'read' }, priority: Q.PRIORITY.button, source: 'button', dedupe: 'conversations' });
  return end(r);
}
