// Full read of chosen people's own profile pages: headline, About, experience, education, skills, as shown on screen.
// Read-only: opens the profile, scrolls to the end and reads. It clicks nothing. Sections go to people.db person_notes
// (profile_* keys, next to the short notes of tasks/person-notes.js). Runs under the policy of kind 'person-posts'.
//   args: { people: ['in/slug'], refreshDays?: 14, ignoreQuiet? }
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import { open } from '../db.js';
import * as logins from '../logins.js';
import { browser, fresh, Stop, Blocked, rand, chance } from '../net-browse.js';

const SECTIONS = ['About', 'Experience', 'Education', 'Skills', 'Featured', 'Services', 'Licenses & certifications', 'Volunteering', 'Projects', 'Publications', 'Honors & awards', 'Languages', 'Recommendations', 'Organizations'];
const STOPS = new Set([...SECTIONS, 'Activity', 'Interests', 'Highlights', 'Courses', 'Causes', 'More profiles for you', 'People you may know', 'People also viewed', 'Explore Premium profiles']);

/** main's text -> { top, About, Experience, ... } (only the sections that are on the page) */
export function sections(text) {
  const all = String(text ?? '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const lines = all.filter((l, i) => l !== all[i - 1]);
  const out = {};
  let name = 'top';
  let buf = [];
  const flush = () => { if (buf.length && !out[name]) out[name] = buf.join('\n').slice(0, 6000); buf = []; };
  for (const [i, l] of lines.entries()) {
    if (STOPS.has(l) && lines[i + 1] !== 'Accessibility') { flush(); name = l; } else buf.push(l);
  }
  flush();
  return Object.fromEntries(Object.entries(out).filter(([k]) => k === 'top' || SECTIONS.includes(k)));
}

export default async ({ page, h, log, args = {} }) => {
  const db = open('people.db');
  const { keepNotes } = await fresh('tasks/person-notes.js');
  const b = await browser('person-posts');
  const put = db.prepare('INSERT INTO person_notes (person_key, k, v, seen_at) VALUES (?,?,?,?) ON CONFLICT(person_key, k) DO UPDATE SET v = excluded.v, seen_at = excluded.seen_at');
  const since = new Date(Date.now() - (args.refreshDays ?? 14) * 86400000).toISOString();
  const mine = await (await fresh('tasks/read-person-posts.js')).ownReading(logins.must());
  const todo = (args.people ?? []).map((k) => db.prepare('SELECT person_key, name, profile_url FROM people WHERE person_key = ?').get(k))
    .filter((p) => mine(p?.person_key, db.prepare('SELECT company_key FROM people_links WHERE person_key = ? ORDER BY seen_at DESC LIMIT 1').get(p?.person_key ?? '')?.company_key)) // another login's people are its to open
    .filter((p) => p?.profile_url && !db.prepare("SELECT 1 FROM person_notes WHERE person_key = ? AND k = 'profile_top' AND seen_at >= ?").get(p.person_key, since));
  if (!todo.length) return { summary: 'profiles: nothing due' };
  const results = [];
  let stopped = null;
  let failures = 0;
  try {
    await b.check(args);
    for (const [i, p] of todo.entries()) {
      await b.check(args);
      try {
        await b.open(page, h, p.profile_url, 'other', 'profile', p.person_key);
        await keepNotes(page, p.person_key);
        // sections load as they come into view, and may be dropped again: keep the longest reading of each
        const got = {};
        let last = '';
        let longest = '';
        for (let round = 0, same = 0; round < 16 && (same < 4 || round < 7); round++) {
          const text = await page.evaluate(() => document.querySelector('main')?.innerText ?? '');
          same = text === last ? same + 1 : 0;
          last = text;
          if (text.length > longest.length) longest = text;
          for (const [k, v] of Object.entries(sections(text))) if (v.length > (got[k]?.length ?? 0)) got[k] = v;
          await h.humanScroll(page, null, rand(500, 1000));
          await h.sleep(rand(1500, 3800));
          if (chance(0.12)) await h.pause('read');
        }
        // the page as read, so a parsing change never needs a second visit
        const dir = path.join(root, 'data', 'profile-text');
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, p.person_key.replace(/[^a-z0-9-]+/gi, '_') + '.txt'), longest);
        if (!got.top || !/^(Activity|Experience|About|Education|Featured)$/m.test(longest)) throw new Error(`profile not readable (${Object.keys(got).join(', ') || 'empty'}; ${last.length} characters; ends: ${last.replace(/\s+/g, ' ').slice(-200)})`);
        // the job history often sits on its own page only
        if (!got.Experience) {
          await h.sleep(rand(4000, 11000));
          await b.open(page, h, p.profile_url.split('?')[0].replace(/\/?$/, '/') + 'details/experience/', 'other', 'profile', p.person_key);
          await h.humanScroll(page, null, rand(500, 1200));
          await h.sleep(rand(2000, 5000));
          const x = await page.evaluate(() => document.querySelector('main')?.innerText ?? '');
          writeFileSync(path.join(dir, p.person_key.replace(/[^a-z0-9-]+/gi, '_') + '.experience.txt'), x);
          const s = sections(x);
          const v = s.Experience ?? s.top ?? '';
          if (/\b(19|20)\d\d\b|Present/.test(v)) got.Experience = v;
        }
        const at = new Date().toISOString();
        for (const [k, v] of Object.entries(got)) put.run(p.person_key, 'profile_' + k.toLowerCase().replace(/[^a-z]+/g, '_'), v, at);
        failures = 0;
        results.push({ person: p.person_key, sections: Object.keys(got) });
        log(`people profile: ${p.name}: ${Object.keys(got).join(', ')}`);
      } catch (e) {
        if (e instanceof Stop || e instanceof Blocked || /has been closed|Target closed/i.test(e.message)) throw e;
        results.push({ person: p.person_key, error: e.message.split('\n')[0] });
        log(`people profile: ${p.name} failed: ${e.message.split('\n')[0]}`);
        if (++failures >= 2) { stopped = 'two profiles in a row could not be read'; break; }
      }
      if (i < todo.length - 1) await h.sleep(chance(0.12) ? rand(80000, 180000) : rand(20000, 55000));
    }
  } catch (e) {
    stopped = b.handle(e, log);
  }
  return { summary: `profiles: ${results.filter((r) => !r.error).length} of ${todo.length} read${stopped ? ` (stopped: ${stopped})` : ''}`, results };
};
