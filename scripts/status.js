// One-screen status of the events system:  npm run status
// Reads the live dashboard API when it is up, otherwise the files directly. Starts and changes nothing.
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { settings } from '../src/settings.js';

const base = `http://127.0.0.1:${settings.ports.dashboard}`;
const get = async (p) => {
  try {
    const r = await fetch(base + p, { signal: AbortSignal.timeout(20000) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
};
const line = (k, v) => console.log(`${k.padEnd(14)} ${v}`);
const hm = (iso) => (iso ? new Date(iso).toTimeString().slice(0, 5) : '—');

const ops = await get('/api/ops');
const state = await get('/api/state');
console.log(`Events system · ${new Date().toLocaleString()}\n`);

if (!ops) {
  line('Dashboard', `DOWN (nothing on ${settings.ports.dashboard}): start it with  npm start`);
  const { problems } = await import('../src/problems.js');
  for (const p of await problems()) line(p.level === 'bad' ? '✖ problem' : '● warning', p.text);
  process.exit(1);
}

const held = ops.hold && (ops.hold.kinds ?? ['all']).includes('all');
line('State', ops.cooldown ? `LinkedIn cooldown until ${hm(ops.cooldown.until ?? ops.cooldown)}` : held ? 'ON HOLD' : ops.hold ? `paused: ${(ops.hold.kinds ?? []).join(', ')}` : ops.quiet ? `quiet (${ops.quiet.label}) until ${hm(ops.quiet.until)}` : 'running');
line('System', ops.system?.pid ? 'on' : 'served on its own, the system process is OFF');
const several = (ops.logins ?? []).length > 1;
for (const l of ops.logins ?? []) line(l.label.slice(0, 14), `${l.headline}${l.headline !== l.state_label && !l.silent ? ` (${l.state_label.toLowerCase()})` : ''}${l.cause_text ? `: ${l.cause_text}` : ''}${l.do && l.state === 'waiting_for_person' ? `; ${l.do}` : ''}${l.since ? `, since ${hm(l.since)}` : ''}${several && l.browser ? ` · ${l.invitations.today}/${l.invitations.today_cap} invitations today, ${l.invitations.week}/${l.invitations.week_cap} in 7 days · ${l.pages.today}/${l.pages.cap ?? '—'} pages` : ''}${several ? ` · holds ${l.holds.people} people, ${l.holds.companies} companies` : ''}`);
if (several && ops.login) line('Below', `the limits and work of ${ops.logins.find((l) => l.id === ops.login)?.label ?? ops.login}`);
if (ops.overlaps) line('Overlaps', `${ops.overlaps} to look at (Outreach page)`);
line('Edge', state ? (state.connected ? 'attached' : `NOT attached${state.attachNote ? ': ' + state.attachNote : ''}`) : 'unknown');

const lock = path.join(homedir(), '.linkedin-browser.lock');
let owner = 'free';
if (existsSync(lock)) owner = readFileSync(lock, 'utf8').trim().slice(0, 80) || 'held';
line('Browser lock', owner);

const q = ops.queue ?? {};
line('Running', q.running ? `#${q.running.id} ${q.running.kind} ${q.running.task ?? ''}` : 'nothing');
line('Queued', `${q.queued?.length ?? 0}${q.queued?.[0]?.waiting ? ` (first waits: ${q.queued[0].waiting})` : ''}`);

const I = ops.invitations ?? {};
line('Invitations', `${I.today ?? 0} today · ${I.week ?? 0}/${I.caps?.week ?? '—'} this week · ${I.planned?.length ?? 0} planned`);
try {
  const sa = await import('../src/control/shared-account.js');
  const L = sa.ledger(I.week ?? 0);
  line('Shared week', `${L.combined7d}/${L.weekCeiling} used · ${L.left} left (${L.peers.map((p) => `${p.name} ${p.sent}`).join(', ') || 'no peer'})`);
} catch {}
if (ops.acceptance && !ops.acceptance.error) line('Acceptance', ops.acceptance.read
  ? `${ops.acceptance.rate ?? '—'}% (${ops.acceptance.accepted} of ${ops.acceptance.decided} answered) · ${ops.acceptance.pending} pending · ${ops.acceptance.unknown} unknown`
  : `no rate yet: no complete read of your connections · ${ops.acceptance.accepted} accepted · ${ops.acceptance.pending} pending · ${ops.acceptance.unknown} unknown`);

const o = ops.outreach;
if (o && !o.error) line('Outreach desk', JSON.stringify(o.funnel ?? o).slice(0, 110));
const pend = ops.runner?.pending;
if (pend && !pend.error) line('Research left', `${pend.companySearches} company searches · ${pend.aboutPages} about pages · ${pend.peopleCompanies} people lookups`);
if (ops.quota && !ops.quota.error) line('Allowances', JSON.stringify(ops.quota).slice(0, 110));

console.log('');
const P = ops.problems ?? [];
if (!P.length) console.log('No problems found.');
for (const p of P) console.log(`${p.level === 'bad' ? '✖' : '●'} ${p.text}`);
