// Weekly outreach report, the thing an outbound agency sends its client: what went out, what came back, which wording
// works, what is due next. Read from the desk's own log (outreach_events); nothing is invented, and small numbers are
// labelled as such. Identical in both repos (events, private equity).
//   node scripts/outreach-report.js [days=7]   -> exports/outreach-report-<date>.md
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../src/settings.js';
import * as store from '../src/outreach/store.js';
import * as pst from '../src/people-store.js';

const days = Number(process.argv[2] ?? 7) || 7;
const since = new Date(Date.now() - days * 86400000).toISOString();
const { db } = pst;
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : 'n/a');

store.sync();
const s = store.stats();
const cfg = store.config();
const sent = q(`SELECT step, count(*) n FROM outreach_events WHERE kind = 'sent' AND at >= ? GROUP BY step ORDER BY step`, since);
const sentN = sent.reduce((n, r) => n + r.n, 0);
const people = one(`SELECT count(DISTINCT person_key) n FROM outreach_events WHERE kind = 'sent' AND at >= ?`, since).n;
const classes = q(`SELECT reply_class, count(*) n FROM outreach_events WHERE kind = 'replied' AND at >= ? GROUP BY 1`, since);
const meetings = one(`SELECT count(DISTINCT person_key) n FROM outreach_events WHERE kind = 'meeting' AND at >= ?`, since).n;
const overdue = q(`SELECT person_key FROM outreach WHERE stage = 'to_message' AND (snoozed_until IS NULL OR snoozed_until <= ?)`, new Date().toISOString()).length;
const followUps = q(`SELECT person_key, next_due_at FROM outreach WHERE stage = 'waiting' AND next_due_at <= ?`, new Date(Date.now() + 2 * 86400000).toISOString()).length;
const revisit = q(`SELECT person_key, revisit_at FROM outreach WHERE stage = 'closed' AND revisit_at IS NOT NULL AND revisit_at <= ?`, new Date().toISOString()).length;
const list = await store.list();
const lines = [
  `# Outreach report: last ${days} days (to ${new Date().toISOString().slice(0, 10)})`,
  '',
  '## What went out',
  `- ${sentN} messages sent to ${people} people${sent.length ? ` (${sent.map((r) => `step ${r.step}: ${r.n}`).join(', ')})` : ''}. Every message was sent by hand from the desk; none is automated.`,
  `- Accounts opened this month: ${list.cap ? `${list.cap.opened} of ${list.cap.focus} Focus accounts (cap ${list.cap.cap}, ${list.cap.pct}%)` : 'n/a'}.`,
  '',
  '## What came back',
  classes.length ? classes.map((r) => `- ${r.reply_class ?? 'reply'}: ${r.n}`).join('\n') : '- No replies logged in this window.',
  `- Meetings booked: ${meetings}.`,
  `- All time: ${s.funnel.messaged} messaged, ${s.funnel.replied} replied (${pct(s.funnel.replied, s.funnel.messaged)}), ${s.funnel.meeting} meetings, ${s.funnel.client} clients.${s.funnel.messaged < 30 ? ' Under 30 messages: the rate says nothing yet.' : ''}`,
  s.suppressed ? `- Suppressed (do not contact): ${s.suppressed}.` : '',
  '',
  '## Which wording gets replies',
  s.wording.length ? ['| Wording | Step sent | Sent | Replies | Rate |', '|---|---|---|---|---|', ...[...s.wording].sort((a, b) => b.sent - a.sent).map((w) => `| ${w.template ?? '(edited)'} #${(w.variant ?? 0) + 1} | | ${w.sent} | ${w.replies} | ${pct(w.replies, w.sent)} |`)].join('\n') : '- Nothing sent yet, so there is no wording data.',
  s.wording.length ? '- One wording per test; read rates only above about 30 sends each.' : '',
  '',
  '## Next up',
  `- ${overdue} first messages waiting on the desk, ${followUps} follow-ups due within two days, ${revisit} "not now" contacts due for another look (${cfg.cadence?.notNowRevisitDays ?? 60} days).`,
  list.contacts.filter((c) => c.hold).length ? `- ${list.contacts.filter((c) => c.hold).length} held back by a rule (one conversation per account, champion first, monthly cap).` : '',
].filter((x) => x !== '');

const dir = path.join(root, 'exports');
mkdirSync(dir, { recursive: true });
const f = path.join(dir, `outreach-report-${new Date().toISOString().slice(0, 10)}.md`);
writeFileSync(f, lines.join('\n') + '\n');
console.log(lines.join('\n'));
console.log('\nwritten', f);
process.exit(0);
