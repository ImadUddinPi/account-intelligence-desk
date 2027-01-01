// The state of each login (tables logins and login_events in control.db), loaded with fresh() so it can change without a
// restart. This file answers which logins may act; src/logins.js knows only the registry file.
import { db } from '../control/queue.js';
import * as logins from '../logins.js';

const now = () => new Date().toISOString();
// the account that is signed in: what the registered one is (account, account_name), and the last one seen
for (const c of ['account_name', 'account_seen', 'account_seen_name', 'account_seen_at']) {
  try {
    db.exec(`ALTER TABLE logins ADD COLUMN ${c} TEXT`);
  } catch {} // already there
}
export const event = (id, kind, state = null, cause = null) => db.prepare('INSERT INTO login_events (login, at, kind, state, cause) VALUES (?,?,?,?,?)').run(id, now(), kind, state, cause);

export const row = (id) => db.prepare('SELECT * FROM logins WHERE id = ?').get(id) ?? null;
export const rows = () => logins.ids().map(row).filter(Boolean);
/** logins that may act on LinkedIn (KTD17: an added login only after its first reads) */
export const cleared = () => db.prepare('SELECT id FROM logins WHERE cleared_at IS NOT NULL').all().map((r) => r.id).filter((id) => logins.ids().includes(id));

/** the login a page or a command acts or looks as: the one chosen, else this process's, else the only one that may act;
 *  null when there are several and nobody said which */
export function acting(chosen = null) {
  const id = chosen || logins.current();
  if (id) return logins.get(id).id;
  const c = cleared();
  return c.length === 1 ? c[0] : null;
}

// ---------------------------------------------------------------- the owner's word: run or paused
/** pause one login: its running work stops at the next safe step and nothing new starts until resume() */
export function pause(id, why = 'paused by you') {
  if (row(id)?.desired === 'paused') return false;
  db.prepare(`UPDATE logins SET desired = 'paused', desired_at = ?, desired_why = ? WHERE id = ?`).run(now(), why, logins.get(id).id);
  event(id, 'paused', null, why);
  return true;
}
export function resume(id) {
  if (row(id)?.desired !== 'paused') return false;
  db.prepare(`UPDATE logins SET desired = 'run', desired_at = ?, desired_why = NULL WHERE id = ?`).run(now(), logins.get(id).id);
  event(id, 'resumed');
  return true;
}
export const pausedLogin = (id) => {
  const r = row(id);
  return r?.desired === 'paused' ? { since: r.desired_at, why: r.desired_why } : null;
};

// ---------------------------------------------------------------- resting because another login was restricted
/** LinkedIn restricted one login: the others rest too (data/logins.json restOthersHours; 0 = they carry on) */
export function restOthers(by, why) {
  const hours = logins.registry().restOthersHours;
  if (!hours) return null;
  const until = new Date(Date.now() + hours * 3600000).toISOString();
  for (const id of logins.ids().filter((x) => x !== by)) {
    if ((row(id)?.rest_until ?? '') >= until) continue;
    db.prepare('UPDATE logins SET rest_until = ?, rest_by = ? WHERE id = ?').run(until, by, id);
    event(id, 'rest', null, `${by}: ${why}`);
  }
  return until;
}
/** the rest in force for a login: { until, by }, or null */
export function resting(id) {
  const r = row(id);
  return r?.rest_until && r.rest_until > now() ? { until: r.rest_until, by: r.rest_by } : null;
}
/** the owner lifts a rest; the login's own cooldown, if it has one, stays */
export function liftRest(id) {
  if (!resting(id)) return false;
  db.prepare('UPDATE logins SET rest_until = NULL, rest_by = NULL WHERE id = ?').run(id);
  event(id, 'rest_lifted');
  return true;
}

/** "Try again" on the card: the person did what was asked. Its own cooldown ends and its worker may start again. */
export async function tryAgain(id) {
  const { clearCooldown } = await import('../pacing.js' + new URL(import.meta.url).search);
  clearCooldown(logins.get(id).id);
  db.prepare(`UPDATE logins SET restarts = '[]' WHERE id = ?`).run(id);
  if (row(id).cause === 'keeps_stopping') set(id, 'stopped');
  lookAgain(id);
  event(id, 'try_again');
}

// ---------------------------------------------------------------- which account an added login is signed in to
/** null when the registered account is the one signed in, else { need: 'look' | 'confirm' | 'wrong', reason }. The first
 *  login is the one in use since before there were several; it is not asked. */
export function accountState(id) {
  if (id === logins.FIRST) return null;
  const r = row(id);
  if (!r?.account_seen_at || r.account_seen_at < (r.worker_started ?? '')) return { need: 'look', reason: 'it looks first which account is signed in' };
  if (!r.account_confirmed_at) return { need: 'confirm', reason: `signed in as ${r.account_seen_name ?? r.account_seen}: confirm that this is the right account` };
  if (r.account_seen !== r.account) return { need: 'wrong', reason: `signed in as ${r.account_seen_name ?? r.account_seen}, but registered as ${r.account_name ?? r.account}` };
  return null;
}
/** its worker read the signed-in account's own profile address */
export function sawAccount(id, key, name = null) {
  db.prepare('UPDATE logins SET account_seen = ?, account_seen_name = ?, account_seen_at = ? WHERE id = ?').run(key, name, now(), id);
  if (row(id).account !== key) event(id, 'account_seen', null, key);
}
/** its browser came back, or somebody signed in again: look once more before anything else */
export const lookAgain = (id) => id !== logins.FIRST && db.prepare('UPDATE logins SET account_seen_at = NULL WHERE id = ?').run(id).changes > 0;
/** the holder's or owner's word: the account signed in now is this login's */
export function confirmAccount(id) {
  const r = row(id);
  if (!r?.account_seen) return false;
  db.prepare('UPDATE logins SET account = account_seen, account_name = account_seen_name, account_confirmed_at = ? WHERE id = ?').run(now(), id);
  event(id, 'account_confirmed', null, r.account_seen);
  return true;
}
/** what the first run has read so far, for the card */
export function firstRun(id, progress) {
  const v = JSON.stringify(progress);
  if (row(id).first_run !== v) db.prepare('UPDATE logins SET first_run = ? WHERE id = ?').run(v, id);
}
export function clearLogin(id, how) {
  db.prepare('UPDATE logins SET cleared_at = ?, cleared_how = ? WHERE id = ? AND cleared_at IS NULL').run(now(), how, id);
  event(id, 'cleared', null, how);
}

