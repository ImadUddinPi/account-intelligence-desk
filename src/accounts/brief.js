// Account brief: one printable page per account for its owner, everything we know that makes our outbound offer
// concrete for THIS events company — their events and timing, who already buys from them (sponsors, exhibitors,
// partners: the lookalike seed for prospecting), signals of need with evidence, their commercial team, where the
// relationship stands, pitch angles derived from the facts, and what we still don't know.
// Message copy, when written, comes from data/copy/<slug>.json (docs/outreach/copy-playbook.md). No LinkedIn pages.
//   GET /accounts/brief?key=company/slug  (src/web.js)
import path from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { open } from '../db.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const DAY = 86400000;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const weeksTo = (d) => Math.round((new Date(d) - Date.now()) / (7 * DAY));
const money = (p) => `${p.currency === 'GBP' ? '£' : p.currency === 'EUR' ? '€' : p.currency === 'USD' ? '$' : p.currency + ' '}${Math.round(p.amount).toLocaleString('en-GB')}`;

/** pitch angles: hypotheses the facts support, strongest first; each names its evidence */
export function angles(a, d, overlaps) {
  const out = [];
  const sig = (t) => d.signals.find((s) => s.type === t);
  const exhibitors = d.orgs.filter((o) => o.role === 'exhibitor');
  const sponsors = d.orgs.filter((o) => ['sponsor', 'partner'].includes(o.role));
  const next = a.need.show; // the account's own event, not the earliest date of any kind
  const weeks = next ? weeksTo(next.starts_on) : null;
  const sales = d.jobs.filter((j) => ['sponsorship', 'commercial'].includes(j.func) || /(sales|sponsor|commercial|partnership|business development|exhibit)/i.test(j.title));
  const prices = (d.facts.prices ?? []).filter((p) => !p.perSqm && p.amount >= 1000).sort((x, y) => y.amount - x.amount);
  if (sig('urgency.inventory_left') || sig('urgency.extended_deadline'))
    out.push({ angle: 'Unsold inventory', strength: 3, why: `They are signalling space or deadlines${next ? ` ahead of ${next.name}${weeks != null ? ` (${weeks} weeks away)` : ''}` : ''}: “${(sig('urgency.inventory_left') ?? sig('urgency.extended_deadline')).evidence.slice(0, 160)}”`, offer: 'A short outbound sprint to the exact companies that buy stands like theirs, to sell the remaining inventory before the event.' });
  if (sales.length)
    out.push({ angle: 'Sales capacity while hiring', strength: 3, why: `Open role${sales.length > 1 ? 's' : ''}: ${sales.slice(0, 3).map((j) => j.title).join(', ')}`, offer: 'Pipeline now, while they recruit and ramp the new hire: we run outbound and hand over warm conversations.' });
  if (next && weeks != null && weeks >= 12 && weeks <= 40)
    out.push({ angle: 'Selling window', strength: 2, why: `${next.name} on ${next.starts_on}: ${weeks} weeks out, the window when sponsor and exhibitor sales peak`, offer: `A campaign timed to the ${weeks}-week run-in, booked meetings with sponsor and exhibitor prospects.` });
  if (exhibitors.length >= 10 || sponsors.length >= 5)
    out.push({ angle: 'Lookalike prospecting', strength: 2, why: `${exhibitors.length} exhibitors and ${sponsors.length} sponsors/partners known${overlaps.length ? `; ${overlaps.length} of them also back other events we track` : ''}`, offer: 'We take their current buyers as the seed, find lookalike companies that are not yet exhibiting or sponsoring, and run outbound to their decision-makers.' });
  if (sig('event.launch'))
    out.push({ angle: 'New event, no rebook base', strength: 2, why: `“${sig('event.launch').evidence.slice(0, 160)}”`, offer: 'A first-year sponsor and exhibitor pipeline built from zero, from the buyers of comparable events.' });
  if (sig('urgency.delegates') && sig('urgency.delegates').at && sig('urgency.delegates').source !== 'web')
    out.push({ angle: 'Delegate acquisition', strength: 1, why: `“${sig('urgency.delegates').evidence.slice(0, 140)}”`, offer: 'Outbound to the job titles they want in the room (paid delegates or hosted buyers), alongside their marketing.' });
  if (prices[0]) out.push({ angle: 'Deal value', strength: 1, why: `Packages up to ${money(prices[0])}`, offer: `One booked deal at ${money(prices[0])} covers a campaign several times over: an easy return on investment to put in numbers.` });
  const team = a.people.filter((p) => ['sponsorship', 'commercial'].includes(p.function));
  if (a.people.length >= 3 && team.length <= 1)
    out.push({ angle: 'Thin commercial team', strength: 1, why: `${team.length} of ${a.people.length} people we know work in sponsorship or commercial`, offer: 'An outsourced outbound function instead of another hire.' });
  return out.sort((x, y) => y.strength - x.strength);
}

