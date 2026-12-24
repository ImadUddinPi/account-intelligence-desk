// The Focus 50 campaign on one page: the list (Focus accounts by rank), the research hook and give-first asset per
// account, and the written copy (data/copy/<slug>.json, docs/outreach/copy-playbook.md). Nothing is sent from here; the
// one thing it records is the owner's approval of a wording (POST /api/outreach/approve).
//   GET /campaign       the page: the writer's queue first, then every Focus account with its checker verdict
//   GET /campaign.csv   one row per message (account, role, message, text, sources) for reading or sending by hand
import path from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const slug = (k) => String(k).replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-');
const DAY = 86400000;
const { fingerprint } = await import('./rules.js' + new URL(import.meta.url).search);
const SEQ = { champion: 'Champion', dm: 'Decision-maker', route: 'Someone else on the team' };

function readJson(f) {
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

/** the finished list (scripts/build-gap-list.js), or the unchecked candidates from the older rival research */
function gapCount(key) {
  const done = readJson(path.join(root, 'data', 'assets', slug(key) + '.gap.json'));
  if (done) return { n: done.n ?? 0, checked: true };
  const j = readJson(path.join(root, 'data', 'dossiers', slug(key) + '.competitors.json'));
  return { n: (j?.gap ?? []).length, checked: false };
}

export async function rows() {
  const [ladder, as, V, desk, Q] = await Promise.all([fresh('accounts/ladder.js'), fresh('accounts/store.js'), fresh('outreach/verdict.js'), fresh('outreach/store.js').then((m) => m.list()).catch(() => ({ contacts: [] })), fresh('control/queue.js').catch(() => null)]);
  const lint = readJson(path.join(root, 'config', 'outreach.json'))?.lint;
  const refresh = new Map((Q?.kvGet?.('copyRefresh')?.items ?? []).map((x) => [x.key, x.why]));
  // confirmed, first message not sent yet, per account
  const waiting = new Map();
  for (const c of desk.contacts) if (c.stage === 'to_message' && c.audience !== 'network' && c.entered_via !== 'unconfirmed') waiting.set(c.account?.key ?? c.person.company_key, (waiting.get(c.account?.key ?? c.person.company_key) ?? 0) + 1);
  const r = await ladder.compute({ include: 'all' });
  const meta = as.all();
  const byKey = new Map(r.accounts.map((a) => [a.company_key, a]));
  const focus = [...meta.values()].filter((m) => m.tier === 'focus').sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999));
  return focus.map((m) => {
    const a = byKey.get(m.company_key) ?? { name: m.company_key, people: [], need: {} };
    const copy = readJson(path.join(root, 'data', 'copy', slug(m.company_key) + '.json'));
    const next = a.need?.show; // the account's own event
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
      status: V.stateOf(copy, lint),
      waiting: waiting.get(m.company_key) ?? 0,
      refresh: refresh.get(m.company_key) ?? null,
    };
  });
}

/** the writer's worklist (plan 6.1): people waiting and no approved copy, then copy to refresh, then no copy */
export function queue(list) {
  const done = new Set(['ready', 'timing']);
  return [
    ...list.filter((x) => x.waiting && !done.has(x.status.state)).sort((a, b) => b.waiting - a.waiting).map((x) => ({ ...x, why: `${x.waiting} waiting for a first message · ${x.status.label}` })),
    ...list.filter((x) => x.refresh && !(x.waiting && !done.has(x.status.state))).map((x) => ({ ...x, why: `refresh: ${x.refresh}` })),
    ...list.filter((x) => !x.waiting && !x.refresh && ['none', 'old'].includes(x.status.state)).map((x) => ({ ...x, why: x.status.label })),
  ];
}