// ---------------------------------------------------------------- what each login is doing (written by its worker)
// The states a card can show. Paused is the owner's word and shows over any of them; "no signal" is worked out from the
// heartbeat, never stored.
export const NO_SIGNAL_AFTER = 2 * 60000;
export const STATES = {
  no_browser: { label: 'No browser', who: 'Add one in data/logins.json' },
  stopped: { label: 'Stopped', who: 'The system process starts it' },
  starting: { label: 'Starting', who: null },
  waiting_for_person: { label: 'Waiting for a person', who: 'you' },
  browser_closed: { label: 'Browser closed', who: 'It opens again by itself' },
  offline: { label: 'Offline', who: 'Carries on when the internet is back' },
  cooling: { label: 'Cooling down', who: 'Carries on by itself' },
  first_run: { label: 'First run', who: 'It reads before it does anything else' },
  ready: { label: 'Ready', who: null },
};
/** the causes a worker gives, in plain words: what is wrong, and what the person has to do */
export const CAUSES = {
  allow: ['the browser asks whether it may be connected', 'click Allow in the browser'],
  debugging_off: ['the browser does not accept connections', 'open edge://inspect/#remote-debugging in it (chrome://inspect/#remote-debugging in Chrome) and switch it on'],
  opened_by_hand: ['its browser was opened by hand, without the connection', 'close that window; the system opens it again the right way'],
  signed_out: ['LinkedIn is signed out', 'the holder signs in, then click Try again'],
  security_check: ['LinkedIn asks for a security check', 'the holder answers it in the browser, then click Try again'],
  account: ['it looks which account is signed in', null],
  wrong_account: ['another LinkedIn account is signed in', 'sign in to the account this login was registered with, then click Try again'],
  confirm_account: ['the signed-in account has to be confirmed', 'check the name on this card and confirm it'],
  keeps_stopping: ['its worker stopped three times in half an hour', 'look at data/control.log, then click Try again'],
  restricted: ['LinkedIn restricted this account', null],
  limit: ['LinkedIn showed a limit page', null],
  rest: ['resting because another login was restricted', null],
  switched_off: ['switched off in data/logins.json (enabled)', null],
};

/** the state the worker sees now; written, with an event, only when it changed */
export function set(id, state, cause = null) {
  const r = row(id);
  if (!r || (r.state === state && (r.cause ?? null) === cause)) return false;
  db.prepare('UPDATE logins SET state = ?, cause = ?, state_since = ? WHERE id = ?').run(state, cause, now(), id);
  event(id, 'state', state, cause);
  return true;
}
export const beat = (id) => db.prepare('UPDATE logins SET heartbeat = ? WHERE id = ?').run(now(), id);
export function workerUp(id, pid, started) {
  db.prepare('UPDATE logins SET worker_pid = ?, worker_started = ?, heartbeat = ? WHERE id = ?').run(pid, started, now(), id);
  event(id, 'worker_started');
  set(id, 'starting');
}
/** what a card, the command line and the problems list show for one login */
export function view(id) {
  const r = row(id);
  const l = logins.get(id);
  if (!r) return null;
  const silent = !!l.browser && l.enabled && !['no_browser', 'stopped'].includes(r.state) && (!r.heartbeat || Date.now() - new Date(r.heartbeat) > NO_SIGNAL_AFTER);
  const s = STATES[r.state] ?? { label: r.state ?? 'Unknown', who: null };
  const c = CAUSES[r.cause] ?? (r.cause ? [r.cause, null] : null);
  const rest = resting(id);
  return {
    id, label: l.label, browser: !!l.browser, state: r.state, state_label: s.label, cause: r.cause, cause_text: c?.[0] ?? null, do: c?.[1] ?? (r.state === 'waiting_for_person' ? null : s.who), since: r.state_since,
    paused: pausedLogin(id), silent: silent ? { since: r.heartbeat, last: s.label } : null,
    headline: r.desired === 'paused' ? 'Paused' : silent ? 'No signal' : s.label,
    rest: rest ? { ...rest, by_label: logins.labelOf(rest.by) } : null, cleared: r.cleared_at ? { at: r.cleared_at, how: r.cleared_how } : null, account: r.account, account_confirmed_at: r.account_confirmed_at,
    first_run: JSON.parse(r.first_run ?? 'null'), account_name: r.account_name, account_seen: r.account_seen, account_seen_name: r.account_seen_name,
  };
}
export const history = (id, n = 20) => db.prepare('SELECT at, kind, state, cause FROM login_events WHERE login = ? ORDER BY id DESC LIMIT ?').all(id, n);
