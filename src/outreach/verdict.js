// The state of one account's written copy, shared by scripts/copy-check.js, the campaign page, the morning digest and
// the daily "copy to refresh" pass (docs/outreach/copy-engine-plan.md 4.2, 6.1, 6.2). Reads files only.
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
const v = new URL(import.meta.url).search;
const { check, moment, claimState } = await import('./rules.js' + v);
const { textsOf, slugOf, readCopy } = await import('./copyfile.js' + v);
const { fillFor } = await import('./drafts.js' + v);

const APPROVAL = /not approved th|changed after you approved/;
const readJson = (f) => {
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};
const listFactsOf = (copy) => ({
  assetExists: !!copy.asset?.file && existsSync(path.join(root, copy.asset.file)),
  gapNames: (readJson(path.join(root, 'data', 'assets', `${slugOf(copy.company_key)}.gap.json`))?.candidates ?? []).map((c) => c.name),
});

/** one version 3 file: { faults: [{ where, level, msg }], waiting: [message ids not approved], moment, expired: [claim ids] } */
export function verdict(copy, lint = readJson(path.join(root, 'config', 'outreach.json'))?.lint ?? {}) {
  const faults = [];
  const waiting = new Set();
  const facts = listFactsOf(copy);
  const when = moment(copy.event);
  for (const t of textsOf(copy)) {
    // checked as it would reach someone called Alexandra (a long first name, so the length has room)
    const text = fillFor(t.text, copy, 'Alexandra');
    for (const x of check(text, { step: t.kind === 'message' ? 1 : 2, kind: t.kind, lint, message: t, copy, person: 'Alexandra', ...facts })) {
      if (APPROVAL.test(x.msg)) waiting.add(t.id);
      else if (when && x.msg === when.msg) continue; // said once for the account, below
      else faults.push({ where: t.id, ...x });
    }
  }
  if (when && !copy.moment_ok) faults.push({ where: 'timing', level: when.passed ? 'bad' : 'hold', msg: when.msg });
  if (!copy.hold) for (const role of ['dm', 'champion']) if ((copy.messages?.[role] ?? []).length < 2) faults.push({ where: role, level: 'warn', msg: 'needs two alternates, so two colleagues never read the same message' });
  const openers = Object.values(copy.messages ?? {}).flat().map((m) => String(m.text).replace(/^\s*\{first\},?\s*/i, '').split(/(?<=[.?])\s/)[0].toLowerCase());
  if (new Set(openers).size < openers.length) faults.push({ where: 'messages', level: 'warn', msg: 'two messages open with the same sentence' });
  const today = new Date().toISOString().slice(0, 10);
  const used = new Set(textsOf(copy).flatMap((t) => t.uses ?? []));
  const expired = (copy.claims ?? []).filter((c) => used.has(c.id) && claimState(c, today) === 'expired').map((c) => c.id);
  return { faults, waiting: [...waiting], moment: when, expired };
}

/** one word for the campaign page and the queue: none · old · hold · faults · timing · approve · ready */
export function stateOf(copy, lint) {
  if (!copy) return { state: 'none', label: 'no copy yet' };
  if (copy.hold) return { state: 'hold', label: 'on hold: your decision' };
  if (copy.version !== 3) return { state: 'old', label: 'older copy, to rewrite' };
  const x = verdict(copy, lint);
  const bad = x.faults.filter((f) => f.level === 'bad');
  const more = { ...x, bad: bad.length, warn: x.faults.filter((f) => f.level === 'warn').length };
  if (bad.length) return { state: 'faults', label: `${bad.length} to fix`, ...more };
  if (x.waiting.length) return { state: 'approve', label: `${x.waiting.length} waiting for your approval`, ...more };
  if (x.moment && !copy.moment_ok) return { state: 'timing', label: x.moment.until ? `approved, held until ${x.moment.until}` : 'show has passed', ...more };
  return { state: 'ready', label: 'approved and ready', ...more };
}
export { readCopy };
