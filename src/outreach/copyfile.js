// The two things the owner records about written copy (docs/outreach/copy-engine-plan.md 3.4 and 5.1): "I approve this
// wording" and "I checked this fact myself". Both are written into data/copy/<slug>.json, next to what they are about.
// Question templates (config/outreach.json) have no copy file: their approvals live in data/copy-approvals.json.
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
const { fingerprint, kindOfId } = await import('./rules.js' + new URL(import.meta.url).search);

const OWNER = 'owner';
const now = () => new Date().toISOString();
export const slugOf = (k) => String(k).replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-');
export const copyPath = (slug) => path.join(root, 'data', 'copy', `${slugOf(slug)}.json`);
export function readCopy(slug) {
  try {
    return JSON.parse(readFileSync(copyPath(slug), 'utf8'));
  } catch {
    return null;
  }
}
export function writeJson(file, value) {
  writeFileSync(file + '.tmp', JSON.stringify(value, null, 2));
  renameSync(file + '.tmp', file); // never a half-written copy file
}

/** every stored text in a version 3 file, with its id and where it sits */
export function textsOf(copy) {
  if (copy?.version !== 3) return [];
  return [
    ...Object.entries(copy.messages ?? {}).flatMap(([role, list]) => (list ?? []).map((m) => ({ ...m, role, kind: 'message' }))),
    ...(copy.people ?? []).filter((p) => p.text).map((p) => ({ ...p, id: p.id ?? `p-${p.person_key}`, role: 'person', kind: 'message' })),
    // this account's own follow-ups, instead of the templates per role: follow_ups { 'follow-up-1': { text, uses }, 'follow-up-2': { text } }
    ...Object.entries(copy.follow_ups ?? {}).filter(([, m]) => m?.text).map(([id, m]) => ({ ...m, id, role: 'follow_up', kind: kindOfId(id) })),
    ...(copy.delivery?.text ? [{ ...copy.delivery, id: 'delivery', role: 'delivery', kind: 'delivery' }] : []),
  ];
}

/** b: { slug, id, fp } for account copy, or { template: 'seller:1', variant: 0 } for a question template,
 *  or { template: 'dm:follow-up-1', variant: 0 } for a follow-up; undo: take it back */
export function approve(b = {}) {
  if (b.template) {
    const cfg = JSON.parse(readFileSync(path.join(root, 'config', 'outreach.json'), 'utf8'));
    const [group, step] = String(b.template).split(':');
    const text = (/^follow-up-/.test(step) ? cfg.followUps : cfg.templates)?.[group]?.[step]?.[Number(b.variant)];
    if (!text) return { ok: false, error: 'that question is no longer in config/outreach.json' };
    const file = path.join(root, 'data', 'copy-approvals.json');
    const all = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    if (b.undo) delete all[fingerprint(text)];
    else all[fingerprint(text)] = { by: OWNER, at: now(), text };
    writeJson(file, all);
    return { ok: true };
  }
  const copy = readCopy(b.slug ?? '');
  const m = textsOf(copy).find((x) => x.id === b.id);
  if (!m) return { ok: false, error: 'no such message in the copy file' };
  const fp = fingerprint(m.text);
  if (b.fp && b.fp !== fp) return { ok: false, error: 'the wording changed since this page loaded: reload and read it again' };
  const a = { by: null, at: null, ids: [], texts: {}, ...(copy.approved ?? {}) };
  a.ids = a.ids.filter((x) => x !== m.id);
  a.texts = { ...(a.texts ?? {}) };
  delete a.texts[m.id];
  if (!b.undo) {
    a.ids.push(m.id);
    a.texts[m.id] = fp;
    a.by = OWNER;
    a.at = now();
  }
  copy.approved = a;
  writeJson(copyPath(b.slug), copy);
  return { ok: true, approved: a.ids };
}

const LIFE = { news: 45, status: 14, price: 60, count: 60, quote: 180, name_at_event: 180, description: 180 };
/** when a claim stops being usable: dates and venues when the event starts, the rest a set time after it was last seen.
 *  A derived claim lives as long as the shortest-lived claim it was worked out from (c.from: ids). */
export function expiryOf(c, copy, seen = new Date()) {
  if (c.kind === 'derived') {
    const from = (c.from ?? []).map((id) => (copy.claims ?? []).find((x) => x.id === id)?.expires_on).filter(Boolean).sort();
    return from[0] ?? null;
  }
  if (c.kind === 'date' || c.kind === 'venue') return c.event_on ?? copy.event?.starts_on ?? null;
  return new Date(seen.getTime() + (LIFE[c.kind] ?? 60) * 86400000).toISOString().slice(0, 10);
}

/** "I checked this": the owner looked at the source and confirms the fact */
export function confirmClaim({ slug, id } = {}) {
  const copy = readCopy(slug ?? '');
  const c = (copy?.claims ?? []).find((x) => x.id === id);
  if (!c) return { ok: false, error: 'no such claim' };
  const d = now().slice(0, 10);
  Object.assign(c, { seen_at: d, verified_at: d, verified_by: OWNER, expires_on: expiryOf(c, copy) });
  delete c.why_not;
  writeJson(copyPath(slug), copy);
  return { ok: true, claim: c };
}
