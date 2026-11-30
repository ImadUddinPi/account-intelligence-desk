// node scripts/jobs.js                 -> store totals + most recent jobs
// node scripts/jobs.js export [file]   -> all jobs as CSV (default data/jobs.csv)
// node scripts/jobs.js json [file]     -> rebuild the complete JSON mirror (default data/jobs.json)
// node scripts/jobs.js show <jobId>    -> one job with its description and sightings
import { db, stats, recentJobs } from '../src/store.js';
import { writeCsv, writeJson } from '../src/export.js';

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'export') {
  const { file, count } = writeCsv(arg);
  console.log(`${count} jobs -> ${file}`);
} else if (cmd === 'json') {
  const r = writeJson(arg);
  console.log(r.count + ' jobs -> ' + r.file);
} else if (cmd === 'show') {
  const j = db.prepare('SELECT * FROM jobs WHERE job_id = ?').get(arg);
  if (!j) console.log('not found');
  else {
    const { description, ...meta } = j;
    console.log(meta);
    console.log('sightings:', db.prepare('SELECT search, run_id, seen_at FROM sightings WHERE job_id = ? ORDER BY seen_at').all(arg));
    console.log('\n' + (description ?? '(no description stored)'));
  }
} else {
  console.log(stats());
  console.table(recentJobs(20).map((j) => ({ id: j.job_id, title: (j.title ?? '').slice(0, 42), company: (j.company ?? '').slice(0, 24), seen: j.times_seen, desc: j.description_chars, repost_of: j.duplicate_of ?? '' })));
}
