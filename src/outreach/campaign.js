// The Focus 50 campaign on one page: the list (Focus accounts by rank), the research hook and give-first asset per
// account, and the written copy (data/copy/<slug>.json, docs/outreach/copy-playbook.md). Read-only; nothing is sent.
//   GET /campaign       the page
//   GET /campaign.csv   one row per message (account, sequence, step, person, text, voice note, sources) for sending by hand
import path from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const slug = (k) => String(k).replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-');
const DAY = 86400000;
const SEQ = { champion: 'Champion', dm: 'Decision-maker', route: 'Someone else on the team' };

function readJson(f) {
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

/** clean count of names on the gap list (drops answer-engine noise like "not an exhibitor list") */
function gapCount(key) {
  const j = readJson(path.join(root, 'data', 'dossiers', slug(key) + '.competitors.json'));
  if (!j) return { n: 0, rivals: [] };
  const ok = (j.gap ?? []).filter((g) => g.name && g.name.split(/\s+/).length <= 6 && !/\b(only|not|list|shown|information|organizer|sponsor info|n\/a)\b/i.test(g.name));
  return { n: ok.length, rivals: (j.rivals ?? []).map((r) => r.rival) };
}

export async function rows() {
  const [ladder, as] = await Promise.all([fresh('accounts/ladder.js'), fresh('accounts/store.js')]);
  const r = await ladder.compute({ include: 'all' });
  const meta = as.all();
  const byKey = new Map(r.accounts.map((a) => [a.company_key, a]));
  const focus = [...meta.values()].filter((m) => m.tier === 'focus').sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999));
  return focus.map((m) => {
    const a = byKey.get(m.company_key) ?? { name: m.company_key, people: [], need: {} };
    const copy = readJson(path.join(root, 'data', 'copy', slug(m.company_key) + '.json'));
    const next = a.need?.next_event;
    const people = a.people ?? [];
    return {
      key: m.company_key,
      rank: m.rank,
      approved: m.decision === 'approved',
      name: a.name,
      next: next ? { name: next.name, on: next.starts_on, weeks: Math.round((new Date(next.starts_on) - Date.now()) / (7 * DAY)) } : null,
      connected: people.filter((p) => p.state === 'accepted').length,
      pending: people.filter((p) => p.state === 'pending').length,
      known: people.length,
      gap: gapCount(m.company_key),
      copy,
    };
  });
}

