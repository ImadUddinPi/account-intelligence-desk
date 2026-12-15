// One-off: replaces the "Thanks for connecting" openers in data/copy/*.json (backup in data/copy-v1-before-punch).
// champion step 1 = the hand-written lines in scripts/dev/punch-champion.json; dm and route step 1 lose the thanks and keep their question.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { root } from '../../src/settings.js';

const dir = path.join(root, 'data', 'copy');
const champ = JSON.parse(readFileSync(path.join(root, 'scripts', 'dev', 'punch-champion.json'), 'utf8'));
const THANKS = /^(Thanks for connecting|Thanks for accepting|Thank you for connecting)[,.]?\s*\{first\}[.,]?\s*/i;
const keepsCase = /^(I |I'|I've|I'd|[A-Z]{2,}|[A-Z][a-z]+[A-Z])/; // starts with I or an acronym: leave the capital
let changed = 0, missing = [];
for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
  const slug = f.replace(/\.json$/, '');
  const j = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
  for (const [seq, s] of Object.entries(j.sequences ?? {})) {
    const st = s.steps?.[0];
    if (!st) continue;
    if (seq === 'champion') {
      if (champ[slug]) { st.text = champ[slug]; changed++; } else missing.push(slug);
    } else if (THANKS.test(st.text)) {
      const rest = st.text.replace(THANKS, '').trim();
      // "{first}, " in front keeps it personal when the sentence is a question; otherwise the observation leads
      st.text = /^(Who|Is |Are |Do |Does |How |Where |Which |What )/.test(rest) ? `{first}, ${rest[0].toLowerCase()}${rest.slice(1)}` : rest;
      changed++;
    }
  }
  writeFileSync(path.join(dir, f), JSON.stringify(j, null, 2));
}
console.log(`${changed} step-1 messages rewritten`, missing.length ? `missing champion lines: ${missing.join(', ')}` : '');