export async function brief(key) {
  const [ladder, rsM, csM] = await Promise.all([fresh('accounts/ladder.js'), fresh('accounts/research.js'), fresh('company-store.js')]);
  const r = await ladder.compute({ include: 'all' });
  const a = r.accounts.find((x) => x.company_key === key);
  if (!a) return null;
  const d = rsM.dossier(key);
  const c = (await csM.allCompanies()).find((x) => x.company_key === key) ?? {};
  // organisations that also appear at other accounts (the market map: who buys across events)
  const keys = d.orgs.map((o) => o.org_key);
  const overlaps = keys.length
    ? rsM.db.prepare(`SELECT org_key, org_name, group_concat(DISTINCT company_key) cos FROM orgs WHERE org_key IN (${keys.map(() => '?').join(',')}) AND company_key <> ? GROUP BY org_key`).all(...keys, key)
    : [];
  const names = new Map(r.accounts.map((x) => [x.company_key, x.name]));
  const ov = overlaps.map((o) => ({ name: o.org_name, at: [...new Set(o.cos.split(','))].map((k) => names.get(k) ?? k).filter((n) => n !== a.name) })).filter((o) => o.at.length);
  const today = new Date().toISOString().slice(0, 10);
  const events = d.editions.filter((e) => e.starts_on && e.starts_on >= today).slice(0, 6);
  const gaps = [];
  if (!events.length) gaps.push('Next event date: not found (check their website or the next posts)');
  if (!d.orgs.some((o) => o.role === 'exhibitor' || o.role === 'sponsor')) gaps.push('Current sponsors and exhibitors: not found');
  if (!d.facts.prospectus_urls) gaps.push('Prospectus or rate card: not found');
  if (!a.slots.DM) gaps.push('Decision-maker: nobody identified yet');
  if (!a.slots.CH) gaps.push('Champion (sponsorship, partnerships or marketing lead): nobody identified yet');
  if (!(d.runs ?? []).some((x) => x.ok && x.collector !== 'li-about')) gaps.push('Research: not done yet (in the queue)');
  return { a, c, d, events, overlaps: ov, angles: angles(a, d, ov), gaps };
}

/** the printable page */

