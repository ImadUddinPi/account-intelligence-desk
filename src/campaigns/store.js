// Campaigns, deals and how a company ended (docs/design/campaign-system.md), in data/people.db next to the message desk.
//   campaigns          who it is for, one audience, one offer, the steps, the login that sends
//   campaign_companies the one campaign a company is in. No row: it belongs to the running campaign that covers its tier
//   company_ends       won · lost · later (with a date) · do_not_contact; in force while ended_at is empty
//   deals, deal_log    the deep work after a positive reply: one open deal per company, its next step and everything done
//   messages           what the writer wrote for one person and one step, with its score (writer.js)
//   decisions          what the owner was asked, since when, and what was set aside
// Nothing here opens LinkedIn or sends anything. The status of a company is worked out from these in status.js.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import { open, tx } from '../db.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
export const db = open('people.db');
db.exec(`
CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, for_whom TEXT, audience TEXT, offer TEXT, goal TEXT,
  steps TEXT,                        -- JSON: [{ step, when, what }]
  tiers TEXT,                        -- JSON: the tiers it covers without naming companies; null = only the companies put in it
  login TEXT,                        -- the login that sends; null = whichever login works the company
  state TEXT NOT NULL DEFAULT 'draft', -- draft · running · paused · ended
  created_at TEXT, started_at TEXT, ended_at TEXT
);
CREATE TABLE IF NOT EXISTS campaign_companies (company_key TEXT PRIMARY KEY, campaign_id INTEGER NOT NULL, added_at TEXT, by TEXT);
CREATE TABLE IF NOT EXISTS company_ends (
  id INTEGER PRIMARY KEY, company_key TEXT NOT NULL, kind TEXT NOT NULL, until TEXT, why TEXT, person_key TEXT, at TEXT, by TEXT, ended_at TEXT
);
CREATE INDEX IF NOT EXISTS company_ends_co ON company_ends (company_key, ended_at);
CREATE TABLE IF NOT EXISTS deals (
  id INTEGER PRIMARY KEY, company_key TEXT NOT NULL, person_key TEXT, login TEXT, campaign_id INTEGER,
  opened_at TEXT, opened_from TEXT, step TEXT NOT NULL DEFAULT 'talking', -- talking · list_sent · offer_made
  next_text TEXT, next_on TEXT, notes TEXT,
  outcome TEXT, outcome_at TEXT, outcome_why TEXT                        -- won · lost · later
);
CREATE INDEX IF NOT EXISTS deals_co ON deals (company_key, outcome);
CREATE TABLE IF NOT EXISTS deal_log (id INTEGER PRIMARY KEY, deal_id INTEGER, at TEXT, kind TEXT, text TEXT, ref TEXT);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, person_key TEXT NOT NULL, company_key TEXT, cycle INTEGER DEFAULT 1, step INTEGER, kind TEXT, -- first · follow_up · last_note · reply
  pattern TEXT, text TEXT, uses TEXT, facts TEXT, ours TEXT, -- JSON: claim ids, the claims as they were, the parts that come from our system
  score INTEGER, points TEXT, must TEXT,                     -- JSON: the marks with the words behind each lost point; what must hold
  state TEXT NOT NULL,                                       -- ready · blocked · sent · dropped (written again) · removed (by the owner)
  why TEXT, tries INTEGER, model TEXT, written_at TEXT, used_at TEXT, for_event INTEGER
);
CREATE INDEX IF NOT EXISTS messages_person ON messages (person_key, step, state);
CREATE TABLE IF NOT EXISTS decisions (key TEXT PRIMARY KEY, since TEXT, set_aside_at TEXT, answered_at TEXT, answer TEXT);
`);
for (const sql of [
  `ALTER TABLE messages ADD COLUMN reason TEXT`, // why this, why now: one sentence for the owner
  `ALTER TABLE messages ADD COLUMN alts TEXT`,   // the other drafts that would do: [{ text, score, reason, pattern, points, facts, uses }]
  `ALTER TABLE messages ADD COLUMN way TEXT`,    // a first message either asks or offers the list: ask | offer. Null when only one was possible
  `ALTER TABLE messages ADD COLUMN folded INTEGER`, // the owner minimized it (1) or opened it (0); null: as it comes
  `ALTER TABLE outreach_events ADD COLUMN suggested TEXT`, // the label the system suggests for a reply: { label, why, by }
]) {
  try { db.exec(sql); } catch { /* there already, or the message desk was never opened */ }
}

