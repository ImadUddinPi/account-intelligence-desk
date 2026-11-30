// SQLite store for LinkedIn posts collected by src/tasks/search-posts.js (data/posts.db).
// A post is keyed by sha1(author_url + first 300 chars of text), since post ids are not in the page.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, renameSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from './settings.js';

mkdirSync(path.join(root, 'data'), { recursive: true });
export const db = new DatabaseSync(path.join(root, 'data', 'posts.db'));
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS posts (
  post_key TEXT PRIMARY KEY,
  author TEXT, author_url TEXT, headline TEXT,
  age_text TEXT, posted_at_approx TEXT,
  text TEXT, has_metrics INTEGER, metrics TEXT,
  reactions INTEGER, comments INTEGER, reposts INTEGER,
  link TEXT,
  first_query TEXT, first_seen TEXT, last_seen TEXT, times_seen INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS post_hits (post_key TEXT, query TEXT, run_id TEXT, seen_at TEXT, PRIMARY KEY (post_key, query, run_id));
CREATE TABLE IF NOT EXISTS post_queries (query TEXT, run_id TEXT, at TEXT, read INTEGER, skipped INTEGER, error TEXT, PRIMARY KEY (query, run_id));
`);

try {
  db.exec('ALTER TABLE posts ADD COLUMN note TEXT');
} catch {} // already there
try {
  db.exec('ALTER TABLE posts ADD COLUMN source TEXT');
} catch {}

/** A post saved by hand from the browser (Tampermonkey). Same store as the automated search, plus a note
 *  and a readable Markdown copy in data/saved-posts/. */
export function saveManual(p) {
  const runId = 'tm' + new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const st = savePost(p, 'manual', runId);
  if (p.link) setLink(st.key, p.link);
  db.prepare("UPDATE posts SET note = coalesce(?, note), source = coalesce(source, 'tampermonkey') WHERE post_key = ?").run(p.note || null, st.key);
  const dir = path.join(root, 'data', 'saved-posts');
  mkdirSync(dir, { recursive: true });
  const slug = (p.author ?? 'unknown').normalize('NFKD').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'post';
  const file = path.join(dir, `${new Date().toISOString().slice(0, 10)}_${slug}_${st.key}.md`);
  writeFileSync(file, toMarkdown({ ...p, post_key: st.key }));
  return { ...st, file };
}

export function toMarkdown(p) {
  const meta = [
    `**Author:** ${p.author ?? '?'}${p.author_url ? ` (${p.author_url})` : ''}`,
    p.headline ? `**Headline:** ${p.headline}` : null,
    `**Posted:** ${p.age ?? p.age_text ?? '?'} before ${(p.saved_at ?? new Date().toISOString()).slice(0, 16).replace('T', ' ')}`,
    `**Engagement:** ${p.reactions ?? 0} reactions · ${p.comments ?? 0} comments · ${p.reposts ?? 0} reposts`,
    p.link ? `**Link:** ${p.link}` : null,
    p.note ? `**Note:** ${p.note}` : null,
    metricsIn(p.text).length ? `**Numbers:** ${metricsIn(p.text).join(' · ')}` : null,
  ].filter(Boolean);
  return `# ${p.author ?? 'LinkedIn post'}\n\n${meta.join('  \n')}\n\n---\n\n${p.text ?? ''}\n`;
}

export function logQuery(r, runId) {
  db.prepare('INSERT OR REPLACE INTO post_queries (query, run_id, at, read, skipped, error) VALUES (?,?,?,?,?,?)').run(r.name, runId, new Date().toISOString(), r.read ?? 0, r.skipped ?? 0, r.error ?? null);
}
/** Query names that have completed at least once without error. */
export function doneQueries() {
  return new Set(db.prepare('SELECT DISTINCT query FROM post_queries WHERE error IS NULL').all().map((x) => x.query));
}

function cvAreas() {
  try {
    const cfg = JSON.parse(readFileSync(path.join(root, 'config', 'post-searches.json'), 'utf8'));
    return new Map(cfg.queries.map((q) => [q.name, q.cv_area ?? q.category ?? '']));
  } catch {
    return new Map();
  }
}

export const keyOf = (p) => createHash('sha1').update(`${p.author_url ?? p.author ?? ''}|${(p.text ?? '').slice(0, 300)}`).digest('hex').slice(0, 16);

// Numbers that look like results: percentages, money, multipliers, counts next to outcome words.
const METRIC_RE = /(\d[\d,]*(?:\.\d+)?\s?%|[$£€]\s?\d[\d,]*(?:\.\d+)?\s?[kmb]?\b|\b\d[\d,]*(?:\.\d+)?\s?x\b|\b\d[\d,]*(?:\.\d+)?\s?[km]?\+?\s*(meetings?|replies|positive|leads?|accounts?|contacts?|records?|credits?|hours?|hrs|emails?|prospects?|calls?|deals?|opportunities|opps|pipeline|rows|workflows?|executions?|domains?|inboxes|clients?|signals?|companies)\b)/gi;
// Topic gate: posts outside GTM / outbound / RevOps automation are skimmed and not opened or linked.
export const TOPIC_RE = /\b(clay|gtm|go[- ]to[- ]market|outbound|cold (email|outreach)|sdr|bdr|revops|rev ops|n8n|make\.com|zapier|hubspot|salesforce|crm|enrich|instantly|smartlead|lemlist|apollo|reply rate|meetings? booked|pipeline|lead gen|deliverability|icp)\b/i;
export const onTopic = (text) => TOPIC_RE.test(text ?? '');
export function metricsIn(text) {
  return [...new Set((text ?? '').match(METRIC_RE) ?? [])].slice(0, 40);
}

