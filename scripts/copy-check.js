// The gate for written copy: every message in data/copy/*.json and every question in config/outreach.json goes through
// the same rules the desk uses (src/outreach/rules.js, docs/outreach/copy-engine-plan.md section 2). One line per account.
//   node scripts/copy-check.js [slug ...] [--all]     (npm run copy:check)
// Without --all, older files (before version 3) are only counted. "waiting for your approval" is listed apart from the
// faults, because that one is for the owner to clear, not the writer. Exit code 1 when a version 3 file has a fault.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { root } from '../src/settings.js';
import { checkText, fingerprint, kindOfId } from '../src/outreach/rules.js';
import { verdict } from '../src/outreach/verdict.js';
import { templateApprovals } from '../src/outreach/store.js';

const cfg = JSON.parse(readFileSync(path.join(root, 'config', 'outreach.json'), 'utf8'));
const args = process.argv.slice(2);
const only = args.filter((a) => !a.startsWith('--'));
const dir = path.join(root, 'data', 'copy');
let bad = 0;
let old = 0;
let pass = 0;
const files = readdirSync(dir).filter((f) => f.endsWith('.json') && (!only.length || only.includes(f.replace(/\.json$/, ''))));
for (const f of files) {
  let j;
  try {
    j = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
  } catch (e) {
    console.log(`${f}: FAIL not readable: ${e.message}`);
    bad++;
    continue;
  }
  if (j.version !== 3) {
    old++;
    if (only.length || args.includes('--all')) console.log(`${f}: older copy, not rewritten yet${j.hold ? ` (hold: ${j.hold})` : ''}`);
    continue;
  }
  const v = verdict(j, cfg.lint);
  const b = v.faults.filter((x) => x.level === 'bad').length;
  if (b) bad++;
  else pass++;
  console.log(`${f}: ${b ? 'FAIL' : v.faults.length ? 'pass, with notes' : 'pass'}${v.waiting.length ? ` · ${v.waiting.length} waiting for your approval` : ' · approved'}${v.faults.map((x) => `\n  ${x.level}: ${x.where}: ${x.msg}`).join('')}`);
}
const ok = templateApprovals();
// the follow-ups per role, with an example in place of the confirmed fact each account brings
let fu = 0;
let fuWait = 0;
for (const [role, steps] of Object.entries(cfg.followUps ?? {})) for (const [id, list] of Object.entries(steps)) for (const [i, t] of (Array.isArray(list) ? list : []).entries()) {
  fu++;
  if (!ok[fingerprint(t)]) fuWait++;
  const text = t.replace(/\{first\}/g, 'Alexandra').replace(/\{company\}|\{event\}/g, 'Example Expo').replace(/\{example\}/g, 'Example Company is listed at Another Show 2027');
  for (const x of checkText(text, { step: 2, kind: kindOfId(id), lint: cfg.lint })) {
    console.log(`follow-up ${role}:${id}:${i}: ${x.level}: ${x.msg}`);
    if (x.level === 'bad') bad++;
  }
}
let q = 0;
let qWait = 0;
for (const [group, steps] of Object.entries(cfg.templates ?? {})) for (const [step, list] of Object.entries(steps)) for (const [i, t] of list.entries()) {
  q++;
  if (!ok[fingerprint(t)]) qWait++;
  for (const x of checkText(t.replace(/\{first\}/g, 'Alexandra').replace(/\{company\}/g, 'Example Expo'), { step: Number(step), lint: cfg.lint })) {
    console.log(`question ${group}:${step}:${i}: ${x.level}: ${x.msg}`);
    if (x.level === 'bad') bad++;
  }
}
console.log(`\n${files.length} files: ${pass} pass, ${bad} fail, ${old} older copy · ${q} questions, ${qWait} waiting for your approval · ${fu} follow-ups, ${fuWait} waiting for your approval`);
process.exitCode = bad ? 1 : 0;
