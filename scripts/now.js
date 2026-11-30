// "Do this now", Hold and Resume, as a client of the control plane (docs/design/control-plane.md).
//   node scripts/now.js run <task-file> [jsonArgs] [--hold]   queue it at the top (priority 10); the running work
//                                                             stops at its next safe step and resumes afterwards
//   node scripts/now.js hold      everything stops at its next safe step and stays stopped (Do now still runs)
//   node scripts/now.js resume    lift the hold
//   node scripts/now.js status    hold, running item, queue
// The conductor (scripts/conductor.js) starts the item; this script only waits and streams its log to
// data/now.log. Jobs get ignoreQuiet: true unless the args say otherwise.
import path from 'node:path';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root } from '../src/settings.js';

const Q = await import(pathToFileURL(path.join(root, 'src', 'control', 'queue.js')).href);
const base = 'http://127.0.0.1:9341';
const pauseFile = path.join(root, 'data', 'pause.json');
const out = (s) => {
  console.log(s);
  appendFileSync(path.join(root, 'data', 'now.log'), `${new Date().toLocaleString('sv-SE')} ${s}\n`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (u) => fetch(base + u).then((r) => r.json()).catch(() => null);
const readPause = () => (existsSync(pauseFile) ? JSON.parse(readFileSync(pauseFile, 'utf8')) : null);

export function hold() {
  const prev = readPause();
  // keep what was paused before, so Resume can put it back
  writeFileSync(pauseFile, JSON.stringify({ kinds: ['all'], since: new Date().toISOString(), reason: 'hold', before: prev?.reason === 'hold' ? prev.before ?? null : prev }, null, 2));
}
export function resume() {
  const p = readPause();
  if (p?.reason === 'hold' && p.before) writeFileSync(pauseFile, JSON.stringify(p.before, null, 2));
  else if (existsSync(pauseFile)) rmSync(pauseFile);
  return readPause();
}

const KIND = [[/run-searches/, 'jobs'], [/connect-people/, 'invite'], [/invite-tracker|network-inventory|accept-check/, 'network'], [/visibility-recheck|search-people/, 'people'],
  [/search-companies/, 'companies'], [/search-posts/, 'posts'], [/collect-assets/, 'assets']];
export function runNow(file, args = {}, { keepHold = false } = {}) {
  const kind = KIND.find(([re]) => re.test(file))?.[1] ?? 'adhoc';
  const r = Q.enqueue({ kind, task: file, args: { ignoreQuiet: true, ...args }, priority: Q.PRIORITY.now, source: 'now' });
  if (keepHold) hold();
  return { ...r, kind };
}

const argv = process.argv.slice(2);
const keepHold = argv.includes('--hold');
const [cmd, file, json] = argv.filter((a) => a !== '--hold');
const direct = import.meta.url === pathToFileURL(process.argv[1]).href;

if (!direct) {
  // imported (by web.js): only the functions above
} else if (cmd === 'hold') {
  hold();
  out('hold: everything stops at its next safe step and stays stopped (node scripts/now.js resume)');
} else if (cmd === 'resume') {
  const left = resume();
  out(left ? `resumed; still paused from before: ${(left.kinds ?? []).join(', ')}` : 'resumed: all work carries on');
} else if (cmd === 'run') {
  if (!file || !existsSync(path.resolve(root, file))) throw new Error(`no such task file: ${file}`);
  const { id, kind } = runNow(file, json ? JSON.parse(json) : {}, { keepHold });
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
    const j = await get(`/job?from=${from}`);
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
  const r = Q.running();
  console.log(p ? `PAUSED ${JSON.stringify(p)}` : 'not held');
  console.log(r ? `running #${r.id} ${r.kind} ${r.task} (${r.source})` : 'nothing running');
  for (const q of Q.queued().slice(0, 10)) console.log(`queued #${q.id} p${q.priority} ${q.kind} ${q.task}${q.waiting ? ` — waiting: ${q.waiting}` : ''}`);
}
