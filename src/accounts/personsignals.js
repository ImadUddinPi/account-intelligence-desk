// What a person did lately that makes now a good moment to write: a post of their own, words in it that match the signal
// phrases already used for company posts, or a new job. Derived a few times a day from what the posts and profile readers
// already stored (person_posts, person_notes): no browser, no LinkedIn page, no web request (src/control/lanes.js).
//   derive()      read the stores, write person_signals
//   freshest()    Map person_key -> their newest signal, in the shape the desk's "why now" line uses
//   toComment()   posts by target people worth a comment by hand
// Kept apart from the accounts' `signals` table, which feeds the need score.
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { root } from '../settings.js';
import { open } from '../db.js';
const { phraseSignals } = await import('./extract.js' + new URL(import.meta.url).search);

const DAY = 86400000;
const db = open('people.db');
db.exec(`
CREATE TABLE IF NOT EXISTS person_signals (
  person_key TEXT, type TEXT, ref TEXT,   -- person.post · person.new_job · person.<signal type>; ref = the post, or the job
  at TEXT, seen_at TEXT, evidence TEXT, source TEXT, url TEXT, PRIMARY KEY (person_key, type, ref)
);
-- person_notes keeps only the newest value, so this pass remembers what it saw last to notice a change
CREATE TABLE IF NOT EXISTS person_snapshots (person_key TEXT PRIMARY KEY, employer TEXT, title TEXT, seen_at TEXT);
`);

export function config() {
  const d = { postDays: 14, jobDays: 90, everyMinutes: 180 };
  try {
    return { ...d, ...(JSON.parse(readFileSync(path.join(root, 'config', 'accounts.json'), 'utf8')).personSignals ?? {}) };
  } catch {
    return d;
  }
}
const accountsCfg = () => JSON.parse(readFileSync(path.join(root, 'config', 'accounts.json'), 'utf8'));
const has = (table) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table);
const since = (days) => new Date(Date.now() - days * DAY).toISOString();
const flat = (s, n = 220) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
/** "Oct 2026" -> the first of that month; a year alone is too vague to call recent */
function monthOf(s) {
  const m = String(s ?? '').match(/^([A-Za-z]{3})[a-z]*\.?\s+(20\d\d)$/);
  const i = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  return i < 0 ? null : new Date(Date.UTC(Number(m[2]), i, 1)).toISOString();
}