export async function html() {
  const list = await rows();
  const withCopy = list.filter((x) => x.copy);
  const v3 = list.filter((x) => x.copy?.version === 3);
  const lists = list.filter((x) => x.gap.checked && x.gap.n >= 8).length;
  const approved = v3.reduce((t, x) => t + (x.copy.approved?.ids ?? []).length, 0);
  const todo = queue(list);
  const ready = list.reduce((t, x) => t + x.connected, 0);
  const facts = v3.reduce((t, x) => t + (x.copy.claims ?? []).filter((c) => c.verified_at).length, 0);
  const steps = (s) => (s?.steps ?? []).map((st) => `<div class="st"><span class="n">${st.step}</span><div><div class="tx">${esc(st.text)}</div>${st.voice ? `<div class="vo">Voice note: ${esc(st.voice)}</div>` : ''}<div class="mu">${esc(st.purpose ?? '')} · ${String(st.text).length} chars</div></div></div>`).join('');
  // messages 2 and 3: one wording per role, approved once, filled in per person on the desk
  const settings = JSON.parse(readFileSync(path.join(root, 'config', 'outreach.json'), 'utf8'));
  const okText = (() => { try { return JSON.parse(readFileSync(path.join(root, 'data', 'copy-approvals.json'), 'utf8')); } catch { return {}; } })();
  const days = settings.cadence?.followUpBusinessDays ?? [];
  const STEP_OF = { 'follow-up-1': [2, `${days[0]} working days after the first message. Rests on one confirmed fact per account; no fact, no message.`], 'follow-up-2': [3, `${days[1]} working days later. The last one: it lets them go.`] };
  const followUps = Object.entries(settings.followUps ?? {}).filter(([, s]) => typeof s === 'object').map(([role, s]) => `<h4>${esc({ dm: 'Decision-maker', champion: 'Sponsorship and sales', marketing: 'Marketing', route: 'Someone else on the team' }[role] ?? role)}</h4><div class="mu">1 · First message: written per account, below.</div>${Object.entries(s).flatMap(([id, l]) => l.map((t, i) => `<div class="st"><span class="n">${STEP_OF[id]?.[0] ?? ''}</span><div style="flex:1"><div class="tx">${esc(t)}</div><div class="mu">${esc(STEP_OF[id]?.[1] ?? id)}</div></div><button data-template="${esc(`${role}:${id}`)}" data-variant="${i}" ${okText[fingerprint(t)] ? 'data-on="1"' : ''}>${okText[fingerprint(t)] ? 'Approved' : 'Approve'}</button></div>`)).join('')}`).join('');
  const src = (u) => (/^https?:/.test(u ?? '') ? `<a href="${esc(u)}" target="_blank" rel="noopener">source</a>` : esc(u ?? ''));
  const ROLE = { dm: 'Decision-maker', champion: 'Sponsorship and sales', marketing: 'Marketing', route: 'Someone else on the team', person: 'Written for one person', delivery: 'To send with the list, when they say yes', follow_up: 'Follow-up' };
  /** version 3: every message with its claims, its verdict and an approve button */
  const v3card = (x, head) => {
    const c = x.copy;
    const s = slug(x.key);
    const ok = new Set(c.approved?.ids ?? []);
    const claims = new Map((c.claims ?? []).map((k) => [k.id, k]));
    const texts = [...Object.entries(c.messages ?? {}).flatMap(([role, l]) => l.map((m) => ({ ...m, role }))), ...(c.people ?? []).map((p) => ({ ...p, id: p.id ?? `p-${p.person_key}`, role: 'person' })), ...Object.entries(c.follow_ups ?? {}).filter(([, m]) => m?.text).map(([id, m]) => ({ ...m, id, role: 'follow_up' })), ...(c.delivery?.text ? [{ ...c.delivery, id: 'delivery', role: 'delivery' }] : [])];
    const msg = (m) => {
      const f = (x.status.faults ?? []).filter((y) => y.where === m.id);
      return `<div class="st"><div style="flex:1"><div class="mu">${esc(ROLE[m.role] ?? m.role)} · ${esc(m.id)} · ${String(m.text).length} characters${(m.uses ?? []).length ? ' · rests on ' + m.uses.map((u) => `<span title="${esc(claims.get(u)?.says ?? '')}">${esc(u)}</span>`).join(', ') : ''}</div><div class="tx">${esc(m.text)}</div>${f.map((y) => `<div class="ft ${y.level}">${esc(y.msg)}</div>`).join('')}</div><button data-slug="${esc(s)}" data-id="${esc(m.id)}" ${ok.has(m.id) ? 'data-on="1"' : ''}>${ok.has(m.id) && !(x.status.waiting ?? []).includes(m.id) ? 'Approved' : 'Approve'}</button></div>`;
    };
    return `<article data-s="${esc(`${x.name} ${texts.map((t) => t.text).join(' ')}`.toLowerCase())}">${head}
${c.asset?.file ? `<div class="mu"><b>List:</b> ${esc(c.asset.n)} names, built ${esc(String(c.asset.built_at ?? '').slice(0, 10))} · <a href="/outreach/list?slug=${esc(s)}" target="_blank">open</a></div>` : '<div class="mu">No list for this account; the messages do not offer one.</div>'}
${(c.notes ?? []).length ? `<div class="hold">${c.notes.map((n) => `For you: ${esc(n)}`).join('<br>')}</div>` : ''}
<div style="margin-top:10px">${texts.map(msg).join('')}</div>
<details><summary>${(c.claims ?? []).length} claims, ${(c.claims ?? []).filter((k) => k.verified_at).length} confirmed at their source</summary><ul>${(c.claims ?? []).map((k) => `<li><b>${esc(k.id)}</b> ${esc(k.says)} <span class="mu">(${k.verified_at ? `seen ${esc(k.verified_at)}${k.verified_by === 'owner' ? ' by you' : ''}, good until ${esc(k.expires_on ?? '')}` : `<b>not confirmed</b>: ${esc(k.why_not ?? '')}`} · ${src(k.source)})</span>${k.evidence ? `<div class="mu">“${esc(String(k.evidence).slice(0, 260))}”</div>` : ''}</li>`).join('')}</ul></details></article>`;
  };
  const card = (x) => {
    const c = x.copy;
    const head = `<div class="hd"><span class="rk">#${x.rank ?? '—'}</span><a class="nm" href="/accounts/brief?key=${encodeURIComponent(x.key)}" target="_blank">${esc(x.name)}</a>${x.approved ? '<span class="tag ok">approved</span>' : '<span class="tag">provisional</span>'}<span class="tag s-${x.status.state}">${esc(x.status.label)}</span><span class="sp"></span><span class="mu">${x.next ? `${esc(x.next.name)} · ${esc(x.next.on)} · <b>${x.next.weeks} weeks</b>` : 'next date not found'} · ${x.connected} connected · ${x.pending} pending · ${x.gap.checked ? `list ${x.gap.n}` : `${x.gap.n} unchecked rival names`}</span></div>`;
    if (!c) return `<article data-s="${esc((x.name ?? '').toLowerCase())}">${head}<p class="mu">Copy not written yet.</p></article>`;
    if (c.version === 3) return v3card(x, head);
    const first = c.sequences?.champion?.steps?.[0]?.text ?? '';
    const hold = c.hold ? `<div class="hold">On hold: ${esc(c.hold)}</div>` : '';
    const ppl = (c.people ?? []).filter((p) => p.step1);
    return `<article data-s="${esc(`${x.name} ${c.hook?.angle ?? ''} ${(c.people ?? []).map((p) => p.name).join(' ')}`.toLowerCase())}">${head}${hold}
<div class="hook"><b>${esc(c.hook?.angle ?? '')}</b> ${esc(c.hook?.summary ?? '')}</div>
${c.asset ? `<div class="mu"><b>Older copy, not used until it is rewritten.</b> Planned offer: ${esc(c.asset.what)}</div>` : ''}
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
.ft { font-size:12.5px; } .ft.bad { color:#c62828; } .ft.warn, .ft.hold { color:#b26a00; } button { font:inherit; font-size:12.5px; align-self:flex-start; padding:4px 10px; border-radius:8px; border:1px solid var(--line); background:var(--soft); color:var(--accent); cursor:pointer; } button[data-on] { color:#12805c; }
.s-ready { color:#12805c; } .s-approve { color:var(--accent); } .s-faults { color:#c62828; } .s-hold, .s-timing { color:#b26a00; } .q { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:10px 14px; margin:0 0 14px; }
input { font:inherit; padding:7px 10px; border-radius:8px; border:1px solid var(--line); background:var(--card); color:var(--ink); width:100%; max-width:360px; }
</style></head><body><main>
<h1>Focus 50 campaign</h1>
<div class="mu">The list, the research and the copy for every Focus account. A person sends every message by hand; nothing here is sent. Rules and sources: <code>docs/outreach/copy-playbook.md</code>. <a href="/campaign.csv">Download every message as CSV</a></div>
<div class="kpis">
 <div><b>${list.length}</b>Focus accounts (ranked by research)</div>
 <div><b>${withCopy.length}</b>with written copy</div>
 <div><b>${v3.length}</b>rewritten to the current standard</div>
 <div><b>${approved}</b>messages you have approved</div>
 <div><b>${lists}</b>accounts with a finished list</div>
 <div><b>${ready}</b>people connected</div>
 <div><b>${facts}</b>claims confirmed at their source</div>
</div>
<div class="flow">
 <div><b>1 · The list</b>Events companies scored for need (timing, inventory, capacity, value, fit, access); the best 50 become Focus, with their people mapped as decision-maker, champion and insider.</div>
 <div><b>2 · The research</b>Each account: its own next show, dated facts read on their own pages, and a list of companies seen at rival shows and not at theirs, with the page each was seen on.</div>
 <div><b>3 · The copy</b>One first message per role, in two versions for the people who decide and sell: something from their own page, the list if one was built, one question. Then up to two follow-ups. Nothing goes out until you approve the wording.</div>
</div>
${todo.length ? `<details class="q" open><summary>Writer's queue (${todo.length})</summary><ol>${todo.slice(0, 40).map((x) => `<li><b>${esc(x.name)}</b> <span class="mu">#${x.rank ?? '—'} · ${esc(x.why)}</span></li>`).join('')}</ol></details>` : ''}
<details class="q" open><summary>Follow-ups: messages 2 and 3 for every account</summary><div class="mu">{example} becomes a company seen at a comparable show, {event} their show. Nothing is offered on the desk until you approve the wording. To change one, edit <code>config/outreach.json</code>, followUps.</div>${followUps}</details>
<input id="q" placeholder="Filter by account, hook or person" oninput="for (const a of document.querySelectorAll('article')) a.style.display = a.dataset.s.includes(this.value.toLowerCase()) ? '' : 'none'">
<div style="height:12px"></div>
${list.map(card).join('\n')}
</main><script>
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-id], button[data-template]');
  if (!b) return;
  b.disabled = true;
  const r = await fetch('/api/outreach/approve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b.dataset.template ? { template: b.dataset.template, variant: Number(b.dataset.variant), undo: !!b.dataset.on } : { slug: b.dataset.slug, id: b.dataset.id, undo: !!b.dataset.on }) }).then((x) => x.json()).catch((x) => ({ ok: false, error: x.message }));
  b.disabled = false;
  if (!r.ok) return alert(r.error ?? 'not saved');
  if (b.dataset.on) { delete b.dataset.on; b.textContent = 'Approve'; } else { b.dataset.on = '1'; b.textContent = 'Approved'; }
});
</script><script src="/nav.js" defer></script></body></html>`;
}

export async function csv() {
  const list = await rows();
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const out = [['rank', 'account', 'sequence', 'step', 'person', 'profile', 'role', 'text', 'voice_note', 'chars', 'facts', 'checks'].join(',')];
  for (const x of list) {
    const c = x.copy;
    if (!c) continue;
    if (c.version === 3) {
      const cl = new Map((c.claims ?? []).map((k) => [k.id, `${k.says} (${k.source})`]));
      const rowsOf = [...Object.entries(c.messages ?? {}).flatMap(([role, l]) => l.map((m) => ({ ...m, role }))), ...(c.delivery?.text ? [{ ...c.delivery, id: 'delivery', role: 'with the list' }] : [])];
      for (const m of rowsOf) out.push([x.rank, x.name, m.role, m.id, '', '', '', m.text, '', String(m.text).length, (m.uses ?? []).map((u) => cl.get(u)).filter(Boolean).join(' | '), (x.status.faults ?? []).filter((f) => f.where === m.id).map((f) => f.msg).join(' | ')].map(q).join(','));
      continue;
    }
    const facts = new Map((c.facts_used ?? []).map((f) => [f.id, `${f.fact} (${f.source})`]));
    const checks = (c.check_before_sending ?? []).join(' | ');
    for (const [k, s] of Object.entries(c.sequences ?? {}))
      for (const st of s.steps ?? []) out.push([x.rank, x.name, k, st.step, '', '', s.who, st.text, st.voice ?? '', String(st.text).length, (st.uses ?? []).map((u) => facts.get(u)).filter(Boolean).join(' | '), checks].map(q).join(','));
    for (const p of c.people ?? []) if (p.step1) out.push([x.rank, x.name, p.sequence, 1, p.name, p.person_key ? `https://www.linkedin.com/${p.person_key}/` : '', p.role, p.step1, '', String(p.step1).length, (p.uses ?? []).map((u) => facts.get(u)).filter(Boolean).join(' | '), checks].map(q).join(','));
    if (c.email) out.push([x.rank, x.name, 'email', 0, '', '', `Subject: ${c.email.subject}`, c.email.body, '', String(c.email.body).length, '', checks].map(q).join(','));
  }
  return '﻿' + out.join('\r\n');
}
