// What a profile says about the person's current job, read from the page a task already has open
// (docs/outreach/copy-engine-plan.md 4.3). One read of the text that is on screen anyway: no click, no scroll, no wait and
// no page view of its own. Nothing here may stop the task it runs in, so every failure is silent.
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const HEADINGS = /^(About|Activity|Experience|Education|Skills|Featured|Services|Interests|Licenses & certifications|Volunteering|Projects|Recommendations|Languages|Honors & awards|Publications|Courses|Organizations|Causes|Highlights)$/;
const TYPE = /^(Full-time|Part-time|Contract|Freelance|Self-employed|Internship|Seasonal|Apprenticeship|Permanent)\b/i;
const SPAN = /\b(?:19|20)\d\d\b.*(?:-|–|to)\s*Present\b/i;
const LENGTH = /^(?:\d+ yrs?)?\s*(?:\d+ mos?)?$/i;

/** main's text -> { about, title, employer, since, recent } (only what is clearly there) */
export function parseProfile(text) {
  const all = String(text ?? '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const lines = all.filter((l, i) => l !== all[i - 1]); // the page repeats lines for screen readers
  const section = (name) => {
    const i = lines.findIndex((l, k) => l === name && lines[k + 1] !== 'Accessibility'); // the page footer has an "About" link too
    if (i < 0) return [];
    const end = lines.findIndex((l, k) => k > i && HEADINGS.test(l));
    return lines.slice(i + 1, end < 0 ? i + 40 : end);
  };
  const out = {};
  const about = section('About').filter((l) => !/^(…|\.\.\.)?\s*(see )?more$/i.test(l)).join(' ');
  if (about.length > 20) out.about = about.slice(0, 500);
  const x = section('Experience');
  const span = x.findIndex((l) => SPAN.test(l));
  // only a current job, and only the first entry: anything less clear is left out, because the employer decides who we hold
  if (span >= 2 && span <= 5) {
    const [a, b] = x;
    const second = b.split(' · ');
    if (TYPE.test(b) || LENGTH.test(second[0])) { // several roles at one employer: employer first, then the roles
      out.employer = a;
      out.title = x[span - 1] && !TYPE.test(x[span - 1]) ? x[span - 1] : x[span - 2];
      if (out.title === a || out.title === b) delete out.title;
    } else if (span === 2) {
      out.title = a;
      out.employer = second[0];
    }
    if (out.employer) out.since = x[span].split(/\s*(?:-|–|to)\s*Present/i)[0].trim();
  }
  const act = section('Activity').find((l) => l.length > 60);
  if (act) out.recent = act.slice(0, 300);
  return out;
}

export async function keepNotes(page, personKey) {
  try {
    const notes = parseProfile(await page.evaluate(() => document.querySelector('main')?.innerText ?? ''));
    if (!personKey || !Object.keys(notes).length) return;
    const { db } = await import(pathToFileURL(path.join(root, 'src', 'people-store.js')).href + `?t=${codeStamp()}`);
    db.exec('CREATE TABLE IF NOT EXISTS person_notes (person_key TEXT, k TEXT, v TEXT, seen_at TEXT, PRIMARY KEY (person_key, k))');
    const put = db.prepare('INSERT INTO person_notes (person_key, k, v, seen_at) VALUES (?,?,?,?) ON CONFLICT(person_key, k) DO UPDATE SET v = excluded.v, seen_at = excluded.seen_at');
    for (const [k, val] of Object.entries(notes)) put.run(personKey, k, val, new Date().toISOString());
  } catch { /* the task goes on without it */ }
}
