// Tier the sourced candidates (the sponsor-gap list) of one or all approved accounts against an ICP derived from what we hold.
//   node scripts/icp-tier.js [--only company/key] [--redo]
// Output: data/dossiers/<slug>.icp.json (ICP, tiers, reasons, what is missing); shown on the account brief.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../src/settings.js';
const icp = await import(pathToFileURL(path.join(root, 'src', 'accounts', 'icp.js')).href);
const as = await import(pathToFileURL(path.join(root, 'src', 'accounts', 'store.js')).href);
const arg = (n) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : null; };
const only = arg('--only');
const keys = only ? [only] : as.db.prepare(`SELECT company_key FROM accounts WHERE tier='focus' AND decision='approved' ORDER BY rank`).all().map((x) => x.company_key);
const slug = (k) => k.replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-');
for (const k of keys) {
  let gap;
  try {
    const j = JSON.parse(readFileSync(path.join(root, 'data', 'dossiers', slug(k) + '.competitors.json'), 'utf8'));
    let md = '';
    try { md = readFileSync(path.join(root, 'data', 'dossiers', slug(k) + '.md'), 'utf8').toLowerCase(); } catch {}
    gap = j.gap.filter((g) => !md.includes(g.name.toLowerCase())).map((g) => ({ name: g.name, rivals: g.at }));
  } catch { console.log('no gap list for', k); continue; }
  console.log('tiering', k, gap.length, 'candidates');
  const r = await icp.tierCandidates(k, gap, { redo: process.argv.includes('--redo'), say: (t) => console.log('  ', t) });
  const c = { A: 0, B: 0, C: 0 };
  for (const x of r.tiers) c[x.tier]++;
  console.log('=>', JSON.stringify(c));
}
console.log('done');
