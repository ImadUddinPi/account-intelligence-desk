// "Do this now", Hold and Resume, as a client of the control plane (docs/design/control-plane.md).
//   node scripts/now.js run <task-file> [jsonArgs] [--hold]   queue it at the top (priority 10); the running work
//                                                             stops at its next safe step and resumes afterwards
//   node scripts/now.js hold      everything stops at its next safe step and stays stopped (Do now still runs)
//   node scripts/now.js resume    lift the hold
//   node scripts/now.js status    hold, running item, queue
//   node scripts/now.js retry --login L2     its holder signed in or answered LinkedIn's check: end its cooldown and try again
//   node scripts/now.js lift --login L2      end a rest it was given because another login was restricted
// With --login L2, hold and resume pause and resume that login alone (others carry on), and run and status are for it.
// The conductor (scripts/conductor.js) starts the item; this script only waits and streams its log to
// data/now.log. Jobs get ignoreQuiet: true unless the args say otherwise.
import path from 'node:path';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root } from '../src/settings.js';
import * as logins from '../src/logins.js';
import * as state from '../src/logins/state.js';

const Q = await import(pathToFileURL(path.join(root, 'src', 'control', 'queue.js')).href);
const pauseFile = path.join(root, 'data', 'pause.json');
const out = (s) => {
  console.log(s);
  appendFileSync(path.join(root, 'data', 'now.log'), `${new Date().toLocaleString('sv-SE')} ${s}\n`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (login, u) => fetch(`http://127.0.0.1:${logins.get(login).ports.api}${u}`).then((r) => r.json()).catch(() => null);
const readPause = () => (existsSync(pauseFile) ? JSON.parse(readFileSync(pauseFile, 'utf8')) : null);

/** login: only that one; without it every login, as the file data/pause.json */
export function hold(login = null, why = undefined) {
  if (login) return state.pause(login, why);
  const prev = readPause();
  // keep what was paused before, so Resume can put it back
  writeFileSync(pauseFile, JSON.stringify({ kinds: ['all'], since: new Date().toISOString(), reason: 'hold', before: prev?.reason === 'hold' ? prev.before ?? null : prev }, null, 2));
}
export function resume(login = null) {
  if (login) {
    state.resume(login);
    return readPause();
  }
  const p = readPause();
  if (p?.reason === 'hold' && p.before) writeFileSync(pauseFile, JSON.stringify(p.before, null, 2));
  else if (existsSync(pauseFile)) rmSync(pauseFile);
  return readPause();
}

export function runNow(file, args = {}, { keepHold = false, login = null } = {}) {
  const who = state.acting(login);
  if (!who) throw new Error('several logins: say which one');
  const kind = Q.kindOf(file);
  const r = Q.enqueue({ kind, task: file, args: { ignoreQuiet: true, ...args }, priority: Q.PRIORITY.now, source: 'now', login: who });
  if (keepHold) hold(logins.ids().length > 1 ? who : null, 'held while a task you asked for runs');
  Q.wake(who);
  return { ...r, kind, login: who };
}

const argv = process.argv.slice(2);
const keepHold = argv.includes('--hold');
const direct = import.meta.url === pathToFileURL(process.argv[1]).href;
const li = argv.indexOf('--login');
const only = li >= 0 ? argv[li + 1] : null; // the login named on the command line
if (direct && only) logins.get(only);
const [cmd, file, json] = argv.filter((a, i) => a !== '--hold' && (li < 0 || (i !== li && i !== li + 1)));

if (!direct) {
  // imported (by web.js): only the functions above
} else if (cmd === 'hold') {
  hold(only);
  Q.wake(only);
  out(only ? `${only} is paused: its work stops at the next safe step; the other logins carry on (node scripts/now.js resume --login ${only})` : 'hold: everything stops at its next safe step and stays stopped (node scripts/now.js resume)');
} else if (cmd === 'resume') {
  const left = resume(only);
  Q.wake(only);
  const own = logins.ids().filter((l) => state.pausedLogin(l));
  out((left ? (left.reason === 'hold' ? `${only} resumed, but everything is still on hold` : `resumed; still paused from before: ${(left.kinds ?? []).join(', ')}`) : only ? `${only} resumed` : 'resumed: all work carries on') + (own.length ? `. Paused on their own: ${own.join(', ')} (resume --login)` : ''));
} else if (cmd === 'retry' || cmd === 'lift') {
  if (!only) throw new Error('say which login: --login L2');
  if (cmd === 'retry') await state.tryAgain(only);
  else state.liftRest(only);
  Q.wake(only);
  out(`${only}: ${cmd === 'retry' ? 'its cooldown is over, it tries again' : 'its rest is lifted'}`);
} else if (cmd === 'run') {
  if (!file || !existsSync(path.resolve(root, file))) throw new Error(`no such task file: ${file}`);
  const { id, kind, login } = runNow(file, json ? JSON.parse(json) : {}, { keepHold, login: only });
  out(`now: #${id} ${file} queued at the top (${kind}); the running work stops at its next safe step`);
  // wait for the conductor to start it, then stream its log until it is done
  let w;
  for (let said = 0; ; ) {
    w = Q.get(id);
    if (w.state !== 'queued') break;
    if (Date.now() - said > 60000) {
      out(`now: waiting to start${w.waiting ? ` — ${w.waiting}` : ''}`);
      said = Date.now();
    }
    await sleep(3000);
  }
  let from = 0;
  for (;;) {
    w = Q.get(id);
    const j = await get(login, `/job?from=${from}`);
    if (j && j.id === w.bridge_job) {
      for (const l of j.log) out(`  | ${l}`);
      from = j.next;
    }
    if (!['queued', 'running'].includes(w.state)) break;
    await sleep(2500);
  }
  out(`now: ${w.state} — ${w.summary ?? w.error ?? ''}`);
  if (keepHold) out('still holding the rest (node scripts/now.js resume)');
} else {
  const p = readPause();
  console.log(p ? `PAUSED ${JSON.stringify(p)}` : 'not held');
  for (const l of only ? [only] : logins.ids()) {
    const own = state.pausedLogin(l);
    const r = Q.running(l);
    if (logins.ids().length > 1 || own) console.log(`${l}: ${own ? `paused since ${own.since} (${own.why})` : state.row(l)?.state ?? ''}`);
    console.log(r ? `running #${r.id} ${r.kind} ${r.task} (${r.source})` : 'nothing running');
  }
  for (const q of Q.queued(only).slice(0, 10)) console.log(`queued #${q.id} ${logins.ids().length > 1 ? `${q.login} ` : ''}p${q.priority} ${q.kind} ${q.task}${q.waiting ? ` — waiting: ${q.waiting}` : ''}`);
}