const now = () => new Date().toISOString();
const DAY = 86400000;
const parse = (s, d = null) => { try { return JSON.parse(s) ?? d; } catch { return d; } };
const dateOf = (s) => { const d = new Date(`${String(s ?? '').slice(0, 10)}T08:00:00`); return isNaN(d) ? null : d.toISOString(); };
export const DEAL_STEPS = { talking: 'Talking', list_sent: 'List sent', offer_made: 'Offer made' };
export const OUTCOMES = { won: 'Won', lost: 'Lost', later: 'Later' };

// ---------------------------------------------------------------- campaigns
const STEPS = [
  { step: 1, when: 'The same working day they accept', what: 'One thing that is new at their show and one question. Every second one offers the list instead.' },
  { step: 2, when: 'After any reply', what: 'Answer what they said, then offer the list. No call needed.' },
  { step: 3, when: '3 working days without an answer', what: 'One new thing in under 200 characters. The list, if it was not offered yet.' },
  { step: 4, when: '7 days after that', what: 'A last note that lets them go.' },
];
/** the two campaigns that cover what the system worked on before there were campaigns */
export function seed(offer = null) {
  if (db.prepare('SELECT count(*) n FROM campaigns').get().n) return;
  const add = db.prepare(`INSERT INTO campaigns (name, for_whom, audience, offer, goal, steps, tiers, login, state, created_at, started_at) VALUES (?,?,?,?,?,?,?,?, 'running', ?, ?)`);
  tx(db, () => {
    add.run('Focus 50', 'Ourselves', 'The 50 event organisers in NA, Europe and Australia with the strongest need for outbound', offer, '3 to 4 paying clients', JSON.stringify(STEPS), '["focus"]', null, now(), now());
    add.run('Wider market', 'Ourselves', 'Other event organisers we know: the next best after the Focus 50, and a share picked at random to learn from', offer, 'Find companies that belong in Focus', JSON.stringify(STEPS), '["watch","explore"]', null, now(), now());
  });
}
const shape = (c) => c && { ...c, steps: parse(c.steps, []), tiers: parse(c.tiers) };
export const campaigns = () => db.prepare('SELECT * FROM campaigns ORDER BY id').all().map(shape);
export const campaign = (id) => shape(db.prepare('SELECT * FROM campaigns WHERE id = ?').get(id));
/** company -> its campaign. Named in one, or covered by the tier of a running one */
export function membership() {
  const list = campaigns();
  const byId = new Map(list.map((c) => [c.id, c]));
  const named = new Map(db.prepare('SELECT company_key, campaign_id FROM campaign_companies').all().map((r) => [r.company_key, r.campaign_id]));
  const live = list.filter((c) => c.state !== 'ended' && c.state !== 'draft' && c.tiers);
  return (key, tier) => byId.get(named.get(key)) ?? live.find((c) => c.tiers.includes(tier ?? 'explore')) ?? null;
}
const FIELDS = ['name', 'for_whom', 'audience', 'offer', 'goal', 'login'];
/** b: the fields, steps as a list, keys: the companies put in it by name */
export function saveCampaign(b = {}) {
  const name = String(b.name ?? '').trim().slice(0, 120);
  if (!name) return { ok: false, error: 'the campaign needs a name' };
  return tx(db, () => {
    let id = Number(b.id) || null;
    const steps = Array.isArray(b.steps) && b.steps.length ? b.steps.slice(0, 8).map((s, i) => ({ step: i + 1, when: String(s.when ?? '').slice(0, 200), what: String(s.what ?? '').slice(0, 400) })) : STEPS;
    if (id) {
      if (!campaign(id)) return { ok: false, error: 'no such campaign' };
      db.prepare(`UPDATE campaigns SET ${FIELDS.map((f) => `${f} = ?`).join(', ')}, steps = ? WHERE id = ?`).run(...FIELDS.map((f) => (f === 'name' ? name : String(b[f] ?? '').trim().slice(0, 1000) || null)), JSON.stringify(steps), id);
    } else id = Number(db.prepare(`INSERT INTO campaigns (${FIELDS.join(', ')}, steps, state, created_at) VALUES (${FIELDS.map(() => '?').join(',')}, ?, 'draft', ?)`).run(...FIELDS.map((f) => (f === 'name' ? name : String(b[f] ?? '').trim().slice(0, 1000) || null)), JSON.stringify(steps), now()).lastInsertRowid);
    if (Array.isArray(b.keys)) for (const k of b.keys) putIn(String(k), id, 'owner');
    return { ok: true, id };
  });
}
export function putIn(key, id, by = 'owner') {
  db.prepare(`INSERT INTO campaign_companies (company_key, campaign_id, added_at, by) VALUES (?,?,?,?) ON CONFLICT(company_key) DO UPDATE SET campaign_id = excluded.campaign_id, added_at = excluded.added_at, by = excluded.by`).run(key, id, now(), by);
}
export const takeOut = (key) => db.prepare('DELETE FROM campaign_companies WHERE company_key = ?').run(key).changes > 0;
export function setCampaignState(id, state) {
  const c = campaign(id);
  if (!c || !['running', 'paused', 'ended'].includes(state)) return { ok: false, error: 'no such campaign or state' };
  db.prepare('UPDATE campaigns SET state = ?, started_at = CASE WHEN ? = \'running\' THEN coalesce(started_at, ?) ELSE started_at END, ended_at = ? WHERE id = ?').run(state, state, now(), state === 'ended' ? now() : null, id);
  if (state === 'ended') db.prepare('DELETE FROM campaign_companies WHERE campaign_id = ?').run(id); // its companies are free again
  return { ok: true };
}

