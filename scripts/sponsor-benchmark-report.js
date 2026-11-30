// Builds docs/research/sponsorship-price-benchmark.md from data/research/sponsor-prices.json (see sponsor-benchmark.js).
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../src/settings.js';

const d = JSON.parse(readFileSync(path.join(root, 'data', 'research', 'sponsor-prices.json'), 'utf8'));
const all = Object.values(d).filter((x) => !x.error);
const pub = all.filter((x) => x.published);
const med = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};
const q = (a, p) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null;
};
const money = (n, c) => (n == null ? '–' : `${c === 'GBP' ? '£' : c === 'EUR' ? '€' : c === 'USD' ? '$' : c + ' '}${Math.round(n).toLocaleString('en-GB')}`);
const sponsors = (x) => x.packages.filter((p) => p.kind === 'SPONSOR' && p.amount >= 100);
const stands = (x) => x.packages.filter((p) => p.kind === 'STAND' && p.amount >= 50);

const lines = [];
lines.push('# What independent events publish for sponsorship and stands');
lines.push('');
lines.push(`Built ${new Date().toLocaleDateString('sv-SE')} from public pages of ${all.length} organisers in our Focus and Watch lists (events companies in NA, EU and AU). A search tool read each organiser's site for the next edition and returned tier names and prices; nothing was taken from private sources or from our contacts. Figures are indicative: tiers differ in what they include, and the extraction can miss or mis-read a page. Check an event's own page before quoting it.`);
lines.push('');
lines.push('## The headline');
const pct = Math.round((100 * (all.length - pub.length)) / Math.max(1, all.length));
lines.push(`- **We found published sponsorship or stand prices for only ${pub.length} of ${all.length} organisers (${100 - pct}%).** For the other ${pct}% (${all.length - pub.length}) two separate searches of their public pages found no price at all. That is a lower bound on opacity, not an exact figure: a price list can sit in a PDF or a form the search could not read (the first pass missed one organiser whose prices we knew were public; the second pass fixed it). Either way, a sponsor comparing independent events usually has to ask, wait and negotiate.`);
const byCur = {};
for (const x of pub) for (const p of x.packages) (byCur[p.currency] ??= []).push({ ...p, event: x.name });
const curs = Object.entries(byCur).filter(([c]) => ['GBP', 'USD', 'EUR', 'CAD', 'AUD'].includes(c)).sort((a, b) => b[1].length - a[1].length).slice(0, 4).map(([c]) => c);
lines.push('');
lines.push('## Sponsorship packages by currency (organisers that publish prices)');
lines.push('| Currency | Events | Entry tier (median of each event\'s lowest) | Typical (median of all tiers) | Top tier (median of each event\'s highest) | Highest seen |');
lines.push('| --- | --- | --- | --- | --- | --- |');
for (const c of curs) {
  const ev = pub.map((x) => sponsors(x).filter((p) => p.currency === c)).filter((s) => s.length);
  if (!ev.length) continue;
  const low = ev.map((s) => Math.min(...s.map((p) => p.amount)));
  const high = ev.map((s) => Math.max(...s.map((p) => p.amount)));
  const allp = ev.flat().map((p) => p.amount);
  lines.push(`| ${c} | ${ev.length} | ${money(med(low), c)} | ${money(med(allp), c)} | ${money(med(high), c)} | ${money(Math.max(...allp), c)} |`);
}
lines.push('');
lines.push('## Exhibitor stands');
lines.push('| Currency | Events with a stand price | Lowest stand price (median) | Range (25th to 75th percentile) |');
lines.push('| --- | --- | --- | --- |');
for (const c of curs) {
  const ev = pub.map((x) => stands(x).filter((p) => p.currency === c)).filter((s) => s.length);
  if (!ev.length) continue;
  const low = ev.map((s) => Math.min(...s.map((p) => p.amount)));
  lines.push(`| ${c} | ${ev.length} | ${money(med(low), c)} | ${money(q(low, 0.25), c)} to ${money(q(low, 0.75), c)} |`);
}
lines.push('');
lines.push('## By size of organiser (LinkedIn headcount of the event or company page)');
lines.push('| Size | Organisers checked | Publish prices | Median top sponsorship tier (any currency, as listed) |');
lines.push('| --- | --- | --- | --- |');
for (const [label, f] of [['1 to 10 people', (e) => e != null && e <= 10], ['11 to 50', (e) => e > 10 && e <= 50], ['51 or more', (e) => e > 50]]) {
  const g = all.filter((x) => f(x.employees ?? -1));
  const gp = g.filter((x) => x.published);
  const tops = gp.map((x) => Math.max(...sponsors(x).map((p) => p.amount), 0)).filter((n) => n > 0);
  lines.push(`| ${label} | ${g.length} | ${gp.length} | ${tops.length ? Math.round(med(tops)).toLocaleString('en-GB') : '–'} (n=${tops.length}) |`);
}
lines.push('');
lines.push('## Published sponsorship tiers by event (so every number can be checked)');
for (const x of pub.filter((p) => sponsors(p).length).sort((a, b) => a.name.localeCompare(b.name))) {
  lines.push(`- **${x.name}**: ${sponsors(x).slice(0, 6).map((p) => `${p.tier} ${money(p.amount, p.currency)}`).join(' · ')}${x.cites[0] ? ` ([source](${x.cites[0]}))` : ''}`);
}
lines.push('');
lines.push('## How to use it');
lines.push('- As a give-first asset for organisers: "what your peers publish", with the opacity figure as the talking point. It needs a human read for outliers before it is shared.');
lines.push('- Only 36 organisers publish prices, so the medians rest on small groups (the tables show how many). Do not quote a number without its count, and do not present these as market averages.');
lines.push('- To refresh: `node scripts/sponsor-benchmark.js --redo` then `node scripts/sponsor-benchmark-report.js`.');
writeFileSync(path.join(root, 'docs', 'research', 'sponsorship-price-benchmark.md'), lines.join('\n') + '\n');
console.log(`report: ${all.length} organisers, ${pub.length} publish prices`);
