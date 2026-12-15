// One-off: the generic fallback templates in config/outreach.json lose "Thanks for connecting / thanks for accepting".
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../../src/settings.js';

const f = path.join(root, 'config', 'outreach.json');
const j = JSON.parse(readFileSync(f, 'utf8'));
let n = 0;
for (const g of Object.values(j.templates)) {
  g['1'] = g['1'].map((t) => {
    const r = t.replace(/^(Thanks for connecting|Hi \{first\}, thanks for accepting)[,.]?\s*(\{first\}[.,]?\s*)?/i, '').trim();
    if (r === t) return t;
    n++;
    return /^(I |I')/.test(r) ? `{first}, ${r}` : r;
  });
}
writeFileSync(f, JSON.stringify(j, null, 2));
console.log(n, 'templates rewritten');
for (const [k, g] of Object.entries(j.templates)) console.log(k, '|', g['1'][0]);
