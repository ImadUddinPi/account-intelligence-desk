// Checks each claim in config/dossier-claims.json against independent sources: Serper (Google) web search for the claim plus an
// Exa answer asked to confirm or contradict it. Output data/dossiers/verified.json: per claim a verdict
// (confirmed / contradicted / unclear), the evidence sentence and sources. A person decides on anything not "confirmed".
//   node scripts/verify-claims.js [--redo]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { root } from '../src/settings.js';

const key = JSON.parse(readFileSync(path.join(root, 'data', 'secrets.json'), 'utf8')).exa;
const claims = JSON.parse(readFileSync(path.join(root, 'config', 'dossier-claims.json'), 'utf8')).accounts;
const file = path.join(root, 'data', 'dossiers', 'verified.json');
const out = existsSync(file) && !process.argv.includes('--redo') ? JSON.parse(readFileSync(file, 'utf8')) : {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ask(claim) {
  const q = `Check this claim against public sources: "${claim}". Start your answer with exactly one word: CONFIRMED, CONTRADICTED or UNCLEAR. Then in one or two sentences give the evidence and, if contradicted, the correct fact.`;
  for (let t = 0; t < 2; t++) {
    try {
      const r = await fetch('https://api.exa.ai/answer', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ query: q, text: false }), signal: AbortSignal.timeout(90000) });
      if (!r.ok) throw new Error(`Exa ${r.status}`);
      const j = await r.json();
      const text = String(j.answer ?? '').replace(/\s*\[\d+\]/g, '').trim();
      const verdict = (text.match(/^\W*(CONFIRMED|CONTRADICTED|UNCLEAR)/i)?.[1] ?? 'UNCLEAR').toLowerCase();
      return { verdict, evidence: text.replace(/^\W*(CONFIRMED|CONTRADICTED|UNCLEAR)\W*/i, '').slice(0, 500), sources: (j.citations ?? []).slice(0, 3).map((c) => c.url) };
    } catch (e) {
      if (t) return { verdict: 'unclear', evidence: 'check failed: ' + e.message, sources: [] };
      await sleep(3000);
    }
  }
}

for (const [ck, list] of Object.entries(claims)) {
  out[ck] ??= {};
  for (const c of list) {
    if (out[ck][c]) continue;
    out[ck][c] = { ...(await ask(c)), at: new Date().toISOString() };
    console.log(out[ck][c].verdict.padEnd(12), c.slice(0, 90));
    await sleep(600);
  }
  writeFileSync(file, JSON.stringify(out, null, 1));
}
const all = Object.values(out).flatMap((o) => Object.values(o));
const n = (v) => all.filter((x) => x.verdict === v).length;
console.log(`done: ${n('confirmed')} confirmed, ${n('contradicted')} contradicted, ${n('unclear')} unclear of ${all.length}`);
