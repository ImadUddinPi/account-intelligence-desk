// The morning digest: what happened in the last 24 hours and what needs a person today, per owner.
// Written by the conductor once a day after 08:00 to data/digests/<day>.md (a durable record the team can share);
// shown live at /accounts/digest. Pure: reads the stores, opens no pages.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const DAY = 86400000;

export async function digest(now = new Date()) {
  const [ladder, as, ps, rs, Qm] = await Promise.all([fresh('accounts/ladder.js'), fresh('accounts/store.js'), fresh('people-store.js'), fresh('accounts/research.js'), fresh('control/queue.js')]);
  const since = new Date(now.getTime() - DAY).toISOString();
  const r = await ladder.compute({ include: 'all' });
  const byPerson = new Map();
  for (const a of r.accounts) for (const p of a.people) byPerson.set(p.person_key, { a, p });
  const tierOf = (reason) => String(reason ?? '').match(/^allocator: ([a-z]+)/)?.[1] ?? 'other';

  const sent = ps.db.prepare(`SELECT q.person_key, q.reason, q.source, p.name FROM connect_queue q LEFT JOIN people p USING (person_key) WHERE q.done_at >= ? AND q.state NOT IN ('queued', 'failed')`).all(since);
  const accepted = ps.db.prepare(`SELECT q.person_key, p.name FROM connect_queue q LEFT JOIN people p USING (person_key) WHERE q.accepted_at >= ?`).all(since);
  const d0 = new Date(now);
  d0.setHours(0, 0, 0, 0);
  const planned = ps.db.prepare(`SELECT reason FROM connect_queue WHERE state = 'queued' AND not_before >= ? AND not_before < ?`).all(d0.toISOString(), new Date(d0.getTime() + DAY).toISOString());
  const count = (rows) => rows.reduce((m, x) => ((m[tierOf(x.reason)] = (m[tierOf(x.reason)] ?? 0) + 1), m), {});

  let desk = [];
  let waiting = { n: 0, oldest: null };
  let reader = null;
  try {
    const l = await (await fresh('outreach/store.js')).list();
    // today's queue: replies, then what is due within the day's number
    desk = l.contacts.filter((c) => ['reply', 'overdue', 'first', 'follow'].includes(c.q));
    const open = l.contacts.filter((c) => c.reply_open).map((c) => c.reply?.occurred_at ?? c.reply?.at ?? c.stage_at).filter(Boolean).sort();
    waiting = { n: l.contacts.filter((c) => c.reply_open).length, oldest: open[0] ?? null };
    reader = l.reader;
  } catch {}
  const stageMoves = as.db.prepare(`SELECT company_key, detail FROM account_events WHERE kind = 'stage' AND at >= ?`).all(since);
  const tierMoves = as.db.prepare(`SELECT company_key, detail FROM account_events WHERE kind = 'tier' AND at >= ?`).all(since);
  const names = new Map(r.accounts.map((a) => [a.company_key, a]));
  const signals = rs.db.prepare(`SELECT company_key, type, evidence FROM signals WHERE seen_at >= ? AND (type LIKE 'urgency.inventory%' OR type LIKE 'urgency.extended%' OR type = 'event.launch')`).all(since)
    .filter((s) => ['focus', 'watch'].includes(names.get(s.company_key)?.tier));
  const researched = rs.db.prepare(`SELECT count(DISTINCT company_key) n FROM collector_runs WHERE at >= ? AND ok = 1`).get(since).n;
  const log = Qm.recent ? Qm.recent(200).filter((w) => w.finished_at >= since) : [];
  const problems = log.filter((w) => w.state === 'failed' || /blocked|limit/i.test(`${w.summary ?? ''} ${w.error ?? ''}`)).map((w) => `#${w.id} ${w.kind}: ${String(w.error ?? w.summary ?? w.state).slice(0, 100)}`);

  // written copy the daily pass marked as out of date (src/control/lanes.js)
  let refresh = [];
  try {
    refresh = Qm.kvGet('copyRefresh')?.items ?? [];
  } catch {}
  // per owner: Focus accounts needing a person
  const owners = {};
  for (const a of r.accounts.filter((x) => x.tier === 'focus')) {
    const o = a.owner ?? 'unassigned';
    owners[o] ??= { accounts: 0, partial: 0, todo: [] };
    owners[o].accounts++;
    if (a.stage >= 4) owners[o].partial++;
    if (a.next.kind === 'message') owners[o].todo.push(`${a.name}: ${a.next.text}`);
    if (a.stage === 6) owners[o].todo.push(`${a.name}: reply waiting`);
  }
  return { at: now.toISOString(), sent: { n: sent.length, byTier: count(sent) }, accepted: accepted.map((x) => ({ name: x.name ?? x.person_key, account: byPerson.get(x.person_key)?.a.name ?? null, slot: byPerson.get(x.person_key)?.p.slot ?? null })), planned: { n: planned.length, byTier: count(planned) }, desk: desk.map((c) => ({ name: c.person.name, stage: c.reply_open ? 'replied' : c.stage, account: c.account?.name ?? c.person.company, owner: c.account?.owner ?? null, hold: c.hold ?? null })), stageMoves: stageMoves.map((m) => `${names.get(m.company_key)?.name ?? m.company_key}: ${m.detail.replace(/(\d)/g, (d) => r.stages[Number(d)] ?? d)}`), tierMoves: tierMoves.map((m) => `${names.get(m.company_key)?.name ?? m.company_key}: ${m.detail}`), signals: signals.map((s) => `${names.get(s.company_key)?.name}: ${s.type.split('.')[1].replace('_', ' ')} — “${s.evidence.slice(0, 120)}”`), researched, owners, problems, refresh, waiting, reader };
}

