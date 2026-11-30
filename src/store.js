// Job store: SQLite at data/jobs.db (Node's built-in node:sqlite, no dependency).
// Identity = LinkedIn's numeric job id. A job is stored once; every later appearance only adds a sighting.
// Reposts (same company + identical description under a new id) are linked via duplicate_of.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { root } from './settings.js';

mkdirSync(path.join(root, 'data'), { recursive: true });
export const db = new DatabaseSync(path.join(root, 'data', 'jobs.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS jobs (
    job_id TEXT PRIMARY KEY,
    title TEXT, company TEXT, company_url TEXT, location TEXT,
    workplace_type TEXT, employment_type TEXT,
    posted_text TEXT, applicants_text TEXT,
    easy_apply INTEGER, apply_url TEXT, url TEXT,
    description TEXT, description_hash TEXT,
    duplicate_of TEXT,
    first_search TEXT, first_seen TEXT, last_seen TEXT, times_seen INTEGER DEFAULT 0,
    detail_fetched_at TEXT
  );
  CREATE TABLE IF NOT EXISTS sightings (
    job_id TEXT NOT NULL, search TEXT NOT NULL, run_id TEXT NOT NULL, seen_at TEXT NOT NULL,
    PRIMARY KEY (job_id, search, run_id)
  );
  CREATE TABLE IF NOT EXISTS runs (
    run_id TEXT PRIMARY KEY, trigger TEXT, started TEXT, finished TEXT,
    seen INTEGER, new_jobs INTEGER, summary TEXT
  );
  CREATE INDEX IF NOT EXISTS jobs_hash ON jobs (description_hash);
  CREATE INDEX IF NOT EXISTS jobs_first_seen ON jobs (first_seen);
`);

const now = () => new Date().toISOString();
const hash = (company, description) =>
  createHash('sha1').update(`${(company ?? '').toLowerCase().trim()}|${(description ?? '').replace(/\s+/g, ' ').trim().toLowerCase()}`).digest('hex');

const q = {
  get: db.prepare('SELECT job_id, detail_fetched_at FROM jobs WHERE job_id = ?'),
  insertSeen: db.prepare(`INSERT INTO jobs (job_id, title, company, location, posted_text, first_search, first_seen, last_seen, times_seen)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`),
  sighting: db.prepare('INSERT OR IGNORE INTO sightings (job_id, search, run_id, seen_at) VALUES (?, ?, ?, ?)'),
  touch: db.prepare('UPDATE jobs SET last_seen = ?, times_seen = times_seen + 1, posted_text = COALESCE(?, posted_text) WHERE job_id = ?'),
  detail: db.prepare(`UPDATE jobs SET title = COALESCE(?, title), company = COALESCE(?, company), company_url = ?, location = COALESCE(?, location),
                        workplace_type = ?, employment_type = ?, applicants_text = ?, easy_apply = ?, apply_url = ?, url = ?,
                        description = ?, description_hash = ?, duplicate_of = ?, detail_fetched_at = ? WHERE job_id = ?`),
  twin: db.prepare('SELECT job_id FROM jobs WHERE description_hash = ? AND job_id <> ? AND duplicate_of IS NULL ORDER BY first_seen LIMIT 1'),
};

/**
 * Record that a card was seen in a search during a run.
 * Returns { isNew, needsDetail } — needsDetail is true until a description has been stored for this id.
 */
export function recordSighting(card, search, runId) {
  const t = now();
  const row = q.get.get(card.jobId);
  if (!row) q.insertSeen.run(card.jobId, card.title ?? null, card.company ?? null, card.location ?? null, card.posted ?? null, search, t, t);
  const added = q.sighting.run(card.jobId, search, runId, t).changes;
  if (added) q.touch.run(t, card.posted ?? null, card.jobId);
  return { isNew: !row, needsDetail: !row?.detail_fetched_at };
}

/** Store the detail-pane data for a job. Returns the id it duplicates, if any. */
export function saveDetail(jobId, d) {
  const h = d.description ? hash(d.company, d.description) : null;
  const twin = h ? q.twin.get(h, jobId)?.job_id ?? null : null;
  q.detail.run(d.title ?? null, d.company ?? null, d.companyUrl ?? null, d.location ?? null, d.workplaceType ?? null, d.employmentType ?? null,
    d.applicants ?? null, d.easyApply ? 1 : 0, d.applyUrl ?? null, d.url ?? null, d.description ?? null, h, twin, now(), jobId);
  return twin;
}

export function startRun(runId, trigger) {
  db.prepare('INSERT OR REPLACE INTO runs (run_id, trigger, started) VALUES (?, ?, ?)').run(runId, trigger ?? null, now());
}
export function finishRun(runId, seen, newJobs, summary) {
  db.prepare('UPDATE runs SET finished = ?, seen = ?, new_jobs = ?, summary = ? WHERE run_id = ?').run(now(), seen, newJobs, summary, runId);
}

export function stats() {
  const one = (sql) => Object.values(db.prepare(sql).get())[0];
  return {
    jobs: one('SELECT COUNT(*) FROM jobs'),
    withDescription: one('SELECT COUNT(*) FROM jobs WHERE description IS NOT NULL'),
    reposts: one('SELECT COUNT(*) FROM jobs WHERE duplicate_of IS NOT NULL'),
    sightings: one('SELECT COUNT(*) FROM sightings'),
    runs: one('SELECT COUNT(*) FROM runs'),
  };
}

export const recentJobs = (limit = 15) =>
  db.prepare(`SELECT job_id, title, company, location, workplace_type, posted_text, url, first_search, first_seen, times_seen, duplicate_of,
                     LENGTH(description) AS description_chars
              FROM jobs ORDER BY first_seen DESC LIMIT ?`).all(limit);
