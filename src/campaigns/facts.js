// Everything a message to one person may rest on, each fact with where and when it was read. The writer gets this and
// nothing else; the marker checks every statement against it; the page shows it on hover. No browser, no web request.
//   factsFor(row, ctx) -> { person, company, facts: [{ id, kind, says, evidence, source, verified_at, expires_on }], list, colleagues, recent }
// Kinds: the claims in data/copy/<slug>.json that were found on their page and still hold; companies on the finished list
// (data/assets/<slug>.gap.json) as "X is listed at Y"; what the person and the company said or did lately.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const { claimState } = await fresh('outreach/rules.js');
const { readCopy, slugOf } = await fresh('outreach/copyfile.js');
const { firstName, shortCompany } = await fresh('outreach/drafts.js');
const { of: ownOf } = await fresh('campaigns/own.js');
const DAY = 86400000;
const day = (s) => String(s ?? '').slice(0, 10);
const plus = (d, n) => new Date(new Date(`${day(d)}T12:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);
const flat = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
// page furniture and buttons: no reason to write to anyone
// ... and never that a sponsor has left them
const NOISE = ['change.page', 'change.sponsor_removed', 'change.team', 'urgency.selling', 'urgency.delegates'];
const { saying } = await fresh('accounts/quote.js');
const { thread } = await fresh('campaigns/thread.js');
const NORTH_AMERICA = /\b(united states|usa|u\.s\.|canada|ontario|toronto|vancouver|new york|california|texas|florida|illinois|chicago|las vegas|nevada|massachusetts|georgia|colorado|washington|alberta|quebec|british columbia|, (?:[A-Z]{2}))\b/;

const FRESH_DAYS = 45; // the reasons in a sample go stale: after this it is built again before it is sent
/** the sample for a company (src/campaigns/sample.js), or null */
export function sampleOf(key) {
  const s = key ? readJson(path.join(root, 'data', 'assets', `${slugOf(key)}.sample.json`)) : null;
  return s && { ...s, old: Date.now() - new Date(s.built_at).getTime() > FRESH_DAYS * DAY };
}
/** the spreadsheet for a company as a person should see it: { key, name, n, old }, or null. own: it is a file of the owner's (own.js) */
export function fileOf(key) {
  const o = ownOf(key);
  if (o) return { key, n: o.n, old: false, name: o.name, own: { at: o.added_at, went: o.went_at, sheets: o.sheets.length, hidden: o.hidden } };
  const s = sampleOf(key);
  return s && { key, n: s.n, old: s.old, name: `${s.n} companies for ${s.show}`.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) + '.xlsx' };
}
/** the finished list for a company, or null */
export function listOf(key) {
  const g = key ? readJson(path.join(root, 'data', 'assets', `${slugOf(key)}.gap.json`)) : null;
  if (!g) return null;
  const on = (g.candidates ?? []).filter((c) => c.verdict === 'on the list' && c.seen_at?.[0]);
  // their pages count as read only when companies could be read on them: a page of logos without names proves nothing
  const own = g.own_checked ?? {};
  const named = (own.companies_read ?? 0) + (own.held_from_research ?? 0) + (own.seen_by_eye?.length ?? 0);
  return { n: on.length, rivals: g.rivals ?? [], built_at: g.built_at, own_read: !g.own_unknown && (own.pages?.length ?? 0) > 0 && named >= 5, own_pages: g.own_checked?.pages ?? [], companies: on, slug: slugOf(key), exists: existsSync(path.join(root, 'data', 'assets', `${slugOf(key)}.gap.md`)) };
}

export async function factsFor(row, { db, rs = null } = {}) {
  rs ??= await fresh('accounts/research.js');
  const key = row.account?.key ?? row.person.company_key;
  const today = day(new Date().toISOString());
  const copy = readCopy(slugOf(key ?? ''));
  const v3 = copy?.version === 3 ? copy : null;
  const facts = [];
  const add = (f) => facts.push({ verified_by: 'fetch', ...f, evidence: f.evidence ? flat(f.evidence, 400) : null });
  // news first: what happened lately is the reason to write now
  for (const c of [...(v3?.claims ?? [])].sort((a, b) => (b.kind === 'news') - (a.kind === 'news'))) if (claimState(c, today) === 'ok') add({ id: c.id, kind: c.kind, says: `${c.says}${c.on && !c.says.includes(String(c.on).slice(0, 4)) ? ` (${c.on})` : ''}`, evidence: c.evidence, source: c.source, verified_at: c.verified_at, verified_by: c.verified_by, expires_on: c.expires_on });
  const list = listOf(key);
  const sample = sampleOf(key);
  if (list) {
    const had = new Set(db.prepare(`SELECT facts FROM messages WHERE company_key = ? AND state = 'sent'`).all(key).flatMap((m) => JSON.parse(m.facts ?? '[]').map((f) => f.says)));
    list.companies.slice(0, 24).map((c) => ({ kind: 'name_at_event', says: `${c.name} is listed at ${c.seen_at[0].rival}`, evidence: c.seen_at[0].evidence, source: c.seen_at[0].url, verified_at: day(list.built_at), expires_on: plus(list.built_at, 90) }))
      .filter((f) => f.expires_on >= today && !had.has(f.says)).slice(0, 14).forEach((f, i) => add({ id: `g${i + 1}`, ...f }));
    if (list.own_read && !sample?.own_check) add({ id: 'own', kind: 'checked', says: `Their own exhibitor and sponsor pages were read on ${day(list.built_at)}, and none of the companies on the list were found there`, evidence: null, source: list.own_pages[0], verified_at: day(list.built_at), expires_on: plus(list.built_at, 90) });
    // one number at a time: where the finished list stands, the plain one it grew from is not mentioned
    if (list.n && !(sample && !sample.old)) add({ id: 'list', kind: 'list', says: `We have built a list of ${list.n} companies seen at ${list.rivals.join(' and ')}, each with the page it was seen on`, evidence: null, source: list.companies[0].seen_at[0].url, verified_at: day(list.built_at), expires_on: plus(list.built_at, 90) });
  }
  if (sample && !sample.old) {
    const named = [...sample.top, ...sample.rest].filter((c) => c.contact).length;
    const told = new Set(db.prepare(`SELECT facts FROM messages WHERE company_key = ? AND state = 'sent'`).all(key).flatMap((m) => JSON.parse(m.facts ?? '[]').map((f) => f.says)));
    [...sample.top, ...sample.rest.filter((c) => c.reason)].map((c) => ({ kind: 'reason_now', says: `${c.name}${c.sells ? ` (${c.sells})` : ''}: ${c.reason.says}${c.seen_at[0] ? ` It is listed at ${c.seen_at[0].at}.` : ''}`, evidence: c.reason.evidence, source: c.reason.url, verified_at: day(sample.built_at), expires_on: plus(sample.built_at, FRESH_DAYS) }))
      .filter((f) => !told.has(f.says)).slice(0, 8).forEach((f, i) => add({ id: `t${i + 1}`, ...f }));
    // their own pages, read again when the list was finished: { page, read_at, companies }
    if (sample.own_check) add({ id: 'own', kind: 'checked', says: `Their own exhibitor and sponsor pages were read on ${day(sample.own_check.read_at)} (${sample.own_check.companies} names), and none of the companies on the list were found there`, evidence: null, source: sample.own_check.page, verified_at: day(sample.own_check.read_at), expires_on: plus(sample.own_check.read_at, 60) });
    add({ id: 'sample', kind: 'list', says: `The list for ${sample.show} is ready: ${sample.n} companies, the first ${sample.top.length} with the reason to ring them now, who usually decides and the first line to send. Those are ${sample.top.map((c) => c.name).join(', ')}${named ? `. ${named === sample.n ? 'Every company' : `${named} of them`} has the person to write to, with their job and LinkedIn page` : ''}`, evidence: null, source: sample.top[0]?.reason.url ?? null, verified_at: day(sample.built_at), expires_on: plus(sample.built_at, FRESH_DAYS) });
  }
  const page = row.person.company_url ?? null;
  let n = 0;
  if (row.signal) add({ id: `s${++n}`, kind: 'person', says: `${row.signal.text} (${day(row.signal.at)})`, evidence: null, source: row.signal.url, verified_at: day(row.signal.at), expires_on: plus(row.signal.at, 21) });
  try {
    for (const p of db.prepare(`SELECT text, posted_at, url FROM person_posts WHERE person_key = ? AND kind = 'post' AND posted_at >= ? AND coalesce(text, '') <> '' ORDER BY posted_at DESC LIMIT 2`).all(row.key, new Date(Date.now() - 45 * DAY).toISOString()))
      add({ id: `s${++n}`, kind: 'person', says: `On ${day(p.posted_at)} they posted: "${flat(p.text, 500)}"`, evidence: null, source: p.url ?? `https://www.linkedin.com/${row.key}/recent-activity/all/`, verified_at: day(p.posted_at), expires_on: plus(p.posted_at, 45) });
  } catch { /* no posts read yet */ }
  if (key) {
    // a role in sales they are filling right now: the best reason there is, so it comes before the rest
    for (const j of rs.db.prepare('SELECT * FROM jobs WHERE company_key = ? AND seen_at >= ? ORDER BY seen_at DESC').all(key, new Date(Date.now() - 45 * DAY).toISOString())) if (/sponsor|exhibit|\bsales\b|commercial|partnership|business development/i.test(j.title ?? '') && !/customer|graduate intern/i.test(j.title) && n < 5)
      add({ id: `s${++n}`, kind: 'hiring', says: `They are hiring: ${flat(j.title, 120)}${j.posted ? ` (posted ${j.posted}, seen ${day(j.seen_at)})` : ''}`, evidence: null, source: page ? `${page.replace(/\/$/, '')}/jobs/` : null, verified_at: day(j.seen_at), expires_on: plus(j.seen_at, 45) });
    const seen = new Set();
    const sig = rs.db.prepare(`SELECT type, at, evidence, url, source, weight FROM signals WHERE company_key = ? AND at >= ? AND type NOT IN (${NOISE.map(() => '?').join(',')}) AND type NOT LIKE 'hiring.%' ORDER BY weight DESC, at DESC LIMIT 20`).all(key, new Date(Date.now() - 60 * DAY).toISOString(), ...NOISE);
    for (const s of sig) {
      const words = /^change\./.test(s.type) ? saying(s.type, s.evidence, 240) : flat(s.evidence, 260);
      if (/^change\.sponsor/.test(s.type) && /speaker|agenda|programme|team|about|news|blog/i.test(String(s.evidence).slice(0, 60))) continue;
      if (n >= 9 || words.length < 18 || seen.has(words.slice(0, 40))) continue;
      seen.add(words.slice(0, 40));
      add({ id: `s${++n}`, kind: 'company', says: s.type === 'change.sponsor_added' ? `${words} (first seen ${day(s.at)})` : `${s.source === 'li-posts' ? 'The company posted' : /^news|search|brave/.test(`${s.type} ${s.source}`) ? 'News' : 'Their page said'} on ${day(s.at)}: "${words}"`, evidence: null, source: s.url ?? page, verified_at: day(s.at), expires_on: plus(s.at, 60) });
    }
  }
  const t0 = db.prepare('SELECT accepted_at FROM connect_queue WHERE person_key = ?').get(row.key)?.accepted_at;
  const accepted = t0 ? Math.max(0, Math.floor((Date.now() - new Date(t0).getTime()) / DAY)) : null;
  const event = v3?.event ?? row.account?.next_event ?? null;
  const texts = (sql, ...a) => db.prepare(sql).all(...a).map((r) => r.text).filter(Boolean);
  return {
    person: { key: row.key, name: row.person.name, first: firstName(row.person.name), title: flat(row.person.title || row.person.headline, 160), headline: flat(row.person.headline, 220), role: row.role, location: row.person.location ?? null, accepted_days_ago: accepted },
    company: { key, name: shortCompany(row.account?.name ?? row.person.company), event: String(event?.name ?? '').replace(/\s*\b20\d\d\b/g, '').trim() || null, event_on: event?.starts_on ?? null, city: event?.city ?? null, home: row.account?.hq ?? null, size: row.account?.size ?? null, they_say: NORTH_AMERICA.test(`${event?.city ?? ''} ${row.account?.hq ?? ''}`) ? 'booths, organizer' : 'stands, organiser', notes: v3?.notes ?? [] },
    event: event?.starts_on ? event : null, moment_ok: !!v3?.moment_ok,
    facts: facts.filter((f) => !f.expires_on || f.expires_on >= today),
    sample: sample && !sample.old ? { n: sample.n, show: sample.show, top: sample.top.map((c) => c.name), lines: sample.top.map((c) => ({ company: c.name, decides: c.ask_for, first_line: c.first_line })), built_at: sample.built_at } : null,
    list: list && { n: list.n, rivals: list.rivals, built_at: list.built_at, own_read: list.own_read || !!sample?.own_check, slug: list.slug, exists: list.exists },
    sent: texts(`SELECT text FROM outreach_events WHERE person_key = ? AND kind IN ('sent', 'answered') ORDER BY id`, row.key),
    thread: thread(db.prepare(`SELECT id, kind, text, at, occurred_at, occurred_precision FROM outreach_events WHERE person_key = ? AND kind IN ('sent', 'answered', 'replied') ORDER BY id`).all(row.key)).map((m) => ({ by: m.by, at: day(m.at), text: m.text })),
    colleagues: key ? texts(`SELECT text FROM outreach_events WHERE kind = 'sent' AND account_key = ? AND person_key <> ? ORDER BY id DESC LIMIT 5`, key, row.key) : [],
    recent: [...texts(`SELECT text FROM messages WHERE person_key <> ? AND kind = 'first' AND state IN ('ready', 'sent') ORDER BY id DESC LIMIT 8`, row.key), ...texts(`SELECT text FROM outreach_events WHERE person_key <> ? AND kind = 'sent' ORDER BY id DESC LIMIT 6`, row.key)].slice(0, 10),
  };
}
