// Market view (no LinkedIn pages), from the account research:
//   1. Selling windows — every Focus / Watch account's upcoming events by weeks away; 12–40 weeks out is when
//      sponsor and exhibitor sales peak, so that's when outbound help is worth most to them.
//   2. Shared buyers — organisations that sponsor, exhibit at or partner with several events we track: the market's
//      repeat buyers (lookalike seeds for campaigns, and proof of market knowledge in our own pitch).
//   GET /accounts/market  (src/web.js)
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const WEEK = 7 * 86400000;

export async function market() {
  const [rs, as, cs, poolM] = await Promise.all([fresh('accounts/research.js'), fresh('accounts/store.js'), fresh('company-store.js'), fresh('accounts/pool.js')]);
  const meta = as.all();
  const companies = new Map((await cs.allCompanies()).map((c) => [c.company_key, c]));
  const sweet = poolM.config().timing?.sweetWeeks ?? [12, 40];
  const today = new Date().toISOString().slice(0, 10);
  const events = rs.db.prepare('SELECT * FROM editions WHERE starts_on >= ? ORDER BY starts_on').all(today)
    .map((e) => ({ ...e, weeks: Math.round((new Date(e.starts_on) - Date.now()) / WEEK), company: companies.get(e.company_key)?.name ?? e.company_key, tier: meta.get(e.company_key)?.tier ?? 'explore', owner: meta.get(e.company_key)?.owner ?? null, rank: meta.get(e.company_key)?.rank ?? null }))
    .filter((e) => e.weeks <= 104);
  // one row per account and date (an event found under several names): the longest name, the others as aliases
  const one = new Map();
  for (const e of events) {
    const k = `${e.company_key}|${e.starts_on}`;
    const o = one.get(k);
    if (!o) one.set(k, { ...e, aliases: [] });
    else if (e.name.length > o.name.length) one.set(k, { ...e, aliases: [...o.aliases, o.name] });
    else o.aliases.push(e.name);
  }
  events.splice(0, events.length, ...one.values());
  // shared buyers: the same organisation at 2+ accounts (sponsor / exhibitor / partner; posts' plain mentions excluded)
  const rows = rs.db.prepare(`SELECT org_key, org_name, role, company_key FROM orgs WHERE role IN ('sponsor', 'exhibitor', 'partner')`).all();
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.org_key)) by.set(r.org_key, { name: r.org_name, roles: new Set(), at: new Set() });
    const o = by.get(r.org_key);
    o.roles.add(r.role);
    o.at.add(r.company_key);
    if ((r.org_name ?? '').length > (o.name ?? '').length && !/^[a-z0-9-]+$/.test(r.org_name)) o.name = r.org_name;
  }
  // sister shows (co-located, same organiser, or duplicate company records) share most of their buyers: accounts whose
  // buyer lists overlap by a quarter or more (Jaccard) are one event family, counted once
  const sets = new Map();
  for (const r of rows) {
    if (!sets.has(r.company_key)) sets.set(r.company_key, new Set());
    sets.get(r.company_key).add(r.org_key);
  }
  const parent = new Map([...sets.keys()].map((k) => [k, k]));
  const find = (k) => (parent.get(k) === k ? k : (parent.set(k, find(parent.get(k))), parent.get(k)));
  const keys = [...sets.keys()];
  for (let i = 0; i < keys.length; i++)
    for (let j = i + 1; j < keys.length; j++) {
      const A = sets.get(keys[i]);
      const B = sets.get(keys[j]);
      let inter = 0;
      for (const x of A) if (B.has(x)) inter++;
      const sameName = (companies.get(keys[i])?.name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '') === (companies.get(keys[j])?.name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (sameName || (Math.min(A.size, B.size) >= 5 && inter / (A.size + B.size - inter) >= 0.25)) parent.set(find(keys[i]), find(keys[j]));
    }
  const shared = [...by.values()]
    .map((o) => ({ name: o.name, roles: [...o.roles], at: new Set([...o.at].map(find)).size, events: [...new Set([...o.at].map((k) => companies.get(k)?.name ?? k))] }))
    .filter((o) => o.at >= 2)
    .sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
  const totals = { orgs: by.size, accounts: new Set(rows.map((r) => r.company_key)).size };
  return { events, shared, totals, sweet };
}

