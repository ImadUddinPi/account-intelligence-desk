// Waits for the lunch quiet window to start and end (config/pacing.json, jittered per day), then lifts the hold.
//   node scripts/resume-after-lunch.js
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../src/settings.js';
const pacing = await import(pathToFileURL(path.join(root, 'src', 'pacing.js')).href);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const label = () => pacing.quietNow(new Date())?.label ?? null;
const t0 = Date.now();
let seen = label() === 'lunch';
console.log(new Date().toISOString(), 'waiting for lunch to', seen ? 'end' : 'start and end');
while (Date.now() - t0 < 3 * 3600e3) {
  const l = label();
  if (l === 'lunch') seen = true;
  else if (seen) break;
  await sleep(20000);
}
const r = await fetch('http://127.0.0.1:9340/api/ops/resume', { method: 'POST' });
console.log(new Date().toISOString(), 'resume:', r.status, await r.text());
