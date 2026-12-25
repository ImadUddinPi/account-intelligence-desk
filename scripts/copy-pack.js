// Everything needed to write one account's messages, and nothing that has not been checked
// (docs/outreach/copy-engine-plan.md 3.2):  node scripts/copy-pack.js <slug>
// The event, the claims found at their source, the openings the research suggests, the finished list, and who is waiting.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../src/settings.js';
import { readCopy, slugOf } from '../src/outreach/copyfile.js';
import { claimState } from '../src/outreach/rules.js';
import { hooksFor } from '../src/outreach/hooks.js';
import { roleOf } from '../src/outreach/drafts.js';
import * as store from '../src/outreach/store.js';

const slug = slugOf(process.argv[2] ?? '');
if (!slug) {
  console.log('node scripts/copy-pack.js <slug>');
  process.exit(0);
}
const copy = readCopy(slug);
const key = copy?.company_key ?? `company/${slug}`;
const today = new Date().toISOString().slice(0, 10);
const say = (...x) => console.log(...x);
say(`# ${copy?.name ?? slug}`);
if (copy?.hold) say(`ON HOLD: ${copy.hold}`);
say(`Event: ${copy?.event ? `${copy.event.name}, ${copy.event.starts_on ?? 'no exact date'}${copy.event.city ? `, ${copy.event.city}` : ''}` : 'none recorded'}`);

say('\n## Checked claims');
const good = (copy?.claims ?? []).filter((c) => claimState(c, today) === 'ok');
for (const c of good) say(`- ${c.id} ${c.says}\n    "${String(c.evidence ?? '').slice(0, 200)}" ${c.source ?? ''} (until ${c.expires_on})`);
if (!good.length) say('- none yet: add claims to the copy file, then node scripts/verify-copy.js ' + slug);
const left = (copy?.claims ?? []).length - good.length;
if (left) say(`- ${left} more are unchecked or out of date and are left out here`);

say('\n## Openings the research suggests (check at the source before using)');
const hooks = hooksFor(key, { max: 5 });
for (const h of hooks) say(`- [${h.kind}] ${h.says}${h.at ? ` (${h.at})` : ''} · ${h.source}${h.roles ? ' · decision-makers only' : ''}${h.check ? `\n    ${h.check}` : ''}`);
if (!hooks.length) say('- none: look at their own pages');

say('\n## The list');
const f = path.join(root, 'data', 'assets', `${slug}.gap.json`);
const gap = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
if (gap) {
  say(`${gap.n} companies from ${gap.rivals.join(', ')}, built ${gap.built_at.slice(0, 10)}${gap.own_unknown ? '. They do not publish their exhibitors: never say a company is missing.' : ''}`);
  for (const c of gap.candidates.filter((x) => x.verdict === 'on the list').slice(0, 12)) say(`- ${c.name} (${c.seen_at.map((s) => s.rival).join('; ')})`);
} else say(`none: node scripts/build-gap-list.js ${slug}, or write without a list`);

say('\n## Who is on the desk');
const people = (await store.list()).contacts.filter((c) => (c.account?.key ?? c.person?.company_key) === key && c.stage !== 'closed');
const { personHook } = await import('../src/outreach/hooks.js');
for (const c of people) say(`- ${c.person.name} · ${roleOf({ ...c.person })} · works there: ${c.affiliation ?? 'unknown'} · ${c.person.headline ?? 'no headline'}${c.hold ? `\n    held: ${c.hold}` : ''}`);
for (const c of people) {
  const h = await personHook(c.key);
  if (h) say(`- lately, ${c.person.name}: ${h.says} (${h.at}) · ${h.source}`);
}
if (!people.length) say('- nobody yet');
if (copy?.notes?.length) say('\n## Notes\n' + copy.notes.map((n) => `- ${n}`).join('\n'));
const worked = path.join(root, 'docs', 'outreach', 'what-worked.md');
if (existsSync(worked)) say('\nRead docs/outreach/what-worked.md first.');
process.exit(0);
