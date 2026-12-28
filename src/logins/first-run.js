// An added login proves which account it is, reads before it acts, and is then let loose. Called by its worker
// (src/logins/worker.js) on every pass; the first login never comes here.
//   account(ctx)   is the account that is signed in the one registered? Asked after every start and every reconnect of its
//                  browser. true = yes. Until then src/control/policy.js refuses all its other work.
//   step(ctx)      while it is not cleared: the three first reads, one after the other, tried again when they stop short
//   clear(id)      its reads are done, or the owner starts it with what was read: everybody they touched is reconciled first
// The progress is kept in logins.first_run (JSON), for the card.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import * as logins from '../logins.js';
import * as Q from '../control/queue.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const MIN = 60000;
const RETRY_MINUTES = 60; // a first read that stopped short is tried again after this, while the others go on

/** queue one piece of first-run work, unless it is there already */
function put(login, dedupe, task, args) {
  if (Q.db.prepare(`SELECT 1 FROM work WHERE login = ? AND dedupe = ? AND state IN ('queued', 'running')`).get(login, dedupe)) return;
  Q.enqueue({ login, kind: 'network', task, args: { ...args, __first: true }, priority: Q.PRIORITY.network, source: 'first-run', dedupe });
}
const lastOf = (login, dedupe) => Q.db.prepare('SELECT * FROM work WHERE login = ? AND dedupe = ? ORDER BY id DESC LIMIT 1').get(login, dedupe) ?? null;
const since = (t) => (t ? Date.now() - new Date(t).getTime() : Infinity);

export async function account({ login, state, notify = () => {} }) {
  const a = state.accountState(login);
  if (!a) return true;
  if (a.need === 'look') {
    state.set(login, 'first_run', 'account');
    const w = lastOf(login, 'account');
    // when a look ended without an answer (a slow page), the next one waits a little
    if (!w || w.state === 'done' ? since(w?.finished_at) > MIN : since(w.finished_at) > 10 * MIN) put(login, 'account', 'src/tasks/own-profile-audit.js', { account: true, __account: true });
    return false;
  }
  if (state.set(login, 'waiting_for_person', a.need === 'confirm' ? 'confirm_account' : 'wrong_account')) notify(`${logins.labelOf(login)}: ${a.reason}. Look at its card on the Operations page.`, true);
  return false;
}

/** the three first reads: { id, label, complete, rows, of, at, note } */
export async function progress(login) {
  const { db } = await fresh('people-store.js');
  const inv = db.prepare(`SELECT * FROM inventory_reads WHERE login = ? AND mode = 'full' ORDER BY complete DESC, rows DESC, id DESC LIMIT 1`).get(login);
  const con = db.prepare(`SELECT * FROM conversation_reads WHERE login = ? AND mode = 'read' ORDER BY complete DESC, rows DESC, id DESC LIMIT 1`).get(login);
  const sent = Q.ofLogin(login).get('sentRead');
  return [
    { id: 'connections', label: 'connections', complete: !!inv?.complete, rows: inv?.rows ?? 0, of: inv?.page_total ?? null, at: inv?.finished_at ?? null, note: inv?.stopped ?? null },
    { id: 'sent', label: 'sent invitations', complete: !!sent?.complete, rows: sent?.rows ?? 0, of: null, at: sent?.at ?? null, note: sent?.stopped ?? null },
    { id: 'conversations', label: 'conversations', complete: !!con?.complete, rows: con?.rows ?? 0, of: null, at: con?.finished_at ?? null, note: con?.stopped ?? null },
  ];
}
const READ = {
  connections: ['src/tasks/network-inventory.js', { mode: 'full' }],
  sent: ['src/tasks/invite-tracker.js', {}],
  conversations: ['src/tasks/read-conversations.js', { mode: 'read' }],
};

export async function step(ctx) {
  const { login, state } = ctx;
  if (!(await account(ctx))) return;
  state.set(login, 'first_run');
  const reads = await progress(login);
  const open = Q.queued(login).concat(Q.running(login) ?? []).find((w) => w.source === 'first-run');
  state.firstRun(login, { reads, now: open ? open.dedupe.replace('first:', '') : null });
  if (open) return;
  if (reads.every((r) => r.complete)) return void (await clear(login, 'its three first reads are complete', ctx));
  for (const r of reads.filter((x) => !x.complete)) {
    const w = lastOf(login, `first:${r.id}`);
    if (w && since(w.finished_at) < RETRY_MINUTES * MIN) continue;
    return put(login, `first:${r.id}`, ...READ[r.id]);
  }
}

/** let it act from now on. how: why; partial: the owner started it before every read was complete */
export async function clear(login, how, { notify = () => {} } = {}) {
  const [state, { db, owner }] = await Promise.all([fresh('logins/state.js'), fresh('people-store.js')]);
  if (login === logins.FIRST || state.row(login)?.cleared_at) return { ok: true, already: true };
  const a = state.accountState(login);
  if (a) return { ok: false, error: a.reason };
  const reads = await progress(login);
  const short = reads.filter((r) => !r.complete);
  // who is on several logins is known before this one may write to anybody
  for (const { person_key } of db.prepare('SELECT person_key FROM person_login WHERE login = ?').all(login)) owner.reconcile(person_key, `${login} first run`);
  state.firstRun(login, { reads, now: null, how });
  state.clearLogin(login, short.length ? `${how}; not read to the end: ${short.map((r) => `${r.label} (${r.rows}${r.of ? ` of ${r.of}` : ''})`).join(', ')}` : how);
  notify(`${logins.labelOf(login)} may start: ${how}.`, true, 'A login starts');
  return { ok: true };
}
