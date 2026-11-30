// Fact sheets for the people named as commercial contacts of the approved Focus accounts (config/named-targets.json).
// Per person, three sourced questions answered by Exa (/answer): background, what they have said or done publicly (dated),
// and recent professional news. Only professional, public information about a named business contact is asked for; the
// company name is included so the right person is found. Output data/dossiers/people/<slug>.json and .md (the .md is
// raw sourced answers, each with a caution to confirm identity; nothing is invented).
//   node scripts/person-facts.js [--only "Name"] [--redo]
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../src/settings.js';

const key = JSON.parse(readFileSync(path.join(root, 'data', 'secrets.json'), 'utf8')).exa;
const cs = await import(pathToFileURL(path.join(root, 'src', 'company-store.js')).href);
const targets = JSON.parse(readFileSync(path.join(root, 'config', 'named-targets.json'), 'utf8'));
const dir = path.join(root, 'data', 'dossiers', 'people');
mkdirSync(dir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const slug = (s) => String(s).toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const arg = (n) => {
  const i = process.argv.indexOf(n);
  return i >= 0 ? process.argv[i + 1] : null;
};
const only = arg('--only');

async function answer(q) {
  for (let t = 0; t < 2; t++) {
    try {
      const r = await fetch('https://api.exa.ai/answer', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ query: q, text: false }), signal: AbortSignal.timeout(90000) });
      if (!r.ok) throw new Error(`Exa ${r.status}`);
      const j = await r.json();
      return { answer: j.answer ?? '', citations: (j.citations ?? []).slice(0, 5).map((c) => ({ title: c.title, url: c.url, date: c.publishedDate ?? null })) };
    } catch (e) {
      if (t) return { answer: '', citations: [], error: e.message };
      await sleep(3000);
    }
  }
}

for (const [ck, people] of Object.entries(targets.accounts ?? {})) {
  const c = cs.db.prepare('SELECT name, website FROM companies WHERE company_key = ?').get(ck);
  if (!c) continue;
  for (const p of people) {
    if (only && p.name !== only) continue;
    const file = path.join(dir, slug(p.name + '-' + c.name));
    if (existsSync(file + '.json') && !process.argv.includes('--redo')) continue;
    const who = `${p.name}, ${p.role} at ${c.name}${c.website ? ` (${c.website.replace(/^https?:\/\//, '').replace(/\/$/, '')})` : ''}`;
    console.log('researching', who);
    const out = { person: p.name, role: p.role, slot: p.slot, company: c.name, company_key: ck, at: new Date().toISOString(), q: {} };
    out.q.background = await answer(`Professional background and career path of ${who}: previous roles and employers, how long in the current role, education if public. Say clearly if you cannot confirm this is the right person.`);
    await sleep(700);
    out.q.public = await answer(`What has ${who} said or done publicly in the last two years: interviews, podcasts, conference talks, articles, quotes, awards, panels? Give dates and sources; say if nothing is found.`);
    await sleep(700);
    out.q.recent = await answer(`Recent professional news about ${who}, and what ${c.name} is currently focused on that this person is involved in (new events, launches, hires, partnerships). Give dates and sources.`);
    await sleep(700);
    writeFileSync(file + '.json', JSON.stringify(out, null, 1));
    const cite = (a) => (a.citations ?? []).map((x) => `  - [${(x.title || x.url).replace(/[\[\]]/g, '').slice(0, 80)}](${x.url})${x.date ? ' · ' + x.date.slice(0, 10) : ''}`).join('\n');
    const clean = (t) => String(t || 'Nothing found.').replace(/\s*\[\d+\]/g, '');
    writeFileSync(file + '.md', `# ${p.name}\n${p.role} at ${c.name} (${p.slot === 'DM' ? 'decision-maker' : 'champion'})\n\nRaw sourced answers from ${out.at.slice(0, 10)}. Confirm it is the right person (same name, same company) before using anything.\n\n## Background\n${clean(out.q.background.answer)}\n${cite(out.q.background)}\n\n## What they have said or done publicly\n${clean(out.q.public.answer)}\n${cite(out.q.public)}\n\n## Recent news\n${clean(out.q.recent.answer)}\n${cite(out.q.recent)}\n`);
  }
}
console.log('done');