// ---------------------------------------------------------------- how a company ended
/** company -> { kind, until, why, person_key, at } in force now. A "later" whose date has come is over */
export function ends() {
  const t = now();
  return new Map(db.prepare(`SELECT * FROM company_ends WHERE ended_at IS NULL AND (until IS NULL OR until > ?) ORDER BY id`).all(t).map((r) => [r.company_key, r]));
}
export function endCompany(key, kind, { until = null, why = null, person_key = null, by = 'owner' } = {}) {
  if (!key) return;
  db.prepare('UPDATE company_ends SET ended_at = ? WHERE company_key = ? AND ended_at IS NULL').run(now(), key);
  db.prepare('INSERT INTO company_ends (company_key, kind, until, why, person_key, at, by) VALUES (?,?,?,?,?,?,?)').run(key, kind, until, why, person_key, now(), by);
}
/** the owner takes it up again */
export function reopenCompany(key) {
  const n = db.prepare('UPDATE company_ends SET ended_at = ? WHERE company_key = ? AND ended_at IS NULL').run(now(), key).changes;
  db.prepare(`DELETE FROM outreach_suppress WHERE company_key = ? AND scope = 'company'`).run(key); // the person who asked stays out for good
  return n > 0;
}

// ---------------------------------------------------------------- deals
const withLog = (d) => d && { ...d, log: db.prepare('SELECT * FROM deal_log WHERE deal_id = ? ORDER BY at DESC, id DESC').all(d.id) };
export const openDeals = () => new Map(db.prepare('SELECT * FROM deals WHERE outcome IS NULL ORDER BY id').all().map((d) => [d.company_key, d]));
export const deal = (id) => withLog(db.prepare('SELECT * FROM deals WHERE id = ?').get(id));
export const deals = () => db.prepare('SELECT * FROM deals ORDER BY outcome IS NOT NULL, coalesce(next_on, \'9\'), id DESC').all();
export const logDeal = (id, kind, text = null, ref = null) => db.prepare('INSERT INTO deal_log (deal_id, at, kind, text, ref) VALUES (?,?,?,?,?)').run(id, now(), kind, text, ref);
/** the steps the system plans itself; a step the owner typed is never changed */
const STEP = { nudge: 'Nudge them if it is still quiet', answer: 'Answer them', write: 'Write to them, or send the list', list: 'Ask what they thought of the list' };
/** three working days after we wrote, or today when that has passed */
function quietBy(at) {
  const on = new Date(at);
  for (let left = 3; left > 0;) { on.setDate(on.getDate() + 1); if (on.getDay() % 6) left--; }
  return on < new Date() ? new Date() : on;
}
/** somebody wrote in a conversation that has a deal: its next step follows, unless the owner planned one. on: when to look again */
export function talkMoved(person_key, by, { at = now(), on = null } = {}) {
  const d = db.prepare('SELECT id, step, next_text FROM deals WHERE person_key = ? AND outcome IS NULL').get(person_key);
  if (!d || (d.next_text && !Object.values(STEP).includes(d.next_text))) return;
  if (by === 'us' && d.step === 'list_sent' && d.next_text === STEP.list) return; // they have the list: asking about it stays the next step
  const day = by === 'them' ? new Date() : on ? new Date(on) : quietBy(at);
  db.prepare('UPDATE deals SET next_text = ?, next_on = ? WHERE id = ?').run(by === 'them' ? STEP.answer : STEP.nudge, day.toLocaleDateString('sv-SE'), d.id);
}
/** the spreadsheet went out with a message: the deal stands at "List sent", and four working days later we ask what they thought */
export function listWent(person_key, at = now()) {
  const d = db.prepare('SELECT id, step FROM deals WHERE person_key = ? AND outcome IS NULL').get(person_key);
  if (!d || d.step !== 'talking') return false;
  const on = new Date(at);
  for (let left = 4; left > 0;) { on.setDate(on.getDate() + 1); if (on.getDay() % 6) left--; }
  saveDeal(d.id, { step: 'list_sent', next_text: STEP.list, next_on: on.toLocaleDateString('sv-SE') });
  return true;
}
/** one open deal per company: asked again, it is the same one */
export function openDeal(company_key, person_key, { from = null, login = null, campaign_id = null } = {}) {
  if (!company_key) return { ok: false, error: 'no company is known for this person' };
  return tx(db, () => {
    const cur = db.prepare('SELECT * FROM deals WHERE company_key = ? AND outcome IS NULL').get(company_key);
    if (cur) return { ok: true, id: cur.id, already: true };
    // who spoke last decides the first step: answer them, or wait and nudge
    const last = db.prepare("SELECT kind, coalesce(occurred_at, at) at FROM outreach_events WHERE person_key = ? AND kind IN ('sent', 'answered', 'replied') ORDER BY id DESC LIMIT 1").get(person_key ?? '');
    const ours = last && last.kind !== 'replied';
    const on = ours ? quietBy(last.at) : new Date();
    const id = Number(db.prepare('INSERT INTO deals (company_key, person_key, login, campaign_id, opened_at, opened_from, next_text, next_on) VALUES (?,?,?,?,?,?,?,?)').run(company_key, person_key, login, campaign_id, now(), from, ours ? STEP.nudge : last ? STEP.answer : STEP.write, on.toLocaleDateString('sv-SE')).lastInsertRowid);
    db.prepare('UPDATE company_ends SET ended_at = ? WHERE company_key = ? AND ended_at IS NULL').run(now(), company_key);
    logDeal(id, 'opened', from);
    return { ok: true, id };
  });
}
/** b: step · next_text · next_on · notes · person_key · log { kind, text, ref } */
export function saveDeal(id, b = {}) {
  const d = db.prepare('SELECT * FROM deals WHERE id = ?').get(id);
  if (!d) return { ok: false, error: 'no such deal' };
  return tx(db, () => {
    if (b.step && b.step !== d.step) {
      if (!DEAL_STEPS[b.step]) return { ok: false, error: 'no such step' };
      db.prepare('UPDATE deals SET step = ? WHERE id = ?').run(b.step, id);
      logDeal(id, 'step', DEAL_STEPS[b.step]);
    }
    if (b.next_text !== undefined || b.next_on !== undefined) {
      const text = b.next_text !== undefined ? String(b.next_text ?? '').trim().slice(0, 300) || null : d.next_text;
      const on = b.next_on !== undefined ? String(b.next_on ?? '').slice(0, 10) || null : d.next_on;
      if (on && isNaN(new Date(on))) return { ok: false, error: 'that is not a date' };
      if (text !== d.next_text || on !== d.next_on) {
        db.prepare('UPDATE deals SET next_text = ?, next_on = ? WHERE id = ?').run(text, on, id);
        logDeal(id, 'next', [text, on].filter(Boolean).join(' · ') || 'nothing planned');
      }
    }
    if (b.notes !== undefined) db.prepare('UPDATE deals SET notes = ? WHERE id = ?').run(String(b.notes ?? '').slice(0, 20000), id);
    if (b.log?.text) logDeal(id, String(b.log.kind ?? 'note').slice(0, 20), String(b.log.text).slice(0, 4000), b.log.ref ?? null);
    return { ok: true, deal: deal(id) };
  });
}
/** won · lost · later (until: a date). The company's status follows; later brings it back on that date */
export function closeDeal(id, outcome, { until = null, why = null } = {}) {
  const d = db.prepare('SELECT * FROM deals WHERE id = ?').get(id);
  if (!d) return { ok: false, error: 'no such deal' };
  if (d.outcome) return { ok: false, error: `this deal is ${OUTCOMES[d.outcome].toLowerCase()} already` };
  if (!OUTCOMES[outcome]) return { ok: false, error: 'won, lost or later?' };
  const back = outcome === 'later' ? dateOf(until) : null;
  if (outcome === 'later' && (!back || back <= now())) return { ok: false, error: 'later needs a date after today' };
  return tx(db, () => {
    db.prepare('UPDATE deals SET outcome = ?, outcome_at = ?, outcome_why = ?, next_text = NULL, next_on = NULL WHERE id = ?').run(outcome, now(), why, id);
    logDeal(id, 'closed', `${OUTCOMES[outcome]}${back ? ` until ${back.slice(0, 10)}` : ''}${why ? `: ${why}` : ''}`);
    endCompany(d.company_key, outcome, { until: back, why, person_key: d.person_key });
    // the person's row on the message desk follows, so nothing is offered to them until then
    if (d.person_key) db.prepare(`UPDATE outreach SET stage = ?, stage_at = ?, closed_reason = ?, next_due_at = NULL, reply_open = 0, revisit_at = ? WHERE person_key = ?`).run(outcome === 'won' ? 'client' : 'closed', now(), outcome === 'won' ? null : outcome === 'later' ? 'not now' : 'lost', back, d.person_key);
    return { ok: true };
  });
}
export function reopenDeal(id) {
  const d = db.prepare('SELECT * FROM deals WHERE id = ?').get(id);
  if (!d?.outcome) return { ok: false, error: 'this deal is not closed' };
  if (db.prepare('SELECT 1 FROM deals WHERE company_key = ? AND outcome IS NULL').get(d.company_key)) return { ok: false, error: 'another deal is open with this company' };
  return tx(db, () => {
    db.prepare('UPDATE deals SET outcome = NULL, outcome_at = NULL, outcome_why = NULL WHERE id = ?').run(id);
    reopenCompany(d.company_key);
    if (d.person_key) db.prepare(`UPDATE outreach SET stage = 'replied', stage_at = ?, closed_reason = NULL, revisit_at = NULL WHERE person_key = ?`).run(now(), d.person_key);
    logDeal(id, 'reopened');
    return { ok: true };
  });
}

