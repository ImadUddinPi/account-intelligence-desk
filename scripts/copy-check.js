// Checks the written account copy in data/copy/*.json before anyone sends it: shape, length, one ask, no links in
// message 1, no claims the agency can't back (clients, results), no hype words, placeholders, facts each line uses.
//   node scripts/copy-check.js [slug ...]
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { root } from '../src/settings.js';

const dir = path.join(root, 'data', 'copy');
const only = process.argv.slice(2);
const files = readdirSync(dir).filter((f) => f.endsWith('.json') && (!only.length || only.includes(f.replace(/\.json$/, ''))));
const CLAIMS = /\b(our clients?|we work with|we've worked with|we have worked with|other organi[sz]ers (we|I)|case stud|we helped|we've helped|results? (we|I) (got|saw)|\d+%\s*(more|lift|increase|uplift))/i;
const HYPE = /\b(game[- ]chang|revolutioni[sz]|synergy|leverag|unlock|cutting[- ]edge|hope this finds|quick question|touch base|circle back|just checking in|bump(ing)? this)/i;
// our method stays out of the copy; "AI" alone is fine (event names: AI Summit, AINext), "our AI" / "using AI" is not
const BANNED_TOOLS = /\b(clay|scrap(e|ed|ing)|automat\w*|chatgpt|claude|(our|using|with|an) AI (tool|model|agent)s?|(using|our|with) AI)\b/i;
let bad = 0;
let warn = 0;
const out = [];
for (const f of files) {
  const issues = [];
  let j;
  try {
    j = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
  } catch (e) {
    out.push(`${f}: BAD json: ${e.message}`);
    bad++;
    continue;
  }
  const ids = new Set((j.facts_used ?? []).map((x) => x.id));
  const texts = [];
  for (const [k, s] of Object.entries(j.sequences ?? {})) for (const st of s.steps ?? []) texts.push({ where: `${k}.${st.step}`, step: st.step, text: st.text, uses: st.uses });
  for (const p of j.people ?? []) if (p.step1) texts.push({ where: `person ${p.name}`, step: 1, text: p.step1, uses: p.uses, person: true });
  if (j.email?.body) texts.push({ where: 'email', step: 0, text: j.email.body, uses: [] });
  if (!j.sequences?.dm || !j.sequences?.champion) issues.push(['bad', 'missing dm or champion sequence']);
  for (const t of texts) {
    const s = String(t.text ?? '');
    const max = t.step === 1 ? 300 : t.step === 0 ? 700 : 400;
    if (!s.trim()) issues.push(['bad', `${t.where}: empty`]);
    if (s.length > max) issues.push([t.step === 1 ? 'bad' : 'warn', `${t.where}: ${s.length} chars (max ${max})`]);
    if (t.step === 0 && s.split(/\s+/).length > 100) issues.push(['warn', `email: ${s.split(/\s+/).length} words`]);
    if (t.step === 1 && /https?:\/\/|www\./i.test(s)) issues.push(['bad', `${t.where}: link in message 1`]);
    if ((s.match(/\?/g) ?? []).length > 2) issues.push(['warn', `${t.where}: more than two question marks`]);
    if (CLAIMS.test(s)) issues.push(['bad', `${t.where}: claims clients or results: "${s.match(CLAIMS)[0]}"`]);
    if (HYPE.test(s)) issues.push(['warn', `${t.where}: cliché: "${s.match(HYPE)[0]}"`]);
    if (BANNED_TOOLS.test(s)) issues.push(['bad', `${t.where}: mentions tools/method: "${s.match(BANNED_TOOLS)[0]}"`]);
    if (/[—–]/.test(s)) issues.push(['warn', `${t.where}: dash`]);
    if (/!/.test(s)) issues.push(['warn', `${t.where}: exclamation mark`]);
    const ph = [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((x) => x !== 'first');
    if (ph.length) issues.push(['bad', `${t.where}: unknown placeholder ${ph.join(',')}`]);
    if (t.person && /\{first\}/.test(s)) issues.push(['warn', `${t.where}: placeholder in a named message`]);
    for (const u of t.uses ?? []) if (!ids.has(u)) issues.push(['bad', `${t.where}: uses ${u}, not in facts_used`]);
  }
  for (const x of j.facts_used ?? []) if (!x.source) issues.push(['bad', `fact ${x.id}: no source`]);
  const b = issues.filter((i) => i[0] === 'bad').length;
  const w = issues.length - b;
  bad += b;
  warn += w;
  out.push(`${f}: ${b ? `${b} BAD` : 'ok'}${w ? `, ${w} warn` : ''}${issues.length ? '\n  ' + issues.map((i) => `${i[0]}: ${i[1]}`).join('\n  ') : ''}`);
}
console.log(out.join('\n'));
console.log(`\n${files.length} files, ${bad} bad, ${warn} warnings`);
process.exitCode = bad ? 1 : 0;
