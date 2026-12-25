// Builds the list our messages offer: companies seen at comparable shows and not found among the account's own
// exhibitors, sponsors and partners, each with the page it was seen on (docs/outreach/copy-engine-plan.md section 7).
//   node scripts/build-gap-list.js <slug> [slug ...]
// Input   data/assets/<slug>.sources.json, written by whoever prepares the account:
//           { event, own: [page, ...], own_note, rivals: [{ name, pages: [page, ...] }], prefer: [names, best first], only: true (nothing outside prefer),
//             drop: [names], own_unknown: true (the account does not publish its exhibitors, so the file says some may already be theirs) }
//         page = a URL, or { url, take, names } where `take` says how to read every company off the page:
//           "profile"  picture labels "Exhibitor profile image for X"      "after:TEXT"  every line after that heading, stand numbers dropped
//           "before:TEXT"  the line just above each line starting with TEXT   "links:REGEX"  the text of links whose address matches
//           "logo"  picture labels "X logo"      "booth"  lines like "Company • Booth# F12"      "country"  the line above each country name      "linktext:REGEX"  the text of links whose address matches
//           "names"  only look for the names given
//         own_files: ["data/assets/x.own.json"] = the account's exhibitors read earlier from a directory that only pages by clicking: { source, read_at, companies: [{ name }] }
//         {az} in a URL is read once per letter, {1-9} once per number.
//         Without a sources file: the rivals and their citation pages in data/dossiers/<slug>.competitors.json.
// Output  data/assets/<slug>.gap.json (every candidate and its verdict), .gap.md and .gap.csv (what is sent), and the
//         `asset` entry of data/copy/<slug>.json when that file is version 3.
// Only public event pages are read; LinkedIn never is. A name that is not on a rival's page is dropped, never guessed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../src/settings.js';
import { readPage } from '../src/accounts/page-read.js';
import { norm, normOrg } from '../src/accounts/html-text.js';
import { as_db } from '../src/accounts/_db.js';
import { copyPath, readCopy, writeJson, slugOf } from '../src/outreach/copyfile.js';

const MAX = Number(process.env.GAP_MAX) || 40;
const dir = path.join(root, 'data', 'assets');
mkdirSync(dir, { recursive: true });
const readJson = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null);
const VENDORS = /(rocketsdr|10times|visitorslist|kokoquest|expocaptive|lensmor|conferencedatabase|leadline|theexpoadvisor|promptprospect|tradeshowintel|exhibitorlens|getonsite|linkedin|facebook|instagram|bouncewatch|eventmarketingsoftware)\./i;
const STAND = /^(?:[A-Z]{0,3}[- ]?\d[\d-]*[A-Z]{0,2}|MP\d+|TBC|Sponsor|Booth|Stand)$/i;
// too general to be a company on their own, or never a prospect for a sponsor list
const NOT_A_COMPANY = /^(?:name|booth|company name|exhibitors?|sponsors?|partners?|media partners?|home|contact( us)?|loading|search|view profile.*|return to .*|privacy policy|terms.*|press|n\/a|tbc|yes|no)$/i;
const POOR_FIT = /\b(universit|college|school of|embassy|ministry|government of|association|society|federation|institute|foundation|council|magazine|media group|exhibition stands?|stand build|event services)\b/i;

const COUNTRY = /^(United States|USA|Canada|United Kingdom|Ireland|France|Germany|Italy|Spain|Portugal|Belgium|Netherlands|Poland|Switzerland|Austria|Sweden|Denmark|Turkey|China|Hong Kong|Taiwan|Japan|South Korea|India|Mexico|Brazil)$/i;
const expand = (u) => {
  if (u.includes('{az}')) return [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => u.replace('{az}', c)).concat(u.replace('{az}', '0-9'));
  const m = u.match(/\{(\d+)-(\d+)\}/);
  return m ? Array.from({ length: m[2] - m[1] + 1 }, (x, i) => u.replace(m[0], String(Number(m[1]) + i))) : [u];
};
const clean = (s) => s.replace(/^Exhibitor profile image for /i, '').replace(/\s+logo$/i, '').replace(/\s*[•|]\s*Booth.*$/i, '').replace(/\s+/g, ' ').trim();
const usable = (n) => n.length >= 2 && n.length <= 70 && !STAND.test(n) && !NOT_A_COMPANY.test(n) && /\p{L}/u.test(n) && n.split(' ').length <= 9 && (n.match(/(?:^| )\S(?= |$)/g) ?? []).length <= 3 && !/[\x00-\x1f;×]|^(co host|user account|join|calendar of|log in|main navigation|trade shows|programs|header)|page header|page photo|^images?$|\.image$/i.test(n);