// ---------------------------------------------------------------- what the owner was asked (Decide)
/** remembers since when a question has been open; set aside after `days` working days. Answered ones are not asked again */
export function decisions(keys, days = 5) {
  const have = new Map(db.prepare('SELECT * FROM decisions').all().map((r) => [r.key, r]));
  const add = db.prepare('INSERT INTO decisions (key, since) VALUES (?, ?)');
  const aside = db.prepare('UPDATE decisions SET set_aside_at = ? WHERE key = ?');
  tx(db, () => {
    for (const k of keys) {
      let r = have.get(k);
      if (!r) {
        add.run(k, now());
        have.set(k, (r = { key: k, since: now(), set_aside_at: null }));
      } else if (!r.set_aside_at && workingDays(r.since) >= days) {
        aside.run(now(), k);
        r.set_aside_at = now();
      }
    }
  });
  return have;
}
/** the questions of one kind that were set aside and never answered, by what they are about */
export const setAside = (kind) => db.prepare('SELECT key FROM decisions WHERE set_aside_at IS NOT NULL AND answered_at IS NULL AND key LIKE ?').all(`${kind}:%`).map((r) => r.key.slice(kind.length + 1));
export function workingDays(from, to = new Date()) {
  let n = 0;
  for (const d = new Date(from); ; ) {
    d.setDate(d.getDate() + 1);
    if (d > to) return n;
    if (d.getDay() % 6) n++;
  }
}
export const bringBack = (key) => db.prepare('UPDATE decisions SET set_aside_at = NULL, since = ? WHERE key = ?').run(now(), key).changes > 0;
export const answered = (key, answer) => db.prepare(`INSERT INTO decisions (key, since, answered_at, answer) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET answered_at = excluded.answered_at, answer = excluded.answer`).run(key, now(), now(), answer);