export async function html() {
  const list = await rows();
  const withCopy = list.filter((x) => x.copy);
  const named = withCopy.reduce((t, x) => t + (x.copy.people ?? []).filter((p) => p.step1).length, 0);
  const gapNames = list.reduce((t, x) => t + x.gap.n, 0);
  const ready = list.reduce((t, x) => t + x.connected, 0);
  const facts = withCopy.reduce((t, x) => t + (x.copy.facts_used ?? []).length, 0);
  const steps = (s) => (s?.steps ?? []).map((st) => `<div class="st"><span class="n">${st.step}</span><div><div class="tx">${esc(st.text)}</div>${st.voice ? `<div class="vo">Voice note: ${esc(st.voice)}</div>` : ''}<div class="mu">${esc(st.purpose ?? '')} · ${String(st.text).length} chars</div></div></div>`).join('');
  const card = (x) => {
    const c = x.copy;
    const head = `<div class="hd"><span class="rk">#${x.rank ?? '—'}</span><a class="nm" href="/accounts/brief?key=${encodeURIComponent(x.key)}" target="_blank">${esc(x.name)}</a>${x.approved ? '<span class="tag ok">approved</span>' : '<span class="tag">provisional</span>'}<span class="sp"></span><span class="mu">${x.next ? `${esc(x.next.name)} · ${esc(x.next.on)} · <b>${x.next.weeks} weeks</b>` : 'next date not found'} · ${x.connected} connected · ${x.pending} pending · gap list ${x.gap.n}</span></div>`;
    if (!c) return `<article data-s="${esc((x.name ?? '').toLowerCase())}">${head}<p class="mu">Copy not written yet.</p></article>`;
    const first = c.sequences?.champion?.steps?.[0]?.text ?? '';
    const hold = c.hold ? `<div class="hold">On hold: ${esc(c.hold)}</div>` : '';
    const ppl = (c.people ?? []).filter((p) => p.step1);
    return `<article data-s="${esc(`${x.name} ${c.hook?.angle ?? ''} ${(c.people ?? []).map((p) => p.name).join(' ')}`.toLowerCase())}">${head}${hold}
<div class="hook"><b>${esc(c.hook?.angle ?? '')}</b> ${esc(c.hook?.summary ?? '')}</div>
${c.asset ? `<div class="mu"><b>Give first:</b> ${esc(c.asset.what)}</div>` : ''}
<div class="first"><span class="lbl">Message 1, champion</span>${esc(first)}</div>
<details><summary>All messages (${Object.keys(c.sequences ?? {}).length} sequences, ${ppl.length} written for named people${c.email ? ', email' : ''}) · ${(c.facts_used ?? []).length} sourced facts · ${(c.check_before_sending ?? []).length} checks</summary>
${Object.entries(c.sequences ?? {}).map(([k, s]) => `<h4>${esc(SEQ[k] ?? k)}: ${esc(s.who ?? '')}</h4>${steps(s)}`).join('')}
${ppl.length ? `<h4>Written for named people</h4>${ppl.map((p) => `<div class="st"><span class="n">1</span><div><div class="tx">${esc(p.step1)}</div><div class="mu">${esc(p.name)} · ${esc(p.role ?? '')}</div></div></div>`).join('')}` : ''}
${c.email ? `<h4>Email</h4><div class="st"><span class="n">@</span><div><div class="mu">Subject: ${esc(c.email.subject)}</div><div class="tx">${esc(c.email.body)}</div></div></div>` : ''}
${(c.facts_used ?? []).length ? `<h4>What the lines rest on</h4><ul>${c.facts_used.map((f) => `<li>${esc(f.id)}: ${esc(f.fact)} <span class="mu">(${/^https?:/.test(f.source) ? `<a href="${esc(f.source)}" target="_blank" rel="noopener">source</a>` : esc(f.source)}${f.verified ? '' : ', check before sending'})</span></li>`).join('')}</ul>` : ''}
${(c.check_before_sending ?? []).length ? `<h4>Check before sending</h4><ul>${c.check_before_sending.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
</details></article>`;
  };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Campaign · Focus 50</title><style>
:root { --bg:#f4f5f7; --card:#fff; --ink:#18202c; --mute:#5d6878; --line:#e1e5eb; --accent:#0a66c2; --soft:#eef4fb; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg:#0f1217; --card:#181d25; --ink:#e7eaf0; --mute:#9aa5b5; --line:#29303b; --accent:#62acff; --soft:#18273a; } }
:root[data-theme="dark"] { --bg:#0f1217; --card:#181d25; --ink:#e7eaf0; --mute:#9aa5b5; --line:#29303b; --accent:#62acff; --soft:#18273a; }
* { box-sizing:border-box; } body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.55 "Segoe UI", system-ui, sans-serif; } main { max-width:1060px; margin:0 auto; padding:20px 16px 60px; }
h1 { font-size:24px; margin:0 0 4px; } h4 { font-size:12px; text-transform:uppercase; letter-spacing:.05em; color:var(--mute); margin:14px 0 6px; } a { color:var(--accent); }
.mu { color:var(--mute); font-size:12.5px; } .kpis { display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:10px; margin:14px 0; }
.kpis div { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:10px 12px; font-size:12px; color:var(--mute); } .kpis b { display:block; font-size:20px; color:var(--ink); }
.flow { display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:10px; margin:0 0 16px; } .flow div { background:var(--soft); border-radius:10px; padding:10px 12px; font-size:13px; } .flow b { display:block; }
article { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:12px 14px; margin:0 0 10px; }
.hd { display:flex; align-items:center; gap:8px; flex-wrap:wrap; } .rk { color:var(--mute); font-weight:600; } .nm { font-weight:700; font-size:15px; text-decoration:none; color:var(--ink); } .sp { flex:1; }
.tag { font-size:11px; padding:1px 7px; border-radius:999px; border:1px solid var(--line); color:var(--mute); } .tag.ok { color:#12805c; border-color:#12805c55; }
.hook { margin:8px 0 4px; } .hook b { color:var(--accent); }
.first { background:var(--soft); border-radius:9px; padding:8px 10px; margin:8px 0; } .first .lbl { display:block; font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:var(--mute); }
details summary { cursor:pointer; color:var(--accent); font-size:13px; } .st { display:flex; gap:10px; margin:0 0 8px; } .st .n { flex:none; width:22px; height:22px; border-radius:50%; background:var(--soft); text-align:center; font-weight:700; font-size:12px; line-height:22px; }
.tx { white-space:pre-wrap; } .vo { font-size:12.5px; color:var(--mute); font-style:italic; margin-top:3px; } ul { margin:0; padding-left:18px; } li { margin:2px 0; font-size:13px; }
.hold { margin:8px 0 0; padding:6px 10px; border-radius:8px; background:#b26a0018; color:#b26a00; font-size:13px; font-weight:600; }
input { font:inherit; padding:7px 10px; border-radius:8px; border:1px solid var(--line); background:var(--card); color:var(--ink); width:100%; max-width:360px; }
</style></head><body><main>
<h1>Focus 50 campaign</h1>
<div class="mu">The list, the research and the copy for every Focus account. A person sends every message by hand; nothing here is sent. Rules and sources: <code>docs/outreach/copy-playbook.md</code>. <a href="/campaign.csv">Download every message as CSV</a></div>
<div class="kpis">
 <div><b>${list.length}</b>Focus accounts (ranked by research)</div>
 <div><b>${withCopy.length}</b>with written copy</div>
 <div><b>${named}</b>first messages written for named people</div>
 <div><b>${ready}</b>people connected, ready for message 1</div>
 <div><b>${gapNames.toLocaleString('en-GB')}</b>names on rival-sponsor gap lists (to check before sending)</div>
 <div><b>${facts}</b>sourced facts behind the lines</div>
</div>
<div class="flow">
 <div><b>1 · The list</b>Events companies scored for need (timing, inventory, capacity, value, fit, access); the best 50 become Focus, with their people mapped as decision-maker, champion and insider.</div>
 <div><b>2 · The research</b>Each account: next edition and weeks away, signals with dates and sources, who already sponsors, and the rival-sponsor gap list.</div>
 <div><b>3 · The copy</b>Three short LinkedIn messages per role: a dated observation and one question; the gap list offered free; a new angle with an easy way out. Every line names the fact it rests on.</div>
</div>
<input id="q" placeholder="Filter by account, hook or person" oninput="for (const a of document.querySelectorAll('article')) a.style.display = a.dataset.s.includes(this.value.toLowerCase()) ? '' : 'none'">
<div style="height:12px"></div>
${list.map(card).join('\n')}
</main><script src="/nav.js" defer></script></body></html>`;
}

export async function csv() {
  const list = await rows();
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const out = [['rank', 'account', 'sequence', 'step', 'person', 'profile', 'role', 'text', 'voice_note', 'chars', 'facts', 'checks'].join(',')];
  for (const x of list) {
    const c = x.copy;
    if (!c) continue;
    const facts = new Map((c.facts_used ?? []).map((f) => [f.id, `${f.fact} (${f.source})`]));
    const checks = (c.check_before_sending ?? []).join(' | ');
    for (const [k, s] of Object.entries(c.sequences ?? {}))
      for (const st of s.steps ?? []) out.push([x.rank, x.name, k, st.step, '', '', s.who, st.text, st.voice ?? '', String(st.text).length, (st.uses ?? []).map((u) => facts.get(u)).filter(Boolean).join(' | '), checks].map(q).join(','));
    for (const p of c.people ?? []) if (p.step1) out.push([x.rank, x.name, p.sequence, 1, p.name, p.person_key ? `https://www.linkedin.com/${p.person_key}/` : '', p.role, p.step1, '', String(p.step1).length, (p.uses ?? []).map((u) => facts.get(u)).filter(Boolean).join(' | '), checks].map(q).join(','));
    if (c.email) out.push([x.rank, x.name, 'email', 0, '', '', `Subject: ${c.email.subject}`, c.email.body, '', String(c.email.body).length, '', checks].map(q).join(','));
  }
  return '﻿' + out.join('\r\n');
}
