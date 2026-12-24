// Checks every claim in the written copy against the page it names (docs/outreach/copy-engine-plan.md 1.2): fetches the
// page, looks for the words that prove the claim, and stores the line they were found in with today's date. Not found
// means "not checked", with the reason; it is never guessed and no answer engine is asked.
//   node scripts/verify-copy.js [slug ...] [--recheck]     (expired claims are always checked again; --recheck: all of them)
// What is looked for, in this order: claim.look_for (a list; every item must be on the page), else the evidence as
// written. A date (2027-02-10, or a range 2027-02-10/2027-02-11) is found in any common spelling.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../src/settings.js';
import { readPage } from '../src/accounts/page-read.js';
import { norm } from '../src/accounts/html-text.js';
import { copyPath, writeJson, expiryOf } from '../src/outreach/copyfile.js';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const ISO = /^(\d{4})-(\d\d)-(\d\d)(?:\/(\d{4})-(\d\d)-(\d\d))?$/;

/** does this normalised line give the date (or range)? The year may be missing from the line if the page has it nearby. */
function dateIn(line, iso) {
  const [, y, m, d, , m2, d2] = iso.match(ISO);
  const mon = (x) => `(?:${MONTHS[x - 1]}|${MONTHS[x - 1].slice(0, 3)}${x === 9 ? '|sept' : ''})`;
  const n = (x) => `0?${Number(x)}(?:st|nd|rd|th)?`;
  const M = mon(Number(m));
  const forms = d2
    ? [`${n(d)}(?: ${M})?(?: (?:to|and|until|through))? ${n(d2)} (?:of )?${mon(Number(m2))}`, `${M} ${n(d)}(?: (?:to|and|until|through))?(?: ${mon(Number(m2))})? ${n(d2)}`]
    : [`${n(d)} (?:of )?${M}`, `${M} ${n(d)}`, `${n(d)}(?: (?:to|and|until|through))? ${n(Number(d) + 1)} (?:of )?${M}`, `${M} ${n(d)} (?:(?:to|and) )?\\d+`];
  const num = [`${n(d)} ${n(m)} ${y}`, `${y} ${m} ${d}`];
  const re = new RegExp(`(?:^| )(?:${[...forms, ...num].join('|')})(?: |$)`);
  return re.test(line) ? (new RegExp(`(?:^| )${y}(?: |$)`).test(line) ? 2 : 1) : 0;
}

/** the line on the page that shows `needle`, or null */
export function findOn(page, needle) {
  const rows = [...page.lines, ...page.labels.map((l) => `${l} (picture label)`)];
  if (ISO.test(needle)) {
    let near = null;
    for (const [i, l] of rows.entries()) {
      const hit = dateIn(norm(l), needle);
      if (hit === 2) return l;
      if (hit === 1 && !near && rows.slice(Math.max(0, i - 3), i + 4).some((x) => x.includes(needle.slice(0, 4)))) near = rows.slice(Math.max(0, i - 1), i + 3).join(' · ');
    }
    if (near) return near;
    // dates split over several short lines ("10 - 11" / "FEB" / "2027")
    for (let i = 0; i < page.lines.length; i++) {
      const three = page.lines.slice(i, i + 4);
      if (three.every((x) => x.length < 40) && dateIn(norm(three.join(' ')), needle) === 2) return three.join(' ');
    }
    return null;
  }
  const n = norm(needle);
  if (!n) return null;
  const hits = rows.filter((l) => (' ' + norm(l) + ' ').includes(' ' + n + ' ')).sort((a, b) => a.length - b.length);
  if (hits.length) return hits.find((l) => l.length >= 12) ?? hits[0];
  for (let i = 0; i < page.lines.length; i++) {
    const two = page.lines.slice(i, i + 3).join(' ');
    if (two.length < 500 && (' ' + norm(two) + ' ').includes(' ' + n + ' ')) return two;
  }
  return null;
}
const around = (line, needle) => {
  if (line.length <= 240) return line;
  const at = Math.max(0, line.toLowerCase().indexOf(String(needle).toLowerCase()) - 80);
  return line.slice(at, at + 240);
};

export async function verifyClaim(c) {
  if (c.kind === 'derived') return { derived: true };
  if (!/^https?:/.test(c.source ?? '')) return { why: 'the source is not a web page' };
  const page = await readPage(c.source);
  if (!page.ok) return { why: page.why, later: true };
  const wanted = c.look_for?.length ? c.look_for : [c.evidence].filter(Boolean);
  if (!wanted.length) return { why: 'nothing to look for: add look_for or evidence' };
  const found = [];
  for (const w of wanted) {
    const l = findOn(page, w);
    if (!l) return page.thin ? { why: 'the page needs rendering and could not be rendered now: run this again', later: true } : { why: `not on the page: ${w}` };
    found.push(around(l, w));
  }
  return { evidence: [...new Set(found)].join(' | ').slice(0, 600), via: page.via };
}

async function main() {
  const args = process.argv.slice(2);
  const recheck = args.includes('--recheck');
  const only = args.filter((a) => !a.startsWith('--'));
  const slugs = readdirSync(path.join(root, 'data', 'copy')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter((s) => !only.length || only.includes(s));
  const today = new Date().toISOString().slice(0, 10);
  let ok = 0;
  let not = 0;
  for (const slug of slugs) {
    const copy = JSON.parse(readFileSync(copyPath(slug), 'utf8'));
    if (!copy.claims?.length) continue;
    const list = [];
    for (const c of copy.claims) {
      if (c.kind === 'derived' || (c.verified_at && !recheck && !(c.expires_on && c.expires_on < today)) || (c.verified_by === 'owner' && !/^https?:/.test(c.source ?? ''))) continue;
      const r = await verifyClaim(c);
      if (r.evidence) {
        Object.assign(c, { evidence: r.evidence, seen_at: today, verified_at: today, verified_by: 'fetch', expires_on: expiryOf(c, copy) });
        delete c.why_not;
        ok++;
      } else if (c.verified_by === 'owner') continue; // the owner looked: a page the machine cannot read does not undo that
      else if (r.later && c.verified_at) list.push(`  .. ${c.id} not re-checked (${r.why}); the check of ${c.verified_at} stands until ${c.expires_on}`);
      else {
        Object.assign(c, { verified_at: null, verified_by: null, why_not: r.why });
        not++;
      }
      list.push(`  ${r.evidence ? 'ok ' : '-- '} ${c.id} ${c.says}\n       ${r.evidence ? `"${r.evidence.slice(0, 160)}"` : r.why}`);
    }
    // worked-out claims stand when everything they were worked out from stands
    for (const c of copy.claims.filter((x) => x.kind === 'derived')) {
      const from = (c.from ?? []).map((id) => copy.claims.find((x) => x.id === id));
      const good = from.length && from.every((x) => x?.verified_at);
      Object.assign(c, { verified_at: good ? today : null, verified_by: good ? 'derived' : null, expires_on: good ? expiryOf(c, copy) : null });
      if (good) delete c.why_not;
      else c.why_not = `rests on ${(c.from ?? []).join(', ') || 'nothing'}, not all checked`;
      list.push(`  ${good ? 'ok ' : '-- '} ${c.id} ${c.says} (worked out from ${(c.from ?? []).join(', ')})`);
    }
    if (list.length) {
      writeJson(copyPath(slug), copy);
      console.log(`${copy.name}\n${list.join('\n')}`);
    }
  }
  console.log(`\n${ok} found on their page, ${not} not`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.join(root, 'scripts', 'verify-copy.js')) await main();