// ---------------------------------------------------------------- written messages
const msg = (m) => m && { ...m, uses: parse(m.uses, []), facts: parse(m.facts, []), ours: parse(m.ours, []), points: parse(m.points, []), must: parse(m.must, []), alts: parse(m.alts, []) };
/** the newest message written for this person and step in this round, whatever became of it */
export const messageFor = (key, step, cycle = 1) => msg(db.prepare(`SELECT * FROM messages WHERE person_key = ? AND step = ? AND cycle = ? AND kind <> 'reply' AND state IN ('ready', 'blocked') ORDER BY id DESC LIMIT 1`).get(key, step, cycle));
export const replyFor = (eventId) => msg(db.prepare(`SELECT * FROM messages WHERE for_event = ? AND kind = 'reply' AND state IN ('ready', 'blocked') ORDER BY id DESC LIMIT 1`).get(eventId));
export const messagesOf = (key) => db.prepare('SELECT * FROM messages WHERE person_key = ? ORDER BY id DESC').all(key).map(msg);
// ---- a suggestion is the owner's to use or to remove. It goes away in two ways only: it was sent, also with small changes, or
// the owner removed it. When the talk goes on without it (they wrote their own words, or an answer came), it stays beside the chat
const TALK = `SELECT kind FROM outreach_events WHERE person_key = ? AND kind IN ('sent', 'answered', 'replied') AND coalesce(occurred_at, at) > ? ORDER BY id`;
/** who wrote after this suggestion was made, without using it: us · them · null when it is still the next message */
export const overtaken = (m) => { const l = db.prepare(TALK).all(m.person_key, m.written_at); return !l.length ? null : l.some((e) => e.kind === 'replied') ? 'them' : 'us'; };
/** the suggestions for this person that were never sent, newest first, without the one that is the next message (its id) */
export const left = (key, current = null) => db.prepare(`SELECT * FROM messages WHERE person_key = ? AND state = 'ready' AND id <> ? ORDER BY id DESC LIMIT 10`).all(key, current ?? 0).map(msg).map((m) => { const over = overtaken(m); return { ...m, over, folded: m.folded == null ? over === 'them' : !!m.folded }; });
/** fold · unfold · remove · restore */
export function setSuggestion(id, what) {
  const m = db.prepare('SELECT id, state FROM messages WHERE id = ?').get(Number(id));
  if (!m || !['ready', 'blocked', 'removed'].includes(m.state)) return { ok: false, error: 'this suggestion is not there any more' };
  if (what === 'fold' || what === 'unfold') db.prepare('UPDATE messages SET folded = ? WHERE id = ?').run(what === 'fold' ? 1 : 0, m.id);
  else if (what === 'remove') db.prepare(`UPDATE messages SET why = CASE WHEN state = 'blocked' THEN 'blocked: ' || coalesce(why, '') ELSE why END, state = 'removed' WHERE id = ? AND state <> 'removed'`).run(m.id);
  else if (what === 'restore') db.prepare(`UPDATE messages SET state = CASE WHEN why LIKE 'blocked: %' THEN 'blocked' ELSE 'ready' END, why = CASE WHEN why LIKE 'blocked: %' THEN substr(why, 10) ELSE why END WHERE id = ? AND state = 'removed'`).run(m.id);
  else return { ok: false, error: 'what should happen with it?' };
  return { ok: true };
}
/** the owner removed the suggestion for this place in the talk: none is written there by itself again */
export const removedFor = (key, { event = null, step = null, cycle = 1, after = '' }) => !!(event ? db.prepare(`SELECT 1 FROM messages WHERE person_key = ? AND state = 'removed' AND for_event = ? AND written_at > ?`).get(key, event, after) : db.prepare(`SELECT 1 FROM messages WHERE person_key = ? AND state = 'removed' AND step = ? AND cycle = ? AND kind <> 'reply'`).get(key, step, cycle));
/** is this text that suggestion, also with small changes? More than half of the words of both are the same */
export function madeFrom(text, suggestion) {
  const w = (t) => new Set(String(t ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const [a, b] = [w(text), w(suggestion)];
  return a.size > 0 && [...a].filter((x) => b.has(x)).length / new Set([...a, ...b]).size >= 0.55;
}

export function saveMessage(m) {
  return tx(db, () => {
    // the one it takes the place of is kept among the other drafts; one the talk has passed stays what it is
    const before = db.prepare(`SELECT * FROM messages WHERE person_key = ? AND state IN ('ready', 'blocked') AND ${m.for_event ? 'for_event = ?' : 'step = ? AND kind <> \'reply\''} ORDER BY id DESC`).all(m.person_key, m.for_event ?? m.step).filter((x) => !overtaken(x)).map(msg);
    for (const x of before) db.prepare(`UPDATE messages SET state = 'dropped' WHERE id = ?`).run(x.id);
    const last = before.find((x) => x.state === 'ready' && x.text && x.text !== m.text);
    if (last) m = { ...m, alts: [...(m.alts ?? []).slice(0, 3), { text: last.text, score: last.score, reason: `The one before. ${last.reason ?? ''}`.trim(), pattern: last.pattern, points: last.points, facts: last.facts, uses: last.uses }] };
    return Number(db.prepare(`INSERT INTO messages (person_key, company_key, cycle, step, kind, pattern, text, uses, facts, ours, score, points, must, state, why, tries, model, written_at, for_event, reason, alts, way) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      m.person_key, m.company_key ?? null, m.cycle ?? 1, m.step ?? null, m.kind, m.pattern ?? null, m.text ?? null, JSON.stringify(m.uses ?? []), JSON.stringify(m.facts ?? []), JSON.stringify(m.ours ?? []), m.score ?? null, JSON.stringify(m.points ?? []), JSON.stringify(m.must ?? []), m.state, m.why ?? null, m.tries ?? 1, m.model ?? null, now(), m.for_event ?? null, m.reason ?? null, JSON.stringify(m.alts ?? []), m.way ?? null).lastInsertRowid);
  });
}
/** the list for a company has a new length: a message that names the old one no longer fits the file and is written again */
export function dropNaming(company_key, n) {
  const old = db.prepare("SELECT id, person_key, written_at, text FROM messages WHERE company_key = ? AND state = 'ready'").all(company_key).filter((m) => new RegExp(`\\b${Number(n)}\\b`).test(m.text ?? '') && !overtaken(m));
  for (const m of old) db.prepare("UPDATE messages SET state = 'dropped', why = 'the list has changed' WHERE id = ?").run(m.id);
  return old.length;
}
/** does this text offer the list? */
export const offers = (t) => /\b(?:want|send|would you like|shall i|should i|can i)\b[^.?!]{0,40}\b(?:list|it|them|names|those)\b[^.?!]{0,40}\?|\b(?:the|my|this) list\b[^.?!]{0,60}\?|\bshould it go to you\b/i.test(String(t ?? ''));
/** enough people per kind to read the count, and the difference in "wanted the list" that counts as clear */
export const ENOUGH = 30;
const CLEAR = 0.1;
/** the kind that has won, or null while it is open: { best, share } */
export function winner(w = ways()) {
  if (Math.min(w.ask.sent, w.offer.sent) < ENOUGH) return null;
  const d = w.ask.wanted / w.ask.sent - w.offer.wanted / w.offer.sent;
  return Math.abs(d) < CLEAR ? null : { best: d > 0 ? 'ask' : 'offer', share: 0.8 };
}
/** the kind of first message this person gets: the one fewer people had, and once one has won, that one four times out of
 *  five. Asked again, it is the same one */
export function wayFor(person_key) {
  const had = db.prepare("SELECT way FROM messages WHERE person_key = ? AND kind = 'first' AND way IS NOT NULL ORDER BY id DESC LIMIT 1").get(person_key);
  if (had) return had.way;
  const n = Object.fromEntries(db.prepare("SELECT way, count(DISTINCT person_key) n FROM messages WHERE kind = 'first' AND way IS NOT NULL AND state <> 'dropped' GROUP BY way").all().map((r) => [r.way, r.n]));
  const won = winner();
  const ask = n.ask ?? 0;
  const offer = n.offer ?? 0;
  if (won) return (won.best === 'ask' ? ask : offer) <= won.share * (ask + offer + 1) ? won.best : won.best === 'ask' ? 'offer' : 'ask';
  return offer <= ask ? 'offer' : 'ask';
}
/** our first messages that have had a week, or an answer, and what became of them: newest first */
export function outcomes(max = 24) {
  const first = db.prepare("SELECT person_key, min(id) id, text, coalesce(occurred_at, at) at FROM outreach_events e WHERE kind = 'sent' AND text IS NOT NULL AND NOT EXISTS (SELECT 1 FROM outreach_events x WHERE x.person_key = e.person_key AND x.kind IN ('sent', 'replied') AND x.id < e.id) GROUP BY person_key ORDER BY id DESC").all();
  const later = db.prepare("SELECT reply_class, coalesce(occurred_at, at) at FROM outreach_events WHERE person_key = ? AND kind = 'replied' AND id > ? ORDER BY id");
  return first.map((f) => {
    const r = later.all(f.person_key, f.id);
    const days = Math.floor((new Date(r[0]?.at ?? Date.now()) - new Date(f.at)) / 86400000);
    return { text: f.text, answered: r.length > 0, wanted: r.some((x) => x.reply_class === 'interested'), days };
  }).filter((x) => x.answered || x.days >= 7).slice(0, max);
}
/** what each kind of first message brought: sent, answered, wanted the list or a talk */
export function ways() {
  const first = db.prepare("SELECT person_key, min(id) id, text, coalesce(occurred_at, at) at FROM outreach_events e WHERE kind = 'sent' AND text IS NOT NULL AND NOT EXISTS (SELECT 1 FROM outreach_events x WHERE x.person_key = e.person_key AND x.kind IN ('sent', 'replied') AND x.id < e.id) GROUP BY person_key").all();
  const out = { ask: { sent: 0, answered: 0, wanted: 0 }, offer: { sent: 0, answered: 0, wanted: 0 } };
  const later = db.prepare("SELECT reply_class, at FROM outreach_events WHERE person_key = ? AND kind = 'replied' AND id > ?");
  const deal = db.prepare('SELECT 1 FROM deals WHERE person_key = ? AND opened_at >= ?'); // one the owner opened before any answer says nothing about the answer
  for (const f of first) {
    const w = out[offers(f.text) ? 'offer' : 'ask'];
    const r = later.all(f.person_key, f.id);
    w.sent++;
    if (r.length) w.answered++;
    if (r.some((x) => x.reply_class === 'interested') || (r.length && deal.get(f.person_key, r[0].at))) w.wanted++;
  }
  return out;
}
/** the owner prefers one of the other drafts: it takes the place, and the one it replaces stays among them */
export function useOther(id, i) {
  const m = msg(db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(id)));
  const a = m?.alts[i];
  if (!a) return { ok: false, error: 'that draft is not there any more' };
  const back = { text: m.text, score: m.score, reason: m.reason, pattern: m.pattern, points: m.points, facts: m.facts, uses: m.uses };
  db.prepare('UPDATE messages SET text = ?, score = ?, reason = ?, pattern = ?, points = ?, facts = ?, uses = ?, ours = ?, alts = ?, state = ?, why = NULL WHERE id = ?').run(a.text, a.score, a.reason, m.kind === 'reply' ? m.pattern : a.pattern, JSON.stringify(a.points), JSON.stringify(a.facts), JSON.stringify(a.uses), '[]', JSON.stringify(m.alts.map((x, n) => (n === i ? back : x))), 'ready', m.id);
  return { ok: true };
}
export const usedMessage = (id) => db.prepare(`UPDATE messages SET state = 'sent', used_at = ? WHERE id = ?`).run(now(), Number(id));

/** a company's campaign offer, seeded from the owner's words in config/outreach.json the first time */
export async function ready() {
  const o = await fresh('outreach/store.js').then((m) => m.config().offer).catch(() => null);
  seed(o ? [o.what, ...(o.steps ?? []).map((s) => `${s.name}: ${s.text}`)].join('\n') : null);
}
