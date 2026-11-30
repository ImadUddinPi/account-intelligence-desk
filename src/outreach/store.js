// Outreach desk store (docs/design/outreach-desk.md), in data/people.db next to connect_queue.
//   outreach         one row per contact: stage, messages sent (step), when the next one is due, snooze, note
//   outreach_events  append-only log: entered / sent / replied / meeting / client / closed / note / snoozed,
//                    with channel (linkedin now, email later), step, template, variant and the text sent
// Local only: sync() reads what invite-tracker / network-inventory already stored and never opens LinkedIn.
// Nothing here sends a message; "sent" is recorded when you say you sent it.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
export const config = () => JSON.parse(readFileSync(path.join(root, 'config', 'outreach.json'), 'utf8'));

const ps = await fresh('people-store.js');
const db = ps.db;
db.exec(`
CREATE TABLE IF NOT EXISTS outreach (
  person_key TEXT PRIMARY KEY,
  stage TEXT NOT NULL,              -- to_message · waiting · replied · meeting · client · closed
  stage_at TEXT, entered_at TEXT,
  entered_via TEXT,                 -- accepted · unconfirmed (left Sent, not seen in Connections yet) · connection · manual
  step INTEGER DEFAULT 0,           -- messages sent so far
  last_sent_at TEXT, next_due_at TEXT,
  snoozed_until TEXT, closed_reason TEXT, note TEXT,
  variant_pick INTEGER              -- wording chosen with "Other wording" for the next message
);
CREATE TABLE IF NOT EXISTS outreach_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_key TEXT, at TEXT, kind TEXT, channel TEXT, step INTEGER, template TEXT, variant INTEGER, text TEXT
);
CREATE INDEX IF NOT EXISTS outreach_events_person ON outreach_events (person_key, at);
`);

export const STAGES = ['to_message', 'waiting', 'replied', 'meeting', 'client', 'closed'];
const now = () => new Date().toISOString();

/** date + n business days (Mon–Fri), same time of day */
export function addBusinessDays(d, n) {
  const t = new Date(d);
  let left = n;
  while (left > 0) {
    t.setDate(t.getDate() + 1);
    if (t.getDay() !== 0 && t.getDay() !== 6) left--;
  }
  return t;
}

function event(key, kind, extra = {}) {
  db.prepare(`INSERT INTO outreach_events (person_key, at, kind, channel, step, template, variant, text) VALUES (?,?,?,?,?,?,?,?)`).run(
    key, now(), kind, extra.channel ?? 'linkedin', extra.step ?? null, extra.template ?? null, extra.variant ?? null, extra.text ?? null);
}

