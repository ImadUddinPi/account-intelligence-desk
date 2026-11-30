// Read model for the viewer and the CSV export.
import { writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { db } from './store.js';
import { root } from './settings.js';

/** "17 hours ago" measured at `seenIso` -> approximate ISO timestamp of posting. */
export function postedAt(text, seenIso) {
  if (!text || !seenIso) return null;
  const base = new Date(seenIso).getTime();
  if (/just now|moments? ago/i.test(text)) return new Date(base).toISOString();
  const m = text.match(/(\d+)\s*(minute|hour|day|week|month|year)s?\s+ago/i);
  if (!m) return null;
  const ms = { minute: 60e3, hour: 3600e3, day: 86400e3, week: 604800e3, month: 2629800e3, year: 31557600e3 }[m[2].toLowerCase()];
  return new Date(base - Number(m[1]) * ms).toISOString();
}

/** Every stored job, newest first, with the searches that surfaced it and an approximate posting date. */
export function allJobs() {
  const searches = new Map();
  for (const r of db.prepare('SELECT job_id, GROUP_CONCAT(DISTINCT search) AS s FROM sightings GROUP BY job_id').all()) searches.set(r.job_id, r.s.split(','));
  return db
    .prepare('SELECT * FROM jobs ORDER BY first_seen DESC')
    .all()
    .map((j) => ({
      ...j,
      // posted_text is refreshed on every sighting, so it is relative to last_seen
      posted_at: postedAt(j.posted_text, j.last_seen ?? j.first_seen),
      searches: searches.get(j.job_id) ?? (j.first_search ? [j.first_search] : []),
      url: j.url ?? `https://www.linkedin.com/jobs/view/${j.job_id}/`,
    }));
}

/**
 * Complete mirror of the store as one JSON document: every job with all fields, its full description,
 * every sighting (which search, which run, when), plus the run log.
 */
export function snapshot() {
  const sightings = new Map();
  for (const s of db.prepare('SELECT job_id, search, run_id, seen_at FROM sightings ORDER BY seen_at').all()) {
    if (!sightings.has(s.job_id)) sightings.set(s.job_id, []);
    sightings.get(s.job_id).push({ search: s.search, run_id: s.run_id, seen_at: s.seen_at });
  }
  const jobs = allJobs().map((j) => ({
    job_id: j.job_id,
    title: j.title,
    company: j.company,
    company_url: j.company_url,
    location: j.location,
    workplace_type: j.workplace_type,
    employment_type: j.employment_type,
    date_posted: j.posted_at ? j.posted_at.slice(0, 10) : null,
    posted_at_approx: j.posted_at,
    posted_as_shown: j.posted_text,
    applicants: j.applicants_text,
    easy_apply: !!j.easy_apply,
    apply_url: j.apply_url,
    job_url: j.url,
    found_by_searches: j.searches,
    first_seen: j.first_seen,
    last_seen: j.last_seen,
    times_seen: j.times_seen,
    repost_of_job_id: j.duplicate_of,
    has_description: !!j.description,
    description_fetched_at: j.detail_fetched_at,
    description: j.description,
    sightings: sightings.get(j.job_id) ?? [],
  }));
  return {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    counts: { jobs: jobs.length, with_description: jobs.filter((j) => j.has_description).length, reposts: jobs.filter((j) => j.repost_of_job_id).length },
    jobs,
    runs: db.prepare('SELECT run_id, trigger, started, finished, seen, new_jobs, summary FROM runs ORDER BY started DESC').all(),
  };
}

/** Write data/jobs.json atomically (temp file + rename) so readers never see a partial file. */
export function writeJson(file = path.join(root, 'data', 'jobs.json')) {
  const snap = snapshot();
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(snap, null, 2));
  renameSync(tmp, file);
  return { file, count: snap.jobs.length, generated_at: snap.generated_at };
}

const COLUMNS = [
  ['job_id', (j) => j.job_id],
  ['title', (j) => j.title],
  ['company', (j) => j.company],
  ['location', (j) => j.location],
  ['workplace_type', (j) => j.workplace_type],
  ['employment_type', (j) => j.employment_type],
  ['date_posted', (j) => (j.posted_at ? j.posted_at.slice(0, 10) : '')],
  ['posted_as_shown', (j) => j.posted_text],
  ['applicants', (j) => j.applicants_text],
  ['easy_apply', (j) => (j.easy_apply ? 'yes' : 'no')],
  ['apply_url', (j) => j.apply_url],
  ['job_url', (j) => j.url],
  ['company_url', (j) => j.company_url],
  ['found_by_searches', (j) => j.searches.join('; ')],
  ['first_seen', (j) => j.first_seen],
  ['last_seen', (j) => j.last_seen],
  ['times_seen', (j) => j.times_seen],
  ['repost_of_job_id', (j) => j.duplicate_of],
  ['description', (j) => j.description],
];

/** CSV text (UTF-8 with BOM so Excel opens it correctly; multi-line descriptions stay inside one quoted cell). */
export function toCsv(jobs = allJobs()) {
  const cell = (v) => (v == null || v === '' ? '' : `"${String(v).replace(/"/g, '""')}"`);
  return '﻿' + [COLUMNS.map(([n]) => n).join(','), ...jobs.map((j) => COLUMNS.map(([, f]) => cell(f(j))).join(','))].join('\r\n') + '\r\n';
}

export function writeCsv(file = path.join(root, 'data', 'jobs.csv')) {
  const jobs = allJobs();
  const csv = toCsv(jobs);
  writeFileSync(file, csv);
  return { file, count: jobs.length, csv };
}
