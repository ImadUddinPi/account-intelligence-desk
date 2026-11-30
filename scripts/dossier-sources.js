// Appends a "Sources" list (from the research citations) to each data/dossiers/<slug>.md that has none yet.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../src/settings.js';
const dir = path.join(root, 'data', 'dossiers');
for (const f of readdirSync(dir).filter((x) => x.endsWith('.md'))) {
  const md = readFileSync(path.join(dir, f), 'utf8');
  if (/^## Sources/m.test(md)) continue;
  let j;
  try { j = JSON.parse(readFileSync(path.join(dir, f.replace(/\.md$/, '.json')), 'utf8')); } catch { continue; }
  const seen = new Map();
  for (const a of Object.values(j.angles)) for (const c of a.citations ?? []) if (c.url && !seen.has(c.url)) seen.set(c.url, c);
  const list = [...seen.values()].slice(0, 25).map((c) => `- [${(c.title || c.url).replace(/[\[\]]/g, '').slice(0, 90)}](${c.url})${c.date ? ' · ' + c.date.slice(0, 10) : ''}`);
  writeFileSync(path.join(dir, f), md.trimEnd() + `\n\n## Sources\nResearched ${j.at.slice(0, 10)}.\n${list.join('\n')}\n`);
  console.log(f, list.length, 'sources');
}