/** pull new contacts in from connect_queue / my_connections and move contacts whose follow-up came due */
export function sync(cfg = config()) {
  const c = cfg.cadence ?? {};
  const have = new Map(db.prepare('SELECT person_key, entered_via FROM outreach').all().map((r) => [r.person_key, r.entered_via]));
  const add = (key, via, at) => {
    if (have.has(key)) {
      if (have.get(key) === 'unconfirmed' && via === 'accepted') {
        db.prepare(`UPDATE outreach SET entered_via = 'accepted' WHERE person_key = ?`).run(key);
        event(key, 'confirmed');
      }
      return 0;
    }
    const p = db.prepare('SELECT status FROM people WHERE person_key = ?').get(key);
    if (!p) return 0;
    // follow what you already marked in the People page
    const st = p.status;
    const stage = st === 'contacted' ? 'waiting' : st === 'replied' ? 'replied' : st === 'meeting' ? 'meeting' : st === 'skip' || st === 'not now' ? 'closed' : 'to_message';
    db.prepare(`INSERT INTO outreach (person_key, stage, stage_at, entered_at, entered_via, step, closed_reason) VALUES (?,?,?,?,?,?,?)`).run(
      key, stage, now(), at ?? now(), via, stage === 'to_message' ? 0 : 1, stage === 'closed' ? st : null);
    have.set(key, via);
    event(key, 'entered', { text: via });
    return 1;
  };
  let added = 0;
  for (const r of db.prepare(`SELECT person_key, accepted_at FROM connect_queue WHERE state = 'accepted'`).all()) added += add(r.person_key, 'accepted', r.accepted_at);
  if (c.includeUnconfirmed !== false) {
    const since = new Date(Date.now() - (c.unconfirmedWithinDays ?? 14) * 86400000).toISOString();
    for (const r of db.prepare(`SELECT person_key, closed_at FROM connect_queue WHERE state IN ${ps.inv.sql(ps.inv.LEFT_SENT)} AND closed_at >= ?`).all(since)) added += add(r.person_key, 'unconfirmed', r.closed_at);
  }
  if (c.existingConnections !== false) {
    // your existing 1st-degree connections who work at a stored events company
    for (const r of db.prepare(`SELECT p.person_key FROM people p WHERE (p.degree = '1st' OR p.person_key IN (SELECT 'in/' || slug FROM my_connections) OR p.person_key IN (SELECT slug FROM my_connections))
        AND EXISTS (SELECT 1 FROM people_links l WHERE l.person_key = p.person_key)`).all()) added += add(r.person_key, 'connection', null);
  }
  // the acceptance check found the invitation was not accepted: nothing to message
  for (const r of db.prepare(`SELECT o.person_key FROM outreach o JOIN connect_queue q USING (person_key) WHERE o.stage = 'to_message' AND o.step = 0 AND q.check_result = 'not_accepted'`).all()) {
    db.prepare(`UPDATE outreach SET stage = 'closed', stage_at = ?, closed_reason = 'invitation not accepted' WHERE person_key = ?`).run(now(), r.person_key);
    event(r.person_key, 'closed', { text: 'invitation not accepted' });
  }
  // follow-ups that came due; sequences that ran out
  const steps = 1 + (c.followUpBusinessDays ?? [4, 7]).length;
  let due = 0;
  let closed = 0;
  for (const r of db.prepare(`SELECT * FROM outreach WHERE stage = 'waiting' AND next_due_at IS NOT NULL AND next_due_at <= ?`).all(now())) {
    if (r.step >= steps) {
      db.prepare(`UPDATE outreach SET stage = 'closed', stage_at = ?, closed_reason = 'no reply', next_due_at = NULL WHERE person_key = ?`).run(now(), r.person_key);
      event(r.person_key, 'closed', { text: 'no reply' });
      closed++;
    } else {
      db.prepare(`UPDATE outreach SET stage = 'to_message', stage_at = ? WHERE person_key = ?`).run(now(), r.person_key);
      due++;
    }
  }
  return { added, due, closed };
}

/** how often each wording was sent (keeps the A/B split balanced) */
function usedVariants() {
  return new Map(db.prepare(`SELECT template, variant, count(*) n FROM outreach_events WHERE kind = 'sent' GROUP BY 1, 2`).all().map((r) => [`${r.template}:${r.variant}`, r.n]));
}