function fromLink(l) {
  const words = norm(l.href.split('/').filter(Boolean).pop().replace(/-\d+$/, '').replace(/-/g, ' ')).split(' ');
  const parts = l.t.split(' ');
  for (let i = 0; i < parts.length; i++) { // the part of the link text that spells the address
    if (norm(parts[i]).split(' ')[0] !== words[0]) continue;
    const rest = parts.slice(i).join(' ');
    if (norm(rest).replace(/ /g, '').startsWith(words.join('').slice(0, 12))) {
      let out = '';
      for (const p of parts.slice(i)) {
        if (norm(out).replace(/ /g, '').length >= words.join('').length) break;
        out += (out ? ' ' : '') + p;
      }
      return clean(out);
    }
  }
  return words.map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/** every company a page lists, read the way `take` says */
function companiesOn(page, take = '') {
  if (take === 'profile') return page.labels.filter((l) => /^Exhibitor profile image for /i.test(l)).map(clean).filter(usable);
  const [how, text] = take.split(/:(.*)/s);
  if (how === 'after') {
    const i = page.lines.findIndex((l) => l === text);
    const end = page.lines.findIndex((l, k) => k > i && /^(return to top|follow us|quick links|privacy policy)$/i.test(l));
    return i < 0 ? [] : page.lines.slice(i + 1, end < 0 ? undefined : end).map(clean).filter(usable);
  }
  if (how === 'before') return page.lines.filter((l, k) => (page.lines[k + 1] ?? '').startsWith(text)).map(clean).filter(usable);
  // the address names the company ("/exhibitors/alexir-partnership-241057/"); the link text carries stand and hall around it
  if (how === 'links') return page.links.filter((l) => new RegExp(text).test(l.href)).map((l) => fromLink(l)).filter(usable);
  if (how === 'linktext') return page.links.filter((l) => new RegExp(text, 'i').test(l.href)).map((l) => clean(l.t)).filter(usable);
  if (take === 'country') return page.lines.filter((l, k) => COUNTRY.test(page.lines[k + 1] ?? '')).map(clean).filter((n) => usable(n) && !COUNTRY.test(n));
  if (take === 'booth') return page.lines.filter((l) => /[•|]\s*Booth/i.test(l)).map(clean).filter(usable);
  if (take === 'logo') return page.labels.filter((l) => / logo$/i.test(l) && !/^(site|footer|header|event)/i.test(l)).map(clean).filter(usable);
  if (how === 'labels') return page.labels.filter((l) => !/[()]|\b[0-9a-f]{8,}\b|\d{3,}|\blogo\b|[_@]/i.test(l)).map(clean).filter(usable);
  return [];
}

/** read all pages of one source: { url, page, names: [...] }[] and what failed */
async function readAll(list) {
  const jobs = (list ?? []).flatMap((p) => {
    const s = typeof p === 'string' ? { url: p } : p;
    return expand(s.url).map((url) => ({ ...s, url }));
  });
  const out = await Promise.all(jobs.map(async (j) => ({ ...j, page: await readPage(j.url) })));
  return {
    ok: out.filter((x) => x.page.ok).map((x) => ({ url: x.url, page: x.page, names: [...new Set([...companiesOn(x.page, x.take), ...(x.names ?? [])])] })),
    failed: out.filter((x) => !x.page.ok || x.page.thin).map((x) => `${x.url}: ${x.page.why ?? 'needs rendering and could not be rendered now'}`),
  };
}

/** the words around `name` on the page, or null when it is not there */
function seenOn(page, name) {
  const n = normOrg(name);
  if (n.length < 2) return null;
  const hit = [...page.lines, ...page.labels].filter((l) => (' ' + normOrg(l) + ' ').includes(' ' + n + ' ')).sort((a, b) => a.length - b.length)[0];
  if (hit) return clean(hit).slice(0, 160);
  const tight = n.replace(/ /g, '');
  return tight.length >= 6 ? page.labels.find((l) => norm(l).replace(/ /g, '').includes(tight)) ?? null : null; // logo file names run together
}

// "already with them" is judged loosely on purpose: offering a company they already have is the one mistake that shows
const COMMON = new Set('american canadian national international global concrete construction systems solutions services products technologies technology group industries equipment supply packaging logistics digital advanced precision general united first north south east west europe european africa african food foods health healthcare medical smart retail cloud data world express digital creative green blue'.split(' '));
function alreadyIn(own, name) {
  const n = normOrg(name);
  const first = n.split(' ').find((w) => w.length >= 5 && !COMMON.has(w));
  const tight = n.replace(/ /g, '');
  for (const o of own) {
    if (o.n === n || (' ' + o.n + ' ').includes(' ' + n + ' ') || (o.n.length >= 5 && (' ' + n + ' ').includes(' ' + o.n + ' '))) return o;
    if (tight.length >= 6 && o.tight.includes(tight)) return o;
    if (first && (' ' + o.n + ' ').startsWith(' ' + first + ' ') && n.startsWith(first)) return o;
  }
  return null;
}

async function build(slug) {
  const key = readCopy(slug)?.company_key ?? `company/${slug}`;
  const cmp = readJson(path.join(root, 'data', 'dossiers', `${slug}.competitors.json`));
  const src = readJson(path.join(dir, `${slug}.sources.json`)) ?? {
    rivals: (cmp?.rivals ?? []).map((r) => ({ name: r.rival, pages: (r.citations ?? []).map((c) => c.url).filter((u) => !VENDORS.test(u)) })),
  };
  const [ownRead, ...rivalRead] = await Promise.all([readAll(src.own), ...(src.rivals ?? []).map((r) => readAll(r.pages))]);
  // an own page that did not open proves nothing about who is missing from it
  if (ownRead.failed.length && !src.own_unknown) return `${slug}: not built, their own page could not be read (${ownRead.failed.join(' | ')}). Run it again.`;
  // everything the account already has: its own pages read today, plus what the research store holds
  const own = [];
  const addOwn = (name, from) => {
    const n = normOrg(name);
    if (n.length >= 2 && n.length <= 90) own.push({ n, tight: n.replace(/ /g, ''), name, from });
  };
  for (const p of ownRead.ok) for (const t of [...p.names, ...p.page.lines.filter((l) => l.length <= 80), ...p.page.labels]) addOwn(t, p.url);
  const files = (src.own_files ?? []).map((x) => readJson(path.join(root, x))).filter(Boolean);
  for (const x of files) for (const c of x.companies) addOwn(c.name, x.source);
  const held = as_db().prepare("SELECT org_name, url FROM orgs WHERE company_key = ? AND role IN ('exhibitor','sponsor','partner')").all(key);
  for (const o of held) addOwn(o.org_name ?? '', o.url ?? 'research store');

  const seen = new Map(); // normalised name -> { name, at: [{ rival, url, evidence }] }
  const rivals = src.rivals ?? [];
  const wanted = [...(src.prefer ?? []), ...(cmp?.gap ?? []).map((g) => g.name)];
  rivals.forEach((r, i) => {
    for (const p of rivalRead[i].ok) {
      for (const name of new Set([...p.names, ...wanted])) {
        const k = normOrg(name);
        if (!k || !usable(name)) continue;
        const listed = p.names.includes(name);
        const evidence = listed ? name : seenOn(p.page, name);
        if (!evidence) continue;
        if (!seen.has(k)) seen.set(k, { name, at: [] });
        const at = seen.get(k).at;
        if (!at.some((x) => x.rival === r.name)) at.push({ rival: r.name, url: p.url, evidence });
      }
    }
  });
  const prefer = new Map((src.prefer ?? []).map((n, i) => [normOrg(n), i]));
  const drop = new Set((src.drop ?? []).map(normOrg));
  const ranked = [...seen.entries()].sort((a, b) => (prefer.get(a[0]) ?? 999) - (prefer.get(b[0]) ?? 999) || b[1].at.length - a[1].at.length);
  const candidates = [];
  let kept = 0;
  for (const [k, c] of ranked) {
    if (src.only && !prefer.has(k)) continue;
    const mine = alreadyIn(own, c.name);
    const verdict = drop.has(k) ? 'dropped: poor fit' : POOR_FIT.test(c.name) && !prefer.has(k) ? 'dropped: not a buyer of stands' : mine ? 'already with them' : kept >= MAX ? null : 'on the list';
    if (!verdict) continue;
    if (verdict === 'on the list') kept++;
    candidates.push({ name: c.name, verdict, seen_at: c.at, ...(mine && verdict === 'already with them' ? { own: { name: mine.name, url: mine.from } } : {}), ...(src.sells?.[c.name] ? { sells: src.sells[c.name] } : {}) });
  }
  for (const n of wanted) if (usable(n) && !seen.has(normOrg(n))) candidates.push({ name: n, verdict: 'dropped: not found on a rival page', seen_at: [] });
  const list = candidates.filter((c) => c.verdict === 'on the list');
  const at = new Date().toISOString();
  const today = at.slice(0, 10);
  const event = src.event ?? readCopy(slug)?.event?.name ?? readCopy(slug)?.name ?? slug;
  const out = {
    company_key: key, event, built_at: at, n: list.length, rivals: rivals.map((r) => r.name),
    own_unknown: !!src.own_unknown, own_checked: { pages: [...ownRead.ok.map((p) => p.url), ...files.map((x) => x.source)], companies_read: ownRead.ok.reduce((t, p) => t + p.names.length, 0) + files.reduce((t, x) => t + x.companies.length, 0), held_from_research: held.length, note: src.own_note ?? null },
    failed: [...ownRead.failed, ...rivalRead.flatMap((r) => r.failed)],
    candidates,
  };
  writeJson(path.join(dir, `${slug}.gap.json`), out);
  const link = (u) => u.replace(/\|/g, '%7C');
  const sells = list.some((c) => c.sells);
  const against = ownRead.ok.length ? `the exhibitor, sponsor and partner names on your own pages on ${today}` : `the ${held.length} names we could find for you on ${today}`;
  writeFileSync(path.join(dir, `${slug}.gap.md`), [
    src.own_unknown ? `# Companies seen at shows comparable to ${event}` : `# Companies seen at comparable shows and not at ${event}`,
    '',
    `Taken from the public exhibitor and sponsor pages of ${rivals.map((r) => r.name).join(', ').replace(/, ([^,]+)$/, ' and $1')}, linked below${src.own_unknown ? `, on ${today}. Your own exhibitor list is not public at the moment, so some of these may already be yours.` : `, and checked against ${against}. Some may have signed since.`}${src.own_note ? ' ' + src.own_note : ''}`,
    '',
    `| Company | Seen at | Page |${sells ? ' What they sell |' : ''}`,
    `| --- | --- | --- |${sells ? ' --- |' : ''}`,
    ...list.map((c) => `| ${c.name.replace(/\|/g, '/')} | ${c.seen_at.map((s) => s.rival).join('; ')} | ${c.seen_at.map((s, i) => `[${i + 1}](${link(s.url)})`).join(' ')} |${sells ? ` ${c.sells ?? ''} |` : ''}`),
    '',
  ].join('\n'));
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  writeFileSync(path.join(dir, `${slug}.gap.csv`), '\ufeff' + [['company', 'seen_at', 'page', 'what_they_sell'].join(','), ...list.map((c) => [c.name, c.seen_at.map((s) => s.rival).join('; '), c.seen_at.map((s) => s.url).join(' '), c.sells ?? ''].map(q).join(','))].join('\r\n'));
  const copy = readCopy(slug);
  const asset = { file: `data/assets/${slug}.gap.md`, n: list.length, built_at: at, rivals: rivals.map((r) => r.name), top: list.slice(0, 12).map((c) => c.name) };
  if (copy?.version === 3) writeJson(copyPath(slug), { ...copy, asset });
  const count = (v) => candidates.filter((c) => c.verdict.startsWith(v)).length;
  return `${slug}: ${list.length} on the list (${list.filter((c) => c.seen_at.length > 1).length} at two or more shows) · ${count('already')} already with them · ${count('dropped')} dropped · own pages read: ${ownRead.ok.length}, companies on them ${out.own_checked.companies_read}, held ${held.length}\n   rivals: ${rivals.map((r, i) => `${r.name} ${rivalRead[i].ok.reduce((t, p) => t + p.names.length, 0)} read`).join(' · ')}\n   first: ${list.slice(0, 14).map((c) => `${c.name}${c.seen_at.length > 1 ? '*' : ''}`).join('; ')}${out.failed.length ? `\n   not read: ${out.failed.slice(0, 5).join(' | ')}` : ''}`;
}

const slugs = process.argv.slice(2).map(slugOf);
if (!slugs.length) console.log('node scripts/build-gap-list.js <slug> [slug ...]');
// accounts are independent (page-read.js spaces the requests to any one site), so they run side by side
for (const r of await Promise.allSettled(slugs.map(build))) console.log(r.status === 'fulfilled' ? r.value : `failed: ${r.reason?.stack ?? r.reason}`);
