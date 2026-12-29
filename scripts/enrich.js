// The enrichment of one list, in a process of its own: started by src/enrich/run.js when the owner presses Start on a deal page.
//   node scripts/enrich.js company/<name>      the wish is in data/assets/<name>.enrich.json. Log: data/control.log
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../src/settings.js';

const key = process.argv[2] ?? '';
if (!/^company\/[\w&.%-]+$/.test(key)) { console.log('which company is it for?'); process.exit(1); }
const say = (t) => {
  const line = `${new Date().toLocaleString('sv-SE')} [enrich] ${t}`;
  console.log(line);
  try { appendFileSync(path.join(root, 'data', 'control.log'), line + '\n'); } catch {}
};
const { work } = await import('../src/enrich/run.js');
try {
  const r = await work(key, { say });
  if (!r.ok) say(`${key}: ${r.why}`);
} catch (e) {
  say(`${key}: ${e.stack?.split('\n').slice(0, 3).join(' | ')}`);
  const f = path.join(root, 'data', 'assets', `${key.replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-')}.enrich.json`);
  try { writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), state: 'failed', why: String(e.message).split('\n')[0], at: new Date().toISOString() }, null, 1)); } catch {}
}
process.exit(0); // open web connections would keep it alive
