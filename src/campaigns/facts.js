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
const DAY = 86400000;
const day = (s) => String(s ?? '').slice(0, 10);
const plus = (d, n) => new Date(new Date(`${day(d)}T12:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);
const flat = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
// page furniture and buttons: no reason to write to anyone
const NOISE = ['change.page', 'urgency.selling', 'urgency.delegates'];

/** the finished list for a company, or null */
export function listOf(key) {
  const g = key ? readJson(path.join(root, 'data', 'assets', `${slugOf(key)}.gap.json`)) : null;
  if (!g) return null;
  const on = (g.candidates ?? []).filter((c) => c.verdict === 'on the list' && c.seen_at?.[0]);
  return { n: on.length, rivals: g.rivals ?? [], built_at: g.built_at, own_read: !g.own_unknown && (g.own_checked?.pages?.length ?? 0) > 0, own_pages: g.own_checked?.pages ?? [], companies: on, slug: slugOf(key), exists: existsSync(path.join(root, 'data', 'assets', `${slugOf(key)}.gap.md`)) };
}

export async function factsFor(row, { db, rs = null } = {}) {
  rs ??= await fresh('accounts/research.js');
  const key = row.account?.key ?? row.person.company_key;
  const today = day(new Date().toISOString());
  const copy = readCopy(slugOf(key ?? ''));
  const v3 = copy?.version === 3 ? copy : null;
  const facts = [];
  const add = (f) => facts.push({ verified_by: 'fetch', ...f, evidence: f.evidence ? flat(f.evidence, 400) : null });
  for (const c of v3?.claims ?? []) if (claimState(c, today) === 'ok') add({ id: c.id, kind: c.kind, says: c.says, evidence: c.evidence, source: c.source, verified_at: c.verified_at, verified_by: c.verified_by, expires_on: c.expires_on });
  const list = listOf(key);
  if (list) {
    const had = new Set(db.prepare(`SELECT facts FROM messages WHERE company_key = ? AND state = 'sent'`).all(key).flatMap((m) => JSON.parse(m.facts ?? '[]').map((f) => f.says)));
    list.companies.slice(0, 24).map((c) => ({ kind: 'name_at_event', says: `${c.name} is listed at ${c.seen_at[0].rival}`, evidence: c.seen_at[0].evidence, source: c.seen_at[0].url, verified_at: day(list.built_at), expires_on: plus(list.built_at, 90) }))
      .filter((f) => f.expires_on >= today && !had.has(f.says)).slice(0, 14).forEach((f, i) => add({ id: `g${i + 1}`, ...f }));
    if (list.own_read) add({ id: 'own', kind: 'checked', says: `Their own exhibitor and sponsor pages were read on ${day(list.built_at)}, and none of the companies on the list were found there`, evidence: null, source: list.own_pages[0], verified_at: day(list.built_at), expires_on: plus(list.built_at, 90) });
    if (list.n) add({ id: 'list', kind: 'list', says: `We have built a list of ${list.n} companies seen at ${list.rivals.join(' and ')}, each with the page it was seen on`, evidence: null, source: list.companies[0].seen_at[0].url, verified_at: day(list.built_at), expires_on: plus(list.built_at, 90) });
  }
  const page = row.person.company_url ?? null;
  let n = 0;
  if (row.signal) add({ id: `s${++n}`, kind: 'person', says: `${row.signal.text} (${day(row.signal.at)})`, evidence: null, source: row.signal.url, verified_at: day(row.signal.at), expires_on: plus(row.signal.at, 21) });
  try {
    for (const p of db.prepare(`SELECT text, posted_at, url FROM person_posts WHERE person_key = ? AND kind = 'post' AND posted_at >= ? AND coalesce(text, '') <> '' ORDER BY posted_at DESC LIMIT 2`).all(row.key, new Date(Date.now() - 45 * DAY).toISOString()))
      add({ id: `s${++n}`, kind: 'person', says: `On ${day(p.posted_at)} they posted: "${flat(p.text, 500)}"`, evidence: null, source: p.url ?? `https://www.linkedin.com/${row.key}/recent-activity/all/`, verified_at: day(p.posted_at), expires_on: plus(p.posted_at, 45) });
  } catch { /* no posts read yet */ }
  if (key) {
    const seen = new Set();
    const sig = rs.db.prepare(`SELECT type, at, evidence, url, source, weight FROM signals WHERE company_key = ? AND at >= ? AND type NOT IN (${NOISE.map(() => '?').join(',')}) ORDER BY weight DESC, at DESC LIMIT 20`).all(key, new Date(Date.now() - 60 * DAY).toISOString(), ...NOISE);
    for (const s of sig) {
      const words = flat(s.evidence, 260);
      if (n >= 7 || words.length < 18 || seen.has(words.slice(0, 40))) continue;
      seen.add(words.slice(0, 40));
      add({ id: `s${++n}`, kind: 'company', says: `${s.source === 'li-posts' ? 'The company posted' : 'Read'} on ${day(s.at)}: "${words}"`, evidence: null, source: s.url ?? page, verified_at: day(s.at), expires_on: plus(s.at, 60) });
    }
    for (const j of rs.db.prepare('SELECT * FROM jobs WHERE company_key = ?').all(key)) if (/sponsor|exhibit|sales|commercial|partnership|business development/i.test(j.title ?? '') && n < 9)
      add({ id: `s${++n}`, kind: 'hiring', says: `They have an open role: ${flat(j.title, 120)}`, evidence: null, source: j.url ?? page, verified_at: day(j.seen_at ?? j.at), expires_on: plus(j.seen_at ?? j.at ?? today, 45) });
  }
  const event = v3?.event ?? row.account?.next_event ?? null;
  const texts = (sql, ...a) => db.prepare(sql).all(...a).map((r) => r.text).filter(Boolean);
  return {
    person: { key: row.key, name: row.person.name, first: firstName(row.person.name), title: flat(row.person.title || row.person.headline, 160), role: row.role, location: row.person.location ?? null },
    company: { key, name: shortCompany(row.account?.name ?? row.person.company), event: String(event?.name ?? '').replace(/\s*\b20\d\d\b/g, '').trim() || null, event_on: event?.starts_on ?? null, city: event?.city ?? null, home: row.person.location ?? null, notes: v3?.notes ?? [] },
    event: event?.starts_on ? event : null, moment_ok: !!v3?.moment_ok,
    facts: facts.filter((f) => !f.expires_on || f.expires_on >= today),
    list: list && { n: list.n, rivals: list.rivals, built_at: list.built_at, own_read: list.own_read, slug: list.slug, exists: list.exists },
    sent: texts(`SELECT text FROM outreach_events WHERE person_key = ? AND kind = 'sent' ORDER BY id`, row.key),
    colleagues: key ? texts(`SELECT text FROM outreach_events WHERE kind = 'sent' AND account_key = ? AND person_key <> ? ORDER BY id DESC LIMIT 5`, key, row.key) : [],
    recent: [...texts(`SELECT text FROM messages WHERE person_key <> ? AND kind = 'first' AND state IN ('ready', 'sent') ORDER BY id DESC LIMIT 8`, row.key), ...texts(`SELECT text FROM outreach_events WHERE person_key <> ? AND kind = 'sent' ORDER BY id DESC LIMIT 6`, row.key)].slice(0, 10),
  };
}
