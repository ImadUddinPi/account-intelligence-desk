// The weekly outreach scorecard (src/outreach/scorecard.js): what went out, what came back, with every denominator.
//   node scripts/outreach-report.js [days=7]   (npm run report)   -> exports/outreach-report-<date>.md
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../src/settings.js';
import { scorecard, markdown } from '../src/outreach/scorecard.js';

const text = markdown(await scorecard({ days: Number(process.argv[2] ?? 7) || 7 }));
const dir = path.join(root, 'exports');
mkdirSync(dir, { recursive: true });
const f = path.join(dir, `outreach-report-${new Date().toISOString().slice(0, 10)}.md`);
writeFileSync(f, text);
console.log(text);
console.log('written', f);
process.exit(0);