/** the written dossier (data/dossiers/<slug>.md) as simple HTML: ## headings, - bullets, **bold**, [links](url) */
function dossierHtml(key) {
  const f = path.join(root, 'data', 'dossiers', key.replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-') + '.md');
  if (!existsSync(f)) return '';
  const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  let out = '';
  let ul = false;
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    const li = line.match(/^\s*[-*]\s+(.*)/);
    if (ul && !li) { out += '</ul>'; ul = false; }
    if (li) { if (!ul) { out += '<ul>'; ul = true; } out += '<li>' + inline(li[1]) + '</li>'; }
    else if (/^##\s/.test(line)) out += '<h3>' + inline(line.replace(/^##\s+/, '')) + '</h3>';
    else if (/^#\s/.test(line)) continue;
    else if (line.trim()) out += '<p>' + inline(line) + '</p>';
  }
  return out + (ul ? '</ul>' : '');
}

/** sponsors and exhibitors of rival events that are not known at this account's event (scripts/competitor-sponsors.js) */
function gapHtml(key) {
  const f = path.join(root, 'data', 'dossiers', key.replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-') + '.competitors.json');
  if (!existsSync(f)) return '';
  let j;
  try {
    j = JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return '';
  }
  // a name the dossier already mentions as a sponsor or exhibitor of this event is not a gap
  let known = '';
  try {
    known = readFileSync(path.join(root, 'data', 'dossiers', key.replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-') + '.md'), 'utf8').toLowerCase();
  } catch {}
  j.gap = (j.gap ?? []).filter((g) => !known.includes(String(g.name).toLowerCase()));
  if (!j.gap?.length) return '';
  const rivals = j.rivals.map((r) => esc(r.rival)).join(' · ');
  const icpFile = path.join(root, 'data', 'dossiers', key.replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-') + '.icp.json');
  if (existsSync(icpFile)) {
    let t;
    try {
      t = JSON.parse(readFileSync(icpFile, 'utf8'));
    } catch {}
    if (t?.tiers?.length) {
      const i = t.icp;
      const sec = Object.keys(i.sectors ?? {}).slice(0, 3).join(', ');
      const hdr = '<p class="mute">Ideal sponsor profile, derived from what we hold about this account: ' + (i.geo.global ? 'sells across many countries' : 'based in or selling to ' + esc(i.geo.countries.join(', '))) + '; sectors ' + esc(sec || 'not clear') + '; entry tier about US$' + (i.capacity.entryUsd ?? 0).toLocaleString('en-GB') + ' so companies of roughly ' + i.capacity.minEmployees + '+ people (' + esc(i.capacity.source) + '). Rival events checked: ' + rivals + '.</p>';
      const by = (k) => t.tiers.filter((x) => x.tier === k);
      const line = (x, why) => '<li><b>' + esc(x.name) + '</b> <span class="mute">' + x.score + ' · ' + esc(why) + '</span></li>';
      return hdr + '<p><b>A: approach first (' + by('A').length + ')</b></p><ul>' + by('A').slice(0, 10).map((x) => line(x, x.reasons.slice(0, 2).join('; ').slice(0, 200))).join('') + '</ul>' + (by('A').length > 10 ? '<p class="mute">and ' + (by('A').length - 10) + ' more in A: ' + by('A').slice(10).map((x) => esc(x.name)).join(' · ') + '</p>' : '') +
        '<p><b>B: plausible, close one gap first (' + by('B').length + ')</b></p><ul>' + by('B').map((x) => line(x, (x.missing[0] ?? x.reasons[0] ?? '').slice(0, 160))).join('') + '</ul>' +
        '<p class="mute"><b>C: not now (' + by('C').length + '), needs evidence of presence or fit:</b> ' + by('C').map((x) => esc(x.name)).join(' · ') + '</p>';
    }
  }
  const top = j.gap.slice(0, 40).map((g) => esc(g.name) + (g.at.length > 1 ? ' <b>(' + g.at.length + ' rivals)</b>' : '')).join(' · ');
  return '<p class="mute">Rival events checked: ' + rivals + '. Named as sponsors or exhibitors there, and not known at this event. Answers come from public pages; check each before using it.</p><p>' + top + '</p>';
}

/** Lookalike prospects (data/dossiers/<slug>.lookalikes.json from the Clay run, tiers from <slug>.lookalikes.icp.json):
 *  companies that look like the sponsors already in the room, each with the event it was found at and the source. */
function lookalikeHtml(key) {
  const slug = key.replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-');
  const f = path.join(root, 'data', 'dossiers', slug + '.lookalikes.json');
  if (!existsSync(f)) return '';
  let j, t = null;
  try { j = JSON.parse(readFileSync(f, 'utf8')); } catch { return ''; }
  try { t = JSON.parse(readFileSync(path.join(root, 'data', 'dossiers', slug + '.lookalikes.icp.json'), 'utf8')); } catch {}
  const ev = new Map(j.rows.filter((r) => r.q2 === 'yes').map((r) => [r.name.toLowerCase(), r]));
  const parts = (s) => {
    const m = String(s ?? '').split(' | ');
    const src = (m.find((x) => x.startsWith('Source:')) ?? '').replace(/^Source:\s*/, '');
    return { what: m.slice(1).filter((x) => !x.startsWith('Source:') && !x.startsWith('Disqualifiers:')).join(' | '), src };
  };
  const total = j.rows.length;
  const yes = j.rows.filter((r) => r.q2 === 'yes').length;
  const hdr = `<p class="mute">Sourced in Clay (Canadian head office, food, agri-input, retail and lending, 51 to 5,000 employees), then checked by a model with web search: ${total} companies read, ${yes} with dated evidence of sponsoring, exhibiting or speaking at a food or agriculture event in North America. Run ${esc(j.run)}, ${esc(j.engine)}. Evidence is as the model reported it; open the source before quoting it. Contacts are people Clay lists at each company, ranked by how well their title fits a sponsorship conversation (rule in the data file); employment is checked for the best two contacts at the first 20 companies (marked on each line; "not settled" means the check could not find a page either way).</p>`;
  if (!t?.tiers?.length) return hdr + '<ul>' + [...ev.values()].map((r) => `<li><b>${esc(r.name)}</b> <span class="mute">${esc(parts(r.q2_evidence).what.slice(0, 220))}</span></li>`).join('') + '</ul>';
  // within a tier, a sponsor beats an exhibitor beats a speaker's employer, and a Canadian event beats an American one; then the ICP score
  const strength = (x) => {
    const w = parts(ev.get(x.name.toLowerCase())?.q2_evidence).what;
    const role = /sponsor|presenting|co-host|partner/i.test(w) ? 3 : /exhibitor|booth/i.test(w) ? 2 : 1;
    const ca = /canada|canadian|ontario|toronto|quebec|québec|montr|alberta|calgary|edmonton|red deer|british columbia|vancouver|saskatchewan|regina|saskatoon|halifax|manitoba|winnipeg|mississauga|ottawa|markham/i.test(w) ? 1 : 0;
    return role + ca;
  };
  const by = (k) => t.tiers.filter((x) => x.tier === k).sort((a, b) => strength(b) - strength(a) || b.score - a.score);
  // the people Clay lists at each company (data/dossiers/<slug>.lookalike-people.json): the best two or three by title fit
  let pj = null;
  try { pj = JSON.parse(readFileSync(path.join(root, 'data', 'dossiers', slug + '.lookalike-people.json'), 'utf8')); } catch {}
  let vj = null;
  try { vj = JSON.parse(readFileSync(path.join(root, 'data', 'dossiers', slug + '.lookalike-people.verified.json'), 'utf8')); } catch {}
  const verdict = new Map((vj?.people ?? []).map((q) => [String(q.linkedin ?? q.name).toLowerCase(), q]));
  const badge = (q) => {
    const v = verdict.get(String(q.linkedin ?? q.name).toLowerCase());
    if (!v) return '';
    const link = v.url && /^https?:/.test(v.url) ? ` <a href="${esc(v.url)}" target="_blank" rel="noopener">source</a>` : '';
    const lbl = { CURRENT: '<span class="good">still there</span>', LEFT: '<span class="fail">has left</span>', UNCLEAR: '<span class="mute">not settled</span>', error: '<span class="mute">check failed</span>' }[v.verdict] ?? '';
    return ` <span class="mute">[</span>${lbl}${v.verdict === 'CURRENT' || v.verdict === 'LEFT' ? ' <span class="mute">' + esc(v.date ?? '') + '</span>' + link : ''}<span class="mute">]</span>`;
  };
  const norm = (n) => String(n).toLowerCase().replace(/(inc|ltd|limited|corp|co|company|the)|[^a-z0-9]+/g, ' ').trim();
  const contacts = (name) => {
    if (!pj) return '';
    const n = norm(name);
    const hit = Object.entries(pj.companies).find(([c]) => { const m = norm(c); return m && (m === n || m.includes(n) || n.includes(m)); });
    if (!hit) return '';
    const [, v] = hit;
    return '<ul>' + v.top.map((q) => `<li>${q.linkedin ? `<a href="${esc(q.linkedin)}" target="_blank" rel="noopener">${esc(q.name)}</a>` : esc(q.name)}, ${esc(q.title ?? '')} <span class="mute">${esc(q.location ?? '')}</span>${badge(q)}</li>`).join('') + `</ul><span class="mute">${v.total} listed at this company</span>`;
  };
  const line = (x) => {
    const p = parts(ev.get(x.name.toLowerCase())?.q2_evidence);
    const link = p.src && /^https?:/.test(p.src) ? ` <a href="${esc(p.src)}" target="_blank" rel="noopener">source</a>` : '';
    return `<li><b>${esc(x.name)}</b> <span class="mute">${x.score} · ${esc(p.what.slice(0, 230))}</span>${link}${contacts(x.name)}</li>`;
  };
  return hdr + `<p><b>A: lookalikes to approach first (${by('A').length})</b></p><ul>${by('A').map(line).join('')}</ul>` +
    `<p><b>B: plausible (${by('B').length})</b></p><ul>${by('B').map(line).join('')}</ul>` +
    (by('C').length ? `<p class="mute"><b>C: not now (${by('C').length}):</b> ${by('C').map((x) => esc(x.name)).join(' · ')}</p>` : '');
}

/** Message copy (data/copy/<slug>.json): the hook, the facts each line rests on, and the sequences per role.
 *  Written for a person to send by hand; the system never sends messages. */
function copyHtml(key) {
  const f = path.join(root, 'data', 'copy', key.replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-') + '.json');
  if (!existsSync(f)) return '';
  let j;
  try { j = JSON.parse(readFileSync(f, 'utf8')); } catch { return ''; }
  if (j.version === 3) {
    const cl = new Map((j.claims ?? []).map((x) => [x.id, x]));
    const ok = new Set(j.approved?.ids ?? []);
    const LABEL = { dm: 'Decision-maker', champion: 'Sponsorship and sales', marketing: 'Marketing', route: 'Someone else on the team' };
    const one = (m, label) => `<div class="msg"><div class="mh">${esc(label)} <span class="mute">· ${String(m.text).length} characters · ${ok.has(m.id) ? 'approved' : 'not approved yet'}</span>${(m.uses ?? []).map((i) => `<sup title="${esc(cl.get(i)?.says ?? '')}">[${esc(i)}]</sup>`).join('')}</div><div class="mt">${esc(m.text)}</div></div>`;
    return `${j.hold ? `<p style="color:#b26a00;font-weight:600">On hold: ${esc(j.hold)}</p>` : ''}${j.asset?.file ? `<p><b>The list:</b> ${esc(j.asset.n)} companies, built ${esc(String(j.asset.built_at ?? '').slice(0, 10))} (<a href="/outreach/list?slug=${esc(key.replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-'))}" target="_blank">open</a>)</p>` : ''}
${Object.entries(j.messages ?? {}).flatMap(([r, l]) => l.map((m) => one(m, LABEL[r] ?? r))).join('')}${(j.people ?? []).map((m) => one({ ...m, id: m.id ?? `p-${m.person_key}` }, m.name ?? m.person_key)).join('')}${j.delivery?.text ? one({ ...j.delivery, id: 'delivery' }, 'To send with the list') : ''}
<h3>What each line rests on</h3><table><tr><th></th><th>Claim</th><th>Confirmed</th><th>Source</th></tr>${[...cl.values()].map((x) => `<tr><td>${esc(x.id)}</td><td>${esc(x.says)}</td><td class="mute">${x.verified_at ? esc(x.verified_at) : `<b>no</b>: ${esc(x.why_not ?? '')}`}</td><td class="mute">${/^https?:/.test(x.source ?? '') ? `<a href="${esc(x.source)}" target="_blank" rel="noopener">source</a>` : esc(x.source ?? '')}</td></tr>`).join('')}</table>
<p class="mute">Written ${esc(j.written_at ?? '')}. Approve wording on the <a href="/campaign">campaign page</a>; send by hand from the desk.</p>`;
  }
  const facts = new Map((j.facts_used ?? []).map((x) => [x.id, x]));
  const src = (u) => (/^https?:/.test(String(u ?? '')) ? `<a href="${esc(u)}" target="_blank" rel="noopener">source</a>` : esc(u ?? ''));
  const uses = (ids) => (ids ?? []).filter((i) => facts.has(i)).map((i) => `<sup title="${esc(facts.get(i).fact)}">[${esc(i)}]</sup>`).join('');
  const msg = (s) => `<div class="msg"><div class="mh">Message ${s.step}${s.purpose ? ` · <span class="mute">${esc(s.purpose)}</span>` : ''} <span class="mute">· ${String(s.text).length} characters</span>${uses(s.uses)}</div><div class="mt">${esc(s.text)}</div>${s.voice ? `<div class="mute" style="margin-top:6px;font-size:13px"><b>Optional voice note (20–30 s):</b> ${esc(s.voice)}</div>` : ''}</div>`;
  const seq = (k, label) => {
    const s = j.sequences?.[k];
    if (!s?.steps?.length) return '';
    return `<h3>${esc(label)}: ${esc(s.who ?? '')}</h3>${s.steps.map(msg).join('')}`;
  };
  const ppl = (j.people ?? []).filter((p) => p.step1);
  return `${j.hold ? `<p style="color:#b26a00;font-weight:600">On hold: ${esc(j.hold)}</p>` : ''}${j.hook ? `<div class="angle"><b>${esc(j.hook.angle ?? '')}</b><div class="w">${esc(j.hook.summary ?? '')}</div></div>` : ''}
${j.asset ? `<p><b>What we offer first:</b> ${esc(j.asset.what ?? '')}${j.asset.status ? ` <span class="mute">(${esc(j.asset.status)})</span>` : ''}</p>` : ''}
${seq('champion', 'Champion')}${seq('dm', 'Decision-maker')}${seq('route', 'Someone else on the team')}
${ppl.length ? `<h3>Written for named people (first message)</h3>${ppl.map((p) => `<div class="msg"><div class="mh">${esc(p.name)} <span class="mute">· ${esc(p.role ?? p.sequence ?? '')} · ${String(p.step1).length} characters</span>${uses(p.uses)}</div><div class="mt">${esc(p.step1)}</div></div>`).join('')}` : ''}
${j.email ? `<h3>Email version</h3><div class="msg"><div class="mh">Subject: ${esc(j.email.subject ?? '')}</div><div class="mt">${esc(j.email.body ?? '')}</div></div>` : ''}
${facts.size ? `<h3>What each line rests on</h3><table><tr><th></th><th>Fact</th><th>Seen</th><th>Source</th></tr>${[...facts.values()].map((x) => `<tr><td>${esc(x.id)}</td><td>${esc(x.fact)}${x.verified === false ? ' <b>(unverified: check before sending)</b>' : ''}</td><td class="mute">${esc(x.seen ?? '')}</td><td class="mute">${src(x.source)}</td></tr>`).join('')}</table>` : ''}
${(j.check_before_sending ?? []).length ? `<p><b>Check before sending:</b></p><ul>${j.check_before_sending.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}
<p class="mute">Written ${esc(j.written_at ?? '')}. Sent by hand only; mark each one sent on the outreach desk.</p>`;
}

/** Edge card: dated, sourced facts from outside LinkedIn (technology set-up, page changes, company registers). Each line says how it was read. */
function edgeHtml(d) {
  const F = d.facts ?? {};
  const rows = [];
  const tag = (t) => ' <span class="mute">(' + esc(t) + ')</span>';
  if (F.event_app || F.ticketing) rows.push('<li><b>Event platform:</b> ' + esc([F.event_app, F.ticketing].filter(Boolean).join(', ')) + tag('seen in their home page source, ' + String(F.tech_checked_at ?? '').slice(0, 10)) + '</li>');
  if (Array.isArray(F.runs_ads)) rows.push('<li><b>Paid advertising:</b> ' + (F.runs_ads.length ? 'pixels on their home page: ' + esc(F.runs_ads.join(', ')) : 'no advertising pixel on the home page') + tag('home page source') + '</li>');
  if (F.email_setup) rows.push('<li><b>Email set-up:</b> ' + esc([F.email_setup.mx, F.email_setup.spf ? 'SPF set' : 'no SPF', 'DMARC ' + F.email_setup.dmarc].filter(Boolean).join(' · ')) + tag('public DNS') + '</li>');
  for (const j of F.job_text ?? []) rows.push('<li><b>Advert: ' + esc(j.title) + '</b>' + (j.tools?.length ? '<br>Tools named: ' + esc(j.tools.join(', ')) : '') + (j.reports_to ? '<br>Reports to: ' + esc(j.reports_to) : '') + (j.change?.[0] ? '<br>“' + esc(j.change[0].evidence) + '”' : '') + (j.urgency?.[0] ? '<br>Urgency: “' + esc(j.urgency[0].evidence) + '”' : '') + tag('advert text on LinkedIn, ' + String(j.at ?? '').slice(0, 10)) + '</li>');
  for (const r of F['registry.uk'] ?? []) {
    if (r.error) continue;
    const bits = [r.status, r.accounts?.last_made_up_to ? 'accounts to ' + r.accounts.last_made_up_to + (r.accounts.overdue ? ', OVERDUE' : '') : null, 'charges outstanding: ' + (r.charges?.outstanding ?? 0)];
    const live = (r.officers ?? []).filter((o) => !o.resigned).slice(0, 4).map((o) => o.name + ' (' + String(o.role).replace(/-/g, ' ') + ')').join('; ');
    const psc = (r.pscs ?? []).filter((p) => !p.ceased).slice(0, 3).map((p) => p.name).join('; ');
    rows.push('<li><b>' + esc(r.name) + ' (' + esc(r.number) + '):</b> ' + esc(bits.filter(Boolean).join(' · ')) + (live ? '<br>Officers: ' + esc(live) : '') + (psc ? '<br>Controlling person(s): ' + esc(psc) : '') + (r.warning ? '<br><b>Check:</b> ' + esc(r.warning) : '') + tag('Companies House API, ' + String(r.at ?? '').slice(0, 10)) + '</li>');
  }
  const sig = (d.signals ?? []).filter((x) => /^(change|registry)\./.test(x.type)).slice(0, 8);
  for (const x of sig) rows.push('<li><b>' + esc(x.type.replace('.', ': ').replace(/_/g, ' ')) + '</b> ' + esc(String(x.evidence).slice(0, 260)) + tag(String(x.at ?? x.seen_at ?? '').slice(0, 10) + (x.url ? ', ' + x.url.replace(/^https?:\/\//, '').slice(0, 50) : '')) + '</li>');
  return rows.length ? '<ul>' + rows.join('') + '</ul>' : '';
}
/** what the people at this account posted themselves (read by src/tasks/read-person-posts.js), newest first */
function peoplePostsHtml(a) {
  try {
    const st = open('people.db').prepare("SELECT * FROM person_posts WHERE person_key = ? AND text <> '' ORDER BY posted_at DESC LIMIT 3");
    const rows = a.people.flatMap((p) => st.all(p.person_key).map((x) => ({ ...x, name: p.name }))).sort((x, y) => String(y.posted_at ?? '').localeCompare(String(x.posted_at ?? ''))).slice(0, 12);
    return rows.length ? '<ul>' + rows.map((x) => '<li><b>' + esc(x.name) + '</b> <span class="mute">' + (x.kind === 'repost' ? 'reposted · ' : '') + 'about ' + esc(String(x.posted_at ?? '').slice(0, 10) || 'date unknown') + '</span> ' + esc(x.text.replace(/\s+/g, ' ').slice(0, 280)) + (x.url ? ' <a href="' + esc(x.url) + '" target="_blank" rel="noopener">post</a>' : '') + '</li>').join('') + '</ul>' : '';
  } catch {
    return ''; // nothing read yet
  }
}
export async function html(key) {
  const b = await brief(key);
  if (!b) return null;
  const { a, c, d, events, overlaps, gaps } = b;
  const role = (r) => d.orgs.filter((o) => o.role === r);
  const list = (xs, n = 40) => xs.slice(0, n).map((o) => esc(o.org_name ?? o.org_key)).join(' · ') + (xs.length > n ? ` · and ${xs.length - n} more` : '');
  const people = a.people.filter((p) => p.slot !== 'CO' || p.state !== 'known').slice(0, 15);
  const STATE = { accepted: 'connected', pending: 'invitation pending', queued: 'invitation planned', unanswered: 'no answer', unknown: 'left Sent, answer not known yet', not_accepted: 'not accepted', known: 'not invited yet' };
  const sec = (title, body) => (body ? `<section><h2>${title}</h2>${body}</section>` : '');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Brief · ${esc(a.name)}</title>
<style>
:root { --bg:#fff; --ink:#18202c; --mute:#5d6878; --line:#e1e5eb; --accent:#0a66c2; --soft:#eef4fb; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg:#12161c; --ink:#e7eaf0; --mute:#9aa5b5; --line:#2a313c; --accent:#62acff; --soft:#18273a; } }
:root[data-theme="dark"] { --bg:#12161c; --ink:#e7eaf0; --mute:#9aa5b5; --line:#2a313c; --accent:#62acff; --soft:#18273a; }
* { box-sizing:border-box; } body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.55 "Segoe UI", system-ui, sans-serif; }
main { max-width:860px; margin:0 auto; padding:24px 16px 60px; }
h1 { font-size:24px; margin:0 0 2px; } h2 { font-size:12px; text-transform:uppercase; letter-spacing:.06em; color:var(--mute); margin:0 0 8px; }
section { border-top:1px solid var(--line); padding:14px 0; } a { color:var(--accent); }
.mute { color:var(--mute); } .kpis { display:grid; grid-template-columns:repeat(auto-fit, minmax(130px, 1fr)); gap:10px; margin:14px 0; }
.kpis div { background:var(--soft); border-radius:10px; padding:10px 12px; font-size:12px; color:var(--mute); } .kpis b { display:block; font-size:18px; color:var(--ink); }
.angle { border-left:3px solid var(--accent); padding:4px 0 4px 12px; margin:0 0 12px; } .angle b { font-size:15px; } .angle .w { color:var(--mute); font-size:13px; }
table { width:100%; border-collapse:collapse; font-size:13px; } td, th { text-align:left; padding:5px 6px; border-top:1px solid var(--line); vertical-align:top; } th { color:var(--mute); font-weight:600; border-top:0; }
ul { margin:0; padding-left:18px; } .bar { display:flex; gap:10px; align-items:center; flex-wrap:wrap; }
h3 { font-size:14px; margin:14px 0 6px; } .msg { background:var(--soft); border-radius:10px; padding:10px 12px; margin:0 0 8px; } .msg .mh { font-size:12px; font-weight:600; margin-bottom:4px; } .msg .mt { white-space:pre-wrap; font-size:14px; } sup { color:var(--accent); margin-left:2px; }
@media print { .noprint { display:none; } body { font-size:12px; } section { break-inside:avoid; } }
</style></head><body><main>
<div class="bar noprint"><a href="/accounts">← Accounts</a><span style="flex:1"></span><button onclick="print()">Print / save as PDF</button></div>
<h1>${esc(a.name)}</h1>
<div class="mute">${esc([c.type_label ?? a.type, a.size ?? a.size_band, a.hq].filter(Boolean).join(' · '))}${a.website ? ` · <a href="${esc(a.website)}" target="_blank" rel="noopener">website</a>` : ''}${a.linkedin_url ? ` · <a href="${esc(a.linkedin_url)}" target="_blank" rel="noopener">LinkedIn</a>` : ''}</div>
<div class="kpis">
  <div><b>${esc(a.tier === 'focus' ? (a.decision === 'approved' ? 'Focus ✓' : 'Focus (provisional)') : a.tier)}</b>tier${a.rank ? ` · rank #${a.rank}` : ''}</div>
  <div><b>${a.rank_score ?? a.need.score}</b>need for outbound${a.need.provisional ? ' (expected)' : ''}</div>
  <div><b>${esc(a.stage_label)}</b>${a.counts.accepted}/${a.target} connected</div>
  <div><b>${esc(a.owner ?? '—')}</b>owner</div>
  ${events[0] ? `<div><b>${weeksTo(events[0].starts_on)} weeks</b>to ${esc(events[0].name)}</div>` : ''}
</div>
${(a.warnings ?? []).length ? `<p style="color:#c0362c">⚠ ${a.warnings.map(esc).join(' · ')}</p>` : ''}
${sec('Message copy', copyHtml(a.company_key ?? key))}
${sec(copyHtml(a.company_key ?? key) ? 'Pitch angles (from the facts)' : 'Pitch angles (from the facts; wording comes later)',b.angles.length ? b.angles.map((x) => `<div class="angle"><b>${esc(x.angle)}</b><div class="w">Why: ${esc(x.why)}</div><div>${esc(x.offer)}</div></div>`).join('') : '<span class="mute">No strong angle yet: research is thin.</span>')}
${sec('Their events', events.length ? `<table><tr><th>Event</th><th>Starts</th><th>Weeks away</th><th>Source</th></tr>${events.map((e) => `<tr><td>${esc(e.name)}</td><td>${esc(e.starts_on)}${e.precision === 'month' ? ' (month)' : ''}</td><td>${weeksTo(e.starts_on)}</td><td class="mute">${e.url ? `<a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.source)}</a>` : esc(e.source)}</td></tr>`).join('')}</table>` : '')}
${sec('Who already buys from them', d.orgs.length ? `${role('sponsor').length ? `<p><b>Sponsors (${role('sponsor').length}):</b> ${list(role('sponsor'))}</p>` : ''}${role('partner').length ? `<p><b>Partners (${role('partner').length}):</b> ${list(role('partner'))}</p>` : ''}${role('exhibitor').length ? `<p><b>Exhibitors (${role('exhibitor').length}):</b> ${list(role('exhibitor'), 60)}</p>` : ''}${role('mentioned').length ? `<p class="mute"><b>Mentioned in posts:</b> ${list(role('mentioned'), 25)}</p>` : ''}${d.facts.prospectus_urls ? `<p>Prospectus: ${d.facts.prospectus_urls.map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener">PDF</a>`).join(' · ')}</p>` : ''}${(d.facts.prices ?? []).length ? `<p class="mute">Prices seen: ${[...new Set(d.facts.prices.map((p) => money(p) + (p.perSqm ? ' per m²' : '')))].slice(0, 8).join(' · ')}</p>` : ''}` : '')}
${sec('Also at other events we track (the market map)', overlaps.length ? `<ul>${overlaps.slice(0, 15).map((o) => `<li><b>${esc(o.name)}</b> <span class="mute">also at ${esc(o.at.slice(0, 4).join(', '))}</span></li>`).join('')}</ul>` : '')}
${sec('Signals of need', `<table><tr><th>Factor</th><th>Value</th><th>Evidence</th></tr>${a.need.factors.map((f) => `<tr><td>${esc(f.factor)}</td><td>${Math.round(f.value * 100)}%</td><td class="mute">${esc(f.evidence.join(' · ') || '—')}</td></tr>`).join('')}</table>`)}
${sec('Their commercial team and open roles', `${d.jobs.length ? `<p><b>Hiring:</b> ${d.jobs.map((j) => `${esc(j.title)}${j.posted ? ` <span class="mute">(${esc(j.posted)})</span>` : ''}`).join(' · ')}</p>` : ''}${d.facts.posts_per_week != null ? `<p class="mute">LinkedIn: ${d.facts.followers ? `${Number(d.facts.followers).toLocaleString('en-GB')} followers · ` : ''}${d.facts.posts_per_week} posts a week · last post ${esc(String(d.facts.last_post_at ?? '').slice(0, 10))}</p>` : ''}`)}
${sec('Edge: from public records and their own site (each line says how it was read)', edgeHtml(d))}
${sec('Dossier — what we know and what to do with it', dossierHtml(a.company_key ?? key))}
${lookalikeHtml(a.company_key ?? key) ? sec('Lookalike prospects: companies that look like the sponsors already in the room', lookalikeHtml(a.company_key ?? key)) : ''}
${sec('Sponsor gap: companies at rival events, not at this one', gapHtml(a.company_key ?? key))}
${(d.facts.search_news ?? []).length || (d.facts.search_scale ?? []).length ? sec('In the news and on the web', `${(d.facts.search_news ?? []).length ? `<ul>${d.facts.search_news.map((n) => `<li><a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.title)}</a> <span class="mute">${esc(n.source)}${n.at ? ' · ' + esc(String(n.at).slice(0, 10)) : ''}</span></li>`).join('')}</ul>` : ''}${(d.facts.search_scale ?? []).length ? `<p class="mute">Scale quoted online: ${d.facts.search_scale.map(esc).join(' · ')}</p>` : ''}${(d.facts.search_pages ?? []).length ? `<p class="mute">Sponsor / exhibit pages: ${d.facts.search_pages.map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.title || p.url)}</a>`).join(' · ')}</p>` : ''}`) : ''}
${sec('Relationship',`<p class="mute">Next step: <b>${esc(a.next.text)}</b></p>${people.length ? `<table><tr><th>Person</th><th>Role</th><th>Slot</th><th>Status</th></tr>${people.map((p) => `<tr><td>${p.profile_url ? `<a href="${esc(p.profile_url)}" target="_blank" rel="noopener">${esc(p.name)}</a>` : esc(p.name)}</td><td class="mute">${esc(String(p.title ?? '').slice(0, 90))}</td><td>${esc(p.slot)}</td><td>${esc(STATE[p.state] ?? p.state)}${p.outreach ? ` · desk: ${esc(p.outreach.replace('_', ' '))}` : ''}</td></tr>`).join('')}</table>` : '<span class="mute">Nobody known yet.</span>'}${a.note ? `<p><b>Team note:</b> ${esc(a.note)}</p>` : ''}`)}
${sec('What their people post', peoplePostsHtml(a))}
${sec('What we still don’t know', gaps.length ? `<ul>${gaps.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>` : '<span class="mute">Nothing obvious.</span>')}
<p class="mute" style="margin-top:20px">Generated ${new Date().toLocaleString('en-GB')} from LinkedIn and website research. Evidence quotes are the companies' own words.</p>
</main></body></html>`;
}
