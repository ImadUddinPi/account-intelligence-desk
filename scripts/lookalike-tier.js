// Tier the Clay lookalike list of an account (data/dossiers/<slug>.lookalikes.json, written from the gateway results)
// against the ICP derived for that account. Only rows whose Qualifier 2 answer is "yes" are tiered; the others keep their answer.
//   node scripts/lookalike-tier.js company/food-forward-summit-canada [--redo]
// Output: data/dossiers/<slug>.lookalikes.icp.json (same shape as <slug>.icp.json), shown on the account brief.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../src/settings.js';
const icp = await import(pathToFileURL(path.join(root, 'src', 'accounts', 'icp.js')).href);
const key = process.argv[2];
if (!key) { console.log('usage: node scripts/lookalike-tier.js company/<key> [--redo]'); process.exit(1); }
const slug = key.replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-');
const j = JSON.parse(readFileSync(path.join(root, 'data', 'dossiers', slug + '.lookalikes.json'), 'utf8'));
const seen = new Set();
const names = [];
for (const r of j.rows) {
  if (r.q2 !== 'yes') continue;
  const k = r.name.toLowerCase();
  if (seen.has(k)) continue;
  seen.add(k);
  names.push(r.name);
}
console.log('tiering', names.length, 'lookalikes for', key);
const r = await icp.tierCandidates(key, names, { redo: process.argv.includes('--redo'), suffix: '.lookalikes', say: (t) => console.log('  ', t) });
const c = { A: 0, B: 0, C: 0 };
for (const x of r.tiers) c[x.tier]++;
console.log('=>', JSON.stringify(c));