export async function html() {
  const m = await market();
  const [s0, s1] = m.sweet;
  const inWin = m.events.filter((e) => e.weeks >= s0 && e.weeks <= s1 && e.tier !== 'explore');
  const maxW = Math.max(52, ...m.events.map((e) => e.weeks));
  const tl = (e) => `<span class="tl"><span class="win" style="left:${(s0 / maxW) * 100}%;width:${((s1 - s0) / maxW) * 100}%"></span><b style="left:${(Math.max(0, e.weeks) / maxW) * 100}%"></b></span>`;
  const row = (e) => `<tr><td><a href="/accounts/brief?key=${encodeURIComponent(e.company_key)}" target="_blank" rel="noopener">${esc(e.company)}</a> <span class="mute">${esc(e.tier)}${e.rank ? ' #' + e.rank : ''}${e.owner ? ' · ' + esc(e.owner) : ''}</span></td><td>${esc(e.name)}${e.aliases?.length ? `<div class="mute">also: ${esc(e.aliases.join(' · '))}</div>` : ''}</td><td class="n">${esc(e.starts_on)}</td><td class="n">${e.weeks}</td><td>${tl(e)}</td></tr>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Market</title>
<style>
:root { --bg:#f4f5f7; --card:#fff; --ink:#18202c; --mute:#5d6878; --line:#e1e5eb; --accent:#0a66c2; --soft:#e8f1fb; --none:#e9ecf0; --win:#cfe3f8; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg:#0f1217; --card:#181d25; --ink:#e7eaf0; --mute:#9aa5b5; --line:#29303b; --accent:#62acff; --soft:#17283d; --none:#232a35; --win:#1d3a5c; } }
:root[data-theme="dark"] { --bg:#0f1217; --card:#181d25; --ink:#e7eaf0; --mute:#9aa5b5; --line:#29303b; --accent:#62acff; --soft:#17283d; --none:#232a35; --win:#1d3a5c; }
* { box-sizing:border-box; } body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.5 "Segoe UI", system-ui, sans-serif; }
main { max-width:1100px; margin:0 auto; padding:16px 16px 60px; } h1 { font-size:20px; margin:0 0 4px; }
h2 { font-size:12px; text-transform:uppercase; letter-spacing:.06em; color:var(--mute); margin:0 0 10px; }
section { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px 16px; margin-top:14px; overflow-x:auto; }
a { color:var(--accent); text-decoration:none; } .mute { color:var(--mute); font-size:12px; }
table { width:100%; border-collapse:collapse; font-size:13px; } th { text-align:left; color:var(--mute); font-weight:600; font-size:12px; padding:5px 8px; white-space:nowrap; }
td { padding:6px 8px; border-top:1px solid var(--line); vertical-align:middle; } .n { text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }
.tl { position:relative; display:inline-block; width:180px; height:10px; background:var(--none); border-radius:5px; vertical-align:middle; }
.tl .win { position:absolute; top:0; height:10px; background:var(--win); } .tl b { position:absolute; top:-2px; width:3px; height:14px; margin-left:-1px; background:var(--accent); border-radius:2px; }
</style></head><body><main>
<a href="/accounts">← Accounts</a>
<h1>Market</h1><div class="mute">From the account research (LinkedIn posts and company websites). The shaded band on each timeline is the selling window, ${s0}–${s1} weeks before the event.</div>
<section><h2>In the selling window now: Focus and Watch (${inWin.length})</h2>${inWin.length ? `<table><tr><th>Account</th><th>Event</th><th class="n">Starts</th><th class="n">Weeks</th><th>Timeline</th></tr>${inWin.map(row).join('')}</table>` : '<p class="mute">No Focus or Watch event in the window yet: dates come in as research runs.</p>'}</section>
<section><h2>All upcoming events we know (${m.events.length})</h2>${m.events.length ? `<table><tr><th>Account</th><th>Event</th><th class="n">Starts</th><th class="n">Weeks</th><th>Timeline</th></tr>${m.events.map(row).join('')}</table>` : '<p class="mute">None yet.</p>'}</section>
<section><h2>Shared buyers: organisations at 2+ independent events we track (sister shows count once) (${m.shared.length} of ${m.totals.orgs} organisations, from ${m.totals.accounts} accounts)</h2>${m.shared.length ? `<table><tr><th>Organisation</th><th class="n">Events</th><th>Role</th><th>Where</th></tr>${m.shared.slice(0, 200).map((o) => `<tr><td><b>${esc(o.name)}</b></td><td class="n">${o.at}</td><td class="mute">${esc(o.roles.join(', '))}</td><td class="mute">${esc(o.events.slice(0, 5).join(' · '))}${o.events.length > 5 ? ' …' : ''}</td></tr>`).join('')}</table>` : '<p class="mute">None yet.</p>'}</section>
</main><script src="/nav.js" defer></script></body></html>`;
}
