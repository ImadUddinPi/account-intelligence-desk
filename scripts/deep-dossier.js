// Deep research on chosen accounts (the team-approved Focus accounts, or keys given on the command line).
// For each: ~16 questions from different angles, answered with sources by Exa's /answer endpoint, plus Serper news.
// Raw evidence goes to data/dossiers/<slug>.json; a synthesis step (done by a person or by Claude) writes
// data/dossiers/<slug>.md, which the account brief shows. Only public company names are sent out.
//   node scripts/deep-dossier.js [--limit 10] [--only company/key,...] [--redo]
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { root } from '../src/settings.js';
import { pathToFileURL } from 'node:url';

const imp = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href);
const as = await imp('accounts/store.js');
const cs = await imp('company-store.js');
const key = JSON.parse(readFileSync(path.join(root, 'data', 'secrets.json'), 'utf8')).exa;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (n, d = null) => {
  const i = process.argv.indexOf(n);
  return i >= 0 ? process.argv[i + 1] : d;
};
const dir = path.join(root, 'data', 'dossiers');
mkdirSync(dir, { recursive: true });
export const slug = (k) => k.replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-');

const ANGLES = [
  ['ownership', 'Who owns and runs {c}? Name the CEO / managing director and other leaders, their backgrounds, and any parent company, investors or ownership changes.'],
  ['portfolio', 'List the events that {c} runs or owns: names, cities, usual months, size (attendees, exhibitors) and when each was launched. Which is the flagship?'],
  ['next', 'What are the next editions of {c} events: exact dates, venue and city, and any announced changes (new venue, new format, co-location)?'],
  ['news', 'What has {c} announced or been in the news for over the last 12 months: launches, partnerships, acquisitions, awards, record results, cancellations or problems?'],
  ['sales', 'How does {c} sell sponsorship and exhibition space: packages, price points, who runs sales / partnerships, any named sales or partnerships leads, and where the prospectus or media pack is?'],
  ['sponsors', 'Which companies sponsor or exhibit at {c} events (named, recent editions)? Which sponsor categories look crowded and which look under-represented?'],
  ['audience', 'Who attends {c} events: job titles, industries, seniority, countries, and how big the audience is? How do they promote to attract that audience?'],
  ['competitors', 'Which competing events or organisers compete with {c} for the same sponsors and delegates, and how does {c} compare in size and positioning?'],
  ['pain', 'What challenges does {c} or its niche face when selling sponsorship, attracting exhibitors or filling delegate places? Include any complaints or reviews from exhibitors or attendees.'],
  ['voice', 'What have the leaders of {c} said publicly (interviews, podcasts, conference talks, articles, LinkedIn posts)? Quote specific statements about their strategy, growth, sponsors and what they care about.'],
  ['team', 'How large is the team at {c}, what roles are they hiring for now, and who are the key people in sales, partnerships, marketing and operations?'],
  ['story', 'What is the origin story and history of {c}: founders, why it started, milestones, anniversaries, memorable moments?'],
  ['trends', 'What trends in the industry served by {c} events matter to sponsors and exhibitors right now (budgets, technology, regulation, market shifts)?'],
  ['marketing', 'How does {c} market itself: email, social, content, paid, partnerships, event app, community? What is visible about their lead generation approach and what looks weak or missing?'],
  ['calendar', 'In the next 90 days, what deadlines or milestones does {c} have: early-bird or sponsorship deadlines, programme announcements, launch dates, event dates?'],
  ['numbers', 'What hard numbers has {c} published: attendees, exhibitors, sponsors, revenue, growth rates, countries, satisfaction scores, renewal / rebook rates?'],
];

async function answer(q) {
  for (let t = 0; t < 2; t++) {
    try {
      const r = await fetch('https://api.exa.ai/answer', {
        method: 'POST',
        headers: { 'x-api-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({ query: q, text: false }),
        signal: AbortSignal.timeout(90000),
      });
      if (!r.ok) throw new Error(`Exa ${r.status}`);
      const j = await r.json();
      return { answer: j.answer, citations: (j.citations ?? []).map((c) => ({ title: c.title, url: c.url, date: c.publishedDate ?? null, author: c.author ?? null })) };
    } catch (e) {
      if (t) return { answer: null, error: e.message };
      await sleep(4000);
    }
  }
}

const only = arg('--only');
const limit = Number(arg('--limit', 10));
let rows = only
  ? only.split(',').map((k) => ({ company_key: k }))
  : as.db.prepare(`SELECT company_key, rank FROM accounts WHERE tier = 'focus' AND decision = 'approved' ORDER BY rank LIMIT ?`).all(limit);
for (const a of rows) {
  const c = cs.db.prepare('SELECT name, website, tagline, location, industry FROM companies WHERE company_key = ?').get(a.company_key);
  if (!c) continue;
  const file = path.join(dir, slug(a.company_key) + '.json');
  if (existsSync(file) && !process.argv.includes('--redo')) continue;
  const label = `${c.name}${c.website ? ` (${c.website.replace(/^https?:\/\//, '').replace(/\/$/, '')})` : ''}${c.location ? `, ${c.location}` : ''}${c.tagline ? ` — ${c.tagline.slice(0, 100)}` : ''}`;
  console.log('researching', label);
  const out = { company_key: a.company_key, name: c.name, label, at: new Date().toISOString(), angles: {} };
  for (const [id, tpl] of ANGLES) {
    out.angles[id] = await answer(tpl.replaceAll('{c}', label));
    console.log('  ', id, out.angles[id].answer ? out.angles[id].answer.length + ' chars' : 'FAILED ' + out.angles[id].error);
    await sleep(800);
  }
  writeFileSync(file, JSON.stringify(out, null, 1));
}
console.log('done');
