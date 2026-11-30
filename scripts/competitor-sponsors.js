// Sponsor-gap lists for the approved Focus accounts: who sponsors or exhibits at a rival event but is not known as a
// sponsor / exhibitor of the account's own event. For each account: (1) its three most direct rival events, (2) the
// companies named as sponsors / exhibitors of each rival's latest edition, (3) the ones we do not already hold for the
// account. Evidence: Exa answers with sources. Output data/dossiers/<slug>.competitors.json (shown on the account
// brief). Only public event names are sent out.
//   node scripts/competitor-sponsors.js [--only company/key] [--redo]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../src/settings.js';

const imp = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href);
const as = await imp('accounts/store.js');
const rs = await imp('accounts/research.js');
const cs = await imp('company-store.js');
const key = JSON.parse(readFileSync(path.join(root, 'data', 'secrets.json'), 'utf8')).exa;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (n) => {
  const i = process.argv.indexOf(n);
  return i >= 0 ? process.argv[i + 1] : null;
};
const slug = (k) => k.replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-');
const norm = (s) => String(s ?? '').toLowerCase().replace(/\b(ltd|limited|llc|inc|gmbh|plc|corp|corporation|co|the|group|holdings)\b/g, ' ').replace(/[^a-z0-9]+/g, '');

async function answer(q) {
  for (let t = 0; t < 2; t++) {
    try {
      const r = await fetch('https://api.exa.ai/answer', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ query: q, text: false }), signal: AbortSignal.timeout(90000) });
      if (!r.ok) throw new Error(`Exa ${r.status}`);
      const j = await r.json();
      return { text: j.answer ?? '', citations: (j.citations ?? []).slice(0, 4).map((c) => ({ title: c.title, url: c.url })) };
    } catch (e) {
      if (t) return { text: '', citations: [], error: e.message };
      await sleep(3000);
    }
  }
}
const list = (t) => [...new Set(String(t).replace(/\[\d+\]/g, '').split(/[,;\n]/).map((x) => x.replace(/^[-*\d.\s]+/, '').replace(/\.$/, '').trim()).filter((x) => x && x.length < 60 && !/^(none|n\/a|unknown|the |i |sorry|there)/i.test(x)))];

const only = arg('--only');
const keys = only ? [only] : as.db.prepare(`SELECT company_key FROM accounts WHERE tier = 'focus' AND decision = 'approved' ORDER BY rank`).all().map((x) => x.company_key);
for (const k of keys) {
  const file = path.join(root, 'data', 'dossiers', slug(k) + '.competitors.json');
  if (existsSync(file) && !process.argv.includes('--redo')) continue;
  const c = cs.db.prepare('SELECT name, website, tagline FROM companies WHERE company_key = ?').get(k);
  if (!c) continue;
  const label = `${c.name}${c.website ? ` (${c.website.replace(/^https?:\/\//, '').replace(/\/$/, '')})` : ''}${c.tagline ? ` — ${c.tagline.slice(0, 110)}` : ''}`;
  console.log('researching', label);
  const rivalsA = await answer(`Name the 3 most direct competing events or conferences to ${label} that compete for the same sponsors and exhibitors. Reply with only the event names, separated by commas.`);
  const rivals = list(rivalsA.text).slice(0, 3);
  const ours = new Set(rs.dossier(k).orgs.map((o) => norm(o.org_name ?? o.org_key)));
  const out = { company_key: k, name: c.name, at: new Date().toISOString(), rivals: [] };
  for (const r of rivals) {
    const a = await answer(`List up to 15 companies that sponsored or exhibited at the most recent edition of ${r}. Reply with only company names, separated by commas.`);
    const names = list(a.text).slice(0, 15);
    out.rivals.push({ rival: r, sponsors: names, new: names.filter((n) => !ours.has(norm(n))), citations: a.citations });
    console.log('  ', r, names.length, 'names,', out.rivals.at(-1).new.length, 'new');
    await sleep(800);
  }
  const seen = new Map();
  for (const r of out.rivals) for (const n of r.new) if (!seen.has(norm(n))) seen.set(norm(n), { name: n, at: [] });
  for (const r of out.rivals) for (const n of r.new) seen.get(norm(n)).at.push(r.rival);
  out.gap = [...seen.values()].sort((x, y) => y.at.length - x.at.length);
  writeFileSync(file, JSON.stringify(out, null, 1));
}
console.log('done');