const tiers = (m) => Object.entries(m).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
export async function markdown(now = new Date()) {
  const d = await digest(now);
  const L = [`# Morning digest · ${now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}`, ''];
  L.push('## Needs a person today');
  const desk = d.desk.filter((c) => !c.hold || c.stage === 'replied');
  if (d.waiting.n) L.push(`- **${d.waiting.n} ${d.waiting.n === 1 ? 'reply waits' : 'replies wait'} for you**, the oldest for ${Math.max(0, Math.round((now - new Date(d.waiting.oldest)) / 3600000))} hours`);
  if (d.reader?.offline) L.push(`- **Replies are not being read**: ${d.reader.last_ok ? `last good read ${String(d.reader.last_ok).slice(0, 16).replace('T', ' ')} UTC` : 'your conversations have not been read yet'}. Follow-ups wait until they are.`);
  if (desk.length) for (const c of desk) L.push(`- ${c.stage === 'replied' ? '**Reply waiting**' : 'Message'}: ${c.name}${c.account ? ` (${c.account})` : ''}${c.owner ? ` · ${c.owner}` : ''}`);
  else L.push('- Nothing on the outreach desk.');
  for (const [o, x] of Object.entries(d.owners)) L.push(`- **${o}**: ${x.accounts} Focus accounts, ${x.partial} at least partially covered${x.todo.length ? `; ${x.todo.length} to act on` : ''}`);
  if (d.refresh.length) L.push(`- **Copy to refresh**: ${d.refresh.slice(0, 6).map((x) => `${x.name} (${x.why})`).join('; ')}${d.refresh.length > 6 ? ` and ${d.refresh.length - 6} more` : ''}`);
  L.push('', '## Last 24 hours');
  L.push(`- Invitations sent: ${d.sent.n} (${tiers(d.sent.byTier)})`);
  L.push(`- Accepted: ${d.accepted.length}${d.accepted.length ? ' — ' + d.accepted.map((x) => `${x.name}${x.account ? ` at ${x.account}` : ''}${x.slot ? ` (${x.slot})` : ''}`).join('; ') : ''}`);
  if (d.stageMoves.length) L.push(`- Accounts that moved: ${d.stageMoves.join('; ')}`);
  if (d.tierMoves.length) L.push(`- Focus changes: ${d.tierMoves.slice(0, 8).join('; ')}${d.tierMoves.length > 8 ? ` and ${d.tierMoves.length - 8} more` : ''}`);
  L.push(`- Companies researched: ${d.researched}`);
  if (d.signals.length) L.push('- New urgency signals at Focus / Watch accounts:', ...d.signals.slice(0, 8).map((s) => `  - ${s}`));
  if (d.problems.length) L.push('- Problems:', ...d.problems.slice(0, 6).map((p) => `  - ${p}`));
  L.push('', '## Today', `- Invitations planned: ${d.planned.n} (${tiers(d.planned.byTier)})`, '', `Dashboard: http://127.0.0.1:9340/accounts · weekly review: /accounts/review · market: /accounts/market`);
  return { text: L.join('\n'), d };
}
