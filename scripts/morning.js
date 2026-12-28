// The morning preparation (docs/design/campaign-system.md): Claude sorts the replies, writes and marks the messages that are
// due, looks up facts where there are none, and reads the cold-email lists. Nothing is sent. Started by the system process
// each working day at 08:00 and, through the day, when somebody new accepted (src/control/lanes.js); by hand:
//   node scripts/morning.js                       everything that is due
//   node scripts/morning.js --only in/<person>    one person, again [--kind answer|accept|send_list|after_list|offer_call|nudge|revive] [--note "..."]
//   node scripts/morning.js --sample <company key> [--show "..."]   the free sample for one company (src/campaigns/sample.js)
// Result: data/morning.json, shown on Today and System. Log: data/control.log
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../src/settings.js';
import { pidOf } from '../src/proc.js';

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? null : process.argv[i + 1] ?? ''; };
const only = arg('only');
const file = path.join(root, 'data', 'morning.json');
const forSample = arg('sample');
const lock = path.join(root, 'data', forSample ? `morning-sample-${forSample.replace(/[^a-z0-9]+/gi, '-').slice(0, 60)}.lock` : only ? `morning-${only.replace(/[^a-z0-9]+/gi, '-').slice(0, 60)}.lock` : 'morning.lock');
if (pidOf(lock)) { console.log('already running'); process.exit(0); }
writeFileSync(lock, String(process.pid));
process.on('exit', () => rmSync(lock, { force: true }));
const say = (t) => {
  const line = `${new Date().toLocaleString('sv-SE')} [morning] ${t}`;
  console.log(line);
  try { appendFileSync(path.join(root, 'data', 'control.log'), line + '\n'); } catch {}
};

if (forSample) { // one company's sample, asked for on its deal page
  const r = await (await import('../src/campaigns/sample.js')).prepare(forSample, { show: arg('show') || null, say });
  say(r.ok ? `sample ready: ${r.n} companies` : `no sample: ${r.why}`);
  process.exit(0);
}
const [w, R, mail, store] = await Promise.all([import('../src/campaigns/writer.js'), import('../src/campaigns/research.js'), import('../src/campaigns/email.js'), import('../src/outreach/store.js')]);
const cfg = w.config();
const run = { started_at: new Date().toISOString(), finished_at: null, only, written: 0, ready: 0, needs_you: 0, replies: 0, researched: 0, email: null, errors: [] };
const fail = (who, e) => { run.errors.push(`${who}: ${String(e.message ?? e).split('\n')[0]}`); say(`${who}: ${String(e.message ?? e).split('\n')[0]}`); };
/** a few at a time: each is one person, and Claude is asked several times for each */
async function each(list, n, fn) {
  const q = [...list];
  await Promise.all(Array.from({ length: Math.min(n, q.length) }, async () => { while (q.length) await fn(q.shift()); }));
}
/** the free sample is ready before it is asked for: open deals first, then running talks, then people we are about to write to
 *  again and whose show has a list to look things up in. One per run, about three minutes of searching */
async function samples(desk) {
  const { openDeals } = await import('../src/campaigns/store.js');
  const { listOf } = await import('../src/campaigns/facts.js');
  const m = await import('../src/campaigns/sample.js');
  const of = (test) => desk.contacts.filter((c) => c.audience !== 'network' && !c.lock && test(c)).map((c) => c.account?.key ?? c.person.company_key);
  const keys = [...[...openDeals().values()].filter((d) => d.step === 'talking').map((d) => d.company_key), ...of((c) => ['replied', 'meeting'].includes(c.stage)), ...of((c) => ['to_message', 'waiting'].includes(c.stage) && c.step < 3).filter((k) => listOf(k)?.n >= 8)];
  for (const key of new Set(keys.filter(Boolean))) {
    const s = m.sampleOf(key);
    const last = m.stateOf(key);
    if ((s && !s.old) || last?.state === 'building' || (last?.state === 'failed' && Date.now() - new Date(last.at).getTime() < 7 * 86400000)) continue;
    const r = await m.prepare(key, { say });
    if (!r.ok) say(`${key}: no sample, ${r.why}`);
    return;
  }
}
const write = async (row, opts = {}) => {
  try {
    if (!opts.kind && row.step === 0 && R.needed(row.account?.key ?? row.person.company_key)) {
      const r = await R.research(row, { say });
      run.researched++;
      if (!r.ok) say(`${row.person.name}: ${r.why}`);
    }
    // what is new at their show: looked up once in two weeks, before any message that has to bring something new
    if (opts.kind !== 'answer' && !(row.step >= 2 && !opts.kind) && R.stale(row.account?.key ?? row.person.company_key)) await R.news(row, { say }).catch((e) => say(`${row.person.name}: no news looked up (${String(e.message).split('\n')[0]})`));
    const r = await w.write(row, { say, note: arg('note'), ...opts });
    run.written++;
    run[r.ok ? 'ready' : 'needs_you']++;
  } catch (e) { fail(row.person.name, e); }
};

if (cfg.enabled || only) {
  const desk = await store.list();
  if (only) {
    const row = desk.contacts.find((c) => c.key === only);
    if (!row) fail(only, 'not on the message desk');
    else await write(row, { kind: arg('kind') });
  } else {
    const t = await w.todo({ desk });
    const work = [...t.answer.map((row) => [row, 'answer']), ...t.first.map((row) => [row]), ...t.follow.map((row) => [row]), ...t.nudge.map((row) => [row, 'nudge'])].slice(0, cfg.perRun);
    say(`${t.label.length} replies to sort, ${t.answer.length} to answer, ${t.first.length} first messages, ${t.follow.length} follow-ups and ${t.nudge.length} quiet talks to write for`);
    await Promise.all([
      each(t.label, 2, async ({ row, reply }) => { try { await w.label(row, reply, { say }); run.replies++; } catch (e) { fail(row.person.name, e); } }),
      each(work, 2, ([row, kind]) => write(row, { kind })),
      samples(desk).catch((e) => fail('the sample', e)),
      mail.project() ? mail.refresh({ say }).then((r) => (run.email = r)).catch((e) => fail('cold email', e)) : null,
    ]);
  }
} else say('writing is switched off (config/outreach.json writer.enabled)');
run.finished_at = new Date().toISOString();
if (only && existsSync(file)) { // one person does not hide what the morning did
  try { const last = JSON.parse(readFileSync(file, 'utf8')); run.morning = last.morning ?? (last.only ? null : last); } catch {}
}
writeFileSync(file, JSON.stringify(run, null, 2));
say(`done: ${run.ready} ready${run.needs_you ? `, ${run.needs_you} need your words` : ''}${run.errors.length ? `, ${run.errors.length} failed` : ''}`);