export function postedAt(age, seenIso) {
  const m = (age ?? '').match(/^(\d+)\s*(m|h|d|w|mo|yr)\b/);
  if (!m) return null;
  const ms = { m: 60e3, h: 3600e3, d: 86400e3, w: 604800e3, mo: 2629800e3, yr: 31557600e3 }[m[2]];
  return new Date(new Date(seenIso).getTime() - Number(m[1]) * ms).toISOString();
}

/** Insert or refresh a post; returns { isNew, needsLink }. */
export function savePost(p, query, runId) {
  const now = new Date().toISOString();
  const key = keyOf(p);
  const metrics = metricsIn(p.text);
  const old = db.prepare('SELECT post_key, link, length(text) AS n FROM posts WHERE post_key = ?').get(key);
  if (!old) {
    db.prepare(`INSERT INTO posts (post_key, author, author_url, headline, age_text, posted_at_approx, text, has_metrics, metrics, reactions, comments, reposts, link, first_query, first_seen, last_seen)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      key, p.author ?? null, p.author_url ?? null, p.headline ?? null, p.age ?? null, postedAt(p.age, now),
      p.text ?? null, metrics.length ? 1 : 0, JSON.stringify(metrics), p.reactions ?? null, p.comments ?? null, p.reposts ?? null,
      p.link ?? null, query, now, now);
  } else {
    db.prepare(`UPDATE posts SET last_seen = ?, times_seen = times_seen + 1, reactions = coalesce(?, reactions), comments = coalesce(?, comments), reposts = coalesce(?, reposts),
      text = CASE WHEN length(?) > coalesce(length(text), 0) THEN ? ELSE text END,
      has_metrics = CASE WHEN length(?) > coalesce(length(text), 0) THEN ? ELSE has_metrics END,
      metrics = CASE WHEN length(?) > coalesce(length(text), 0) THEN ? ELSE metrics END,
      link = coalesce(link, ?) WHERE post_key = ?`).run(
      now, p.reactions ?? null, p.comments ?? null, p.reposts ?? null,
      p.text ?? '', p.text ?? '', p.text ?? '', metrics.length ? 1 : 0, p.text ?? '', JSON.stringify(metrics), p.link ?? null, key);
  }
  db.prepare('INSERT OR IGNORE INTO post_hits (post_key, query, run_id, seen_at) VALUES (?,?,?,?)').run(key, query, runId, now);
  return { key, isNew: !old, hasLink: !!(old?.link || p.link), metrics };
}

export function setLink(key, link) {
  db.prepare('UPDATE posts SET link = ? WHERE post_key = ? AND link IS NULL').run(link, key);
}

export function allPosts() {
  const q = new Map();
  for (const r of db.prepare('SELECT post_key, GROUP_CONCAT(DISTINCT query) AS q FROM post_hits GROUP BY post_key').all()) q.set(r.post_key, r.q.split(','));
  const areas = cvAreas();
  return db
    .prepare('SELECT * FROM posts ORDER BY has_metrics DESC, reactions DESC')
    .all()
    .map((p) => {
      const queries = q.get(p.post_key) ?? [];
      return { ...p, on_topic: onTopic(p.text) ? 1 : 0, metrics: metricsIn(p.text), queries, cv_areas: [...new Set(queries.map((n) => areas.get(n)).filter(Boolean))] };
    })
    .sort((a, b) => b.on_topic - a.on_topic);
}

/** data/posts.json (atomic) + data/posts.csv */
export function exportPosts() {
  const posts = allPosts();
  const file = path.join(root, 'data', 'posts.json');
  writeFileSync(file + '.tmp', JSON.stringify({ generated_at: new Date().toISOString(), count: posts.length, on_topic: posts.filter((p) => p.on_topic).length, with_metrics: posts.filter((p) => p.has_metrics).length, posts }, null, 2));
  renameSync(file + '.tmp', file);
  const cols = ['post_key', 'on_topic', 'author', 'author_url', 'headline', 'age_text', 'posted_at_approx', 'reactions', 'comments', 'reposts', 'link', 'source', 'note', 'cv_areas', 'queries', 'metrics', 'text'];
  const cell = (v) => (v == null || v === '' ? '' : `"${String(Array.isArray(v) ? v.join('; ') : v).replace(/"/g, '""')}"`);
  writeFileSync(path.join(root, 'data', 'posts.csv'), '﻿' + [cols.join(','), ...posts.map((p) => cols.map((c) => cell(p[c])).join(','))].join('\r\n') + '\r\n');
  return { file, count: posts.length };
}