export function derive() {
  const c = config();
  const cfg = accountsCfg();
  const now = new Date().toISOString();
  const put = db.prepare(`INSERT INTO person_signals (person_key, type, ref, at, seen_at, evidence, source, url) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(person_key, type, ref) DO UPDATE SET evidence = excluded.evidence, url = coalesce(excluded.url, url)`);
  let n = 0;
  const add = (...a) => { n += put.run(...a).changes; };
  if (has('person_posts')) {
    // their own posts only: a repost is someone else's words
    for (const p of db.prepare(`SELECT * FROM person_posts WHERE kind = 'post' AND posted_at >= ? AND coalesce(text, '') <> ''`).all(since(c.postDays))) {
      add(p.person_key, 'person.post', p.post_key, p.posted_at, now, flat(p.text), 'their LinkedIn posts', p.url ?? `https://www.linkedin.com/${p.person_key}/recent-activity/all/`);
      for (const s of phraseSignals(p.text, cfg, 'li-posts')) add(p.person_key, `person.${s.type}`, p.post_key, p.posted_at, now, flat(s.evidence), 'their LinkedIn posts', p.url ?? `https://www.linkedin.com/${p.person_key}/recent-activity/all/`);
    }
  }
  if (has('person_notes')) {
    const notes = new Map();
    for (const r of db.prepare(`SELECT person_key, k, v, seen_at FROM person_notes WHERE k IN ('employer', 'title', 'since')`).all()) {
      if (!notes.has(r.person_key)) notes.set(r.person_key, { seen_at: r.seen_at });
      notes.get(r.person_key)[r.k] = r.v;
    }
    const last = db.prepare('SELECT * FROM person_snapshots WHERE person_key = ?');
    const keep = db.prepare(`INSERT INTO person_snapshots (person_key, employer, title, seen_at) VALUES (?,?,?,?)
      ON CONFLICT(person_key) DO UPDATE SET employer = excluded.employer, title = excluded.title, seen_at = excluded.seen_at`);
    for (const [key, x] of notes) {
      const url = `https://www.linkedin.com/${key}/`;
      const job = [x.title, x.employer].filter(Boolean).join(' at ');
      const started = monthOf(x.since);
      if (started && started >= since(c.jobDays)) add(key, 'person.new_job', `${x.employer ?? ''}|${x.title ?? ''}`.toLowerCase(), started, now, `started as ${job} in ${x.since}`, 'their profile', url);
      const was = last.get(key);
      if (was && ((was.employer && x.employer && was.employer !== x.employer) || (was.title && x.title && was.title !== x.title)))
        add(key, 'person.new_job', `${x.employer ?? ''}|${x.title ?? ''}`.toLowerCase(), x.seen_at, now, `now ${job}; was ${[was.title, was.employer].filter(Boolean).join(' at ')}`, 'their profile', url);
      if (!was || was.employer !== x.employer || was.title !== x.title) keep.run(key, x.employer ?? null, x.title ?? null, x.seen_at);
    }
  }
  return { signals: n, people: db.prepare('SELECT count(DISTINCT person_key) n FROM person_signals WHERE at >= ?').get(since(c.postDays)).n };
}

/** newest signal per person that is still fresh: posts for postDays, a new job for jobDays */
export function freshest() {
  const c = config();
  const out = new Map();
  for (const r of db.prepare(`SELECT * FROM person_signals WHERE at >= ? OR (type = 'person.new_job' AND at >= ?) ORDER BY at DESC, (type = 'person.post')`).all(since(c.postDays), since(c.jobDays))) {
    if (out.has(r.person_key)) continue; // the same post: the phrase match comes before the plain "they posted"
    out.set(r.person_key, { type: r.type, at: r.at, text: r.type === 'person.new_job' ? r.evidence : `they posted: “${r.evidence.slice(0, 150)}”`, url: r.url, age_days: Math.max(0, Math.round((Date.now() - new Date(r.at).getTime()) / DAY)), person: true });
  }
  return out;
}

/** up to max fresh posts by people at target accounts, one per person, newest first. Never anyone who must not be contacted */
export function toComment({ max = 5, blocked = () => false, blockedCompany = () => false } = {}) {
  if (!has('person_posts')) return [];
  const done = new Set(db.prepare(`SELECT signal_ref FROM outreach_events WHERE kind = 'comment_done'`).all().map((r) => r.signal_ref));
  const out = [];
  const seen = new Set();
  for (const p of db.prepare(`SELECT pp.*, pe.name, pe.headline, r.company_key FROM person_posts pp LEFT JOIN people pe USING (person_key) LEFT JOIN person_post_runs r USING (person_key)
      WHERE pp.kind = 'post' AND pp.posted_at >= ? AND coalesce(pp.text, '') <> '' ORDER BY pp.posted_at DESC`).all(since(config().postDays))) {
    if (out.length >= max) break;
    if (seen.has(p.person_key) || done.has(p.post_key) || blocked(p.person_key) || blockedCompany(p.company_key)) continue;
    seen.add(p.person_key);
    out.push({ key: p.person_key, post_key: p.post_key, name: p.name ?? p.person_key, headline: p.headline ?? '', text: flat(p.text, 260), at: p.posted_at, url: p.url ?? `https://www.linkedin.com/${p.person_key}/recent-activity/all/`, age_days: Math.round((Date.now() - new Date(p.posted_at).getTime()) / DAY) });
  }
  return out;
}