/** every contact on the desk, with person + company context and a draft of the next message */
export async function list() {
  const cfg = config();
  const synced = sync(cfg);
  const [{ draft }, people] = await Promise.all([fresh('outreach/drafts.js'), ps.allPeople()]);
  const best = new Map();
  for (const p of people) if (!best.has(p.person_key) || (p.company_key && !best.get(p.person_key).company_key)) best.set(p.person_key, p);
  const used = usedVariants();
  const events = new Map();
  for (const e of db.prepare('SELECT * FROM outreach_events ORDER BY at').all()) {
    if (!events.has(e.person_key)) events.set(e.person_key, []);
    events.get(e.person_key).push(e);
  }
  const reasons = new Map(db.prepare('SELECT person_key, reason, source, done_at FROM connect_queue').all().map((r) => [r.person_key, r]));
  const firstH = cfg.cadence?.firstWithinHours ?? 48;
  const t = Date.now();
  const rows = db.prepare('SELECT * FROM outreach').all().map((o) => {
    const p = best.get(o.person_key) ?? { person_key: o.person_key };
    const nextStep = o.step + 1;
    const snoozed = o.snoozed_until && o.snoozed_until > now();
    const dueAt = o.stage === 'to_message' ? (o.step === 0 ? new Date(new Date(o.entered_at).getTime() + firstH * 3600000).toISOString() : o.next_due_at) : o.next_due_at;
    const d = o.stage === 'to_message' && !snoozed ? draft(p, nextStep, cfg, { used, variant: o.variant_pick }) : null;
    const cq = reasons.get(o.person_key);
    return {
      key: o.person_key,
      ...o,
      snoozed: !!snoozed,
      next_step: nextStep,
      due_at: dueAt,
      overdue: !!dueAt && new Date(dueAt).getTime() < t,
      draft: d,
      person: {
        name: p.name, headline: p.headline, title: p.title, fit: p.fit, standing: p.standing, angle: p.angle, function: p.function, score: p.priority ?? p.score,
        company: p.company_name, company_type: p.company_type, company_tier: p.company_tier, company_url: p.company_url, company_website: p.company_website, location: p.location,
        profile_url: p.profile_url, message_url: p.message_url ?? p.profile_url, status: p.status,
      },
      invited: cq ? { source: cq.source, reason: cq.reason, at: cq.done_at } : null,
      history: (events.get(o.person_key) ?? []).slice(-12),
    };
  });
  // account hand-off rules (docs/design/account-coverage.md §4): one active conversation per account; the champion
  // first; the decision-maker after the champion replies, or after 4 business days without a reply
  try {
    const r = await (await fresh('accounts/ladder.js')).compute({ include: 'all' });
    const acc = new Map();
    for (const a of r.accounts) for (const p of a.people) acc.set(p.person_key, { a, slot: p.slot });
    const byCo = new Map();
    for (const row of rows) {
      const x = acc.get(row.key);
      if (!x) continue;
      row.account = { key: x.a.company_key, name: x.a.name, tier: x.a.tier, stage: x.a.stage_label, owner: x.a.owner, slot: x.slot };
      if (!byCo.has(x.a.company_key)) byCo.set(x.a.company_key, []);
      byCo.get(x.a.company_key).push(row);
    }
    const ACTIVE = ['waiting', 'replied', 'meeting'];
    for (const list of byCo.values()) {
      for (const row of list.filter((x) => x.stage === 'to_message' && x.step === 0)) {
        const others = list.filter((x) => x !== row);
        const live = others.find((x) => ACTIVE.includes(x.stage));
        if (live) {
          const quiet4 = live.stage === 'waiting' && live.last_sent_at && addBusinessDays(new Date(live.last_sent_at), 4) <= new Date();
          if (!(row.account.slot === 'DM' && live.account.slot !== 'DM' && quiet4))
            row.hold = live.stage === 'waiting' ? `one conversation per account: ${live.person.name ?? live.key} was messaged ${String(live.last_sent_at ?? '').slice(0, 10)}${row.account.slot === 'DM' ? ' (the decision-maker follows after 4 business days without a reply)' : ''}` : `one conversation per account: ${live.person.name ?? live.key} has ${live.stage === 'replied' ? 'replied' : 'a meeting'}, continue there`;
        } else if (row.account.slot === 'DM' && others.some((x) => x.stage === 'to_message' && x.step === 0 && x.account.slot === 'CH')) {
          row.hold = `champion first: ${others.find((x) => x.account.slot === 'CH' && x.stage === 'to_message').person.name} gets the first message at this account`;
        }
      }
    }
  } catch {} // accounts not available: no hand-off rules
  const order = { to_message: 0, waiting: 1, replied: 2, meeting: 3, client: 4, closed: 5 };
  rows.sort((a, b) => order[a.stage] - order[b.stage] || (!!a.hold - !!b.hold) || (a.snoozed - b.snoozed) || (a.entered_via === 'unconfirmed') - (b.entered_via === 'unconfirmed') || String(a.due_at ?? '9').localeCompare(String(b.due_at ?? '9')) || (b.person.score ?? 0) - (a.person.score ?? 0));
  return { at: now(), synced, cadence: cfg.cadence, contacts: rows, stats: stats() };
}

