// Due diligence on FOOD FORWARD's "sponsor gap" list against its ideal sponsor profile. For each name: headquarters, size,
// sector, whether it operates in Canada, and whether it sponsors food / agriculture events, from Exa answers with sources.
// Output data/research/food-forward/gap-diligence.json. The scoring is done by a person from the evidence (see the playbook).
import { readFileSync, writeFileSync } from 'node:fs';
const key = JSON.parse(readFileSync('data/secrets.json', 'utf8')).exa;
const j = JSON.parse(readFileSync('data/dossiers/food-forward-summit-canada.competitors.json', 'utf8'));
const md = readFileSync('data/dossiers/food-forward-summit-canada.md', 'utf8').toLowerCase();
const names = j.gap.filter((g) => !md.includes(g.name.toLowerCase())).map((g) => ({ name: g.name, rivals: g.at }));
const out = [];
for (const n of names) {
  const q = `About the company "${n.name}" (it was named as a sponsor or exhibitor at a food industry event: ${n.rivals.join(', ')}). Answer these in short labelled lines, only from public sources, and write UNKNOWN where a source does not say: HQ: country and city. SIZE: employees or revenue. SECTOR: what it does in food or agriculture. CANADA: does it have offices, plants, customers or a distribution presence in Canada (give the evidence). EVENTS: does it sponsor or exhibit at food, agriculture or agri-tech conferences in Canada or North America (name some).`;
  const r = await fetch('https://api.exa.ai/answer', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ query: q, text: false }), signal: AbortSignal.timeout(90000) }).then((x) => x.json()).catch((e) => ({ answer: '', error: e.message }));
  out.push({ ...n, answer: String(r.answer ?? '').replace(/\s*\[\d+\]/g, '').trim(), sources: (r.citations ?? []).slice(0, 3).map((c) => c.url), error: r.error ?? null });
  console.log(n.name, out.at(-1).answer.length);
  await new Promise((r) => setTimeout(r, 500));
}
writeFileSync('data/research/food-forward/gap-diligence.json', JSON.stringify(out, null, 1));
console.log('done');