export function stats() {
  const byStage = Object.fromEntries(STAGES.map((s) => [s, 0]));
  for (const r of db.prepare('SELECT stage, count(*) n FROM outreach GROUP BY 1').all()) byStage[r.stage] = r.n;
  const ever = (kind) => db.prepare(`SELECT count(DISTINCT person_key) n FROM outreach_events WHERE kind = ?`).get(kind).n;
  const funnel = { on_desk: db.prepare('SELECT count(*) n FROM outreach').get().n, messaged: ever('sent'), replied: ever('replied'), meeting: ever('meeting'), client: ever('client') };
  // wording performance: sends per template/variant and the replies that followed them
  const sent = db.prepare(`SELECT template, variant, count(*) n FROM outreach_events WHERE kind = 'sent' GROUP BY 1, 2`).all();
  const rep = new Map(db.prepare(`SELECT template, variant, count(*) n FROM outreach_events WHERE kind = 'replied' GROUP BY 1, 2`).all().map((r) => [`${r.template}:${r.variant}`, r.n]));
  const wording = sent.map((r) => ({ template: r.template, variant: r.variant, sent: r.n, replies: rep.get(`${r.template}:${r.variant}`) ?? 0 }));
  const toMessage = db.prepare(`SELECT count(*) n FROM outreach WHERE stage = 'to_message' AND (snoozed_until IS NULL OR snoozed_until <= ?)`).get(now()).n;
  return { byStage, funnel, wording, toMessage };
}

const STATUS_FOR = { sent: 'contacted', replied: 'replied', meeting: 'meeting', client: 'meeting', notnow: 'not now', skip: 'skip' };

/** action: sent · replied · meeting · client · notnow · skip · snooze · reopen · note · redraft */
export async function act(key, action, b = {}) {
  const o = db.prepare('SELECT * FROM outreach WHERE person_key = ?').get(key);
  if (!o) return { ok: false, error: 'not on the desk' };
  const cfg = config();
  const set = (sql, ...args) => db.prepare(`UPDATE outreach SET ${sql} WHERE person_key = ?`).run(...args, key);
  switch (action) {
    case 'sent': {
      const step = o.step + 1;
      const gaps = cfg.cadence?.followUpBusinessDays ?? [4, 7];
      const gap = gaps[step - 1] ?? cfg.cadence?.closeAfterBusinessDays ?? 7;
      set(`stage = 'waiting', stage_at = ?, step = ?, last_sent_at = ?, next_due_at = ?, variant_pick = NULL, snoozed_until = NULL`, now(), step, now(), addBusinessDays(new Date(), gap).toISOString());
      event(key, 'sent', { step, template: b.template ?? null, variant: b.variant ?? null, text: b.text ?? null });
      break;
    }
    case 'replied':
    case 'meeting':
    case 'client': {
      // credit the reply to the wording of the last message sent
      const last = db.prepare(`SELECT template, variant, step FROM outreach_events WHERE person_key = ? AND kind = 'sent' ORDER BY at DESC LIMIT 1`).get(key) ?? {};
      set(`stage = ?, stage_at = ?, next_due_at = NULL, snoozed_until = NULL`, action, now());
      if (action !== 'replied' && !db.prepare(`SELECT 1 FROM outreach_events WHERE person_key = ? AND kind = 'replied'`).get(key)) event(key, 'replied', last);
      event(key, action, last);
      break;
    }
    case 'notnow':
    case 'skip':
      set(`stage = 'closed', stage_at = ?, closed_reason = ?, next_due_at = NULL`, now(), action === 'notnow' ? 'not now' : 'skip');
      event(key, 'closed', { text: action });
      break;
    case 'snooze': {
      const until = addBusinessDays(new Date(), Number(b.days) || 3).toISOString();
      set(`snoozed_until = ?`, until);
      event(key, 'snoozed', { text: until });
      break;
    }
    case 'reopen':
      set(`stage = 'to_message', stage_at = ?, closed_reason = NULL, snoozed_until = NULL`, now());
      event(key, 'reopened');
      break;
    case 'note':
      set(`note = ?`, String(b.note ?? '').slice(0, 2000));
      break;
    case 'redraft':
      set(`variant_pick = ?`, Number(b.variant) || 0);
      break;
    default:
      return { ok: false, error: 'unknown action' };
  }
  if (STATUS_FOR[action]) db.prepare(`UPDATE people SET status = ?, status_at = ? WHERE person_key = ?`).run(STATUS_FOR[action], now(), key);
  return { ok: true, row: db.prepare('SELECT * FROM outreach WHERE person_key = ?').get(key) };
}
