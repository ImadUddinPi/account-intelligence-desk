// Shared by the desk pages: fetching, the toast with its undo, the track, dates, and the one hover card (evidence-ui.js).
import * as E from '/outreach-evidence-ui.js';
import { forLogin, viewLogin } from '/outreach-client.js';
export { E, forLogin, viewLogin };
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const get = (u) => fetch(forLogin(u), { cache: 'no-store' }).then((r) => r.json());
export const post = (u, body = {}) => fetch(forLogin(u), { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json()).catch(() => ({ ok: false, error: 'the desk does not answer' }));
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const DAY = 86400000;
export const day = (d, more = {}) => (d ? new Date(String(d).length === 10 ? `${d}T12:00:00` : d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...more }) : '');
export const when = (d) => {
  if (!d) return '';
  const n = Math.round((new Date(new Date(d).toDateString()) - new Date(new Date().toDateString())) / DAY);
  return n === 0 ? 'today' : n === -1 ? 'yesterday' : n === 1 ? 'tomorrow' : n < 0 && n > -7 ? `${-n} days ago` : day(d);
};
export const clock = (d) => new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
/** n working days from now, as a date input wants it */
export const inDays = (n) => { const d = new Date(Date.now() + n * DAY); while (d.getDay() % 6 === 0) d.setDate(d.getDate() + 1); return d.toLocaleDateString('sv-SE'); };

let bar = null;
let timer = 0;
/** stay: until the next one, for something that takes a while */
export function toast(text, { undo = null, stay = false, go = null } = {}) {
  bar ??= document.body.appendChild(Object.assign(document.createElement('div'), { className: 'toast', hidden: true }));
  bar.setAttribute('role', 'status');
  bar.innerHTML = `<span>${esc(text)}</span>${undo ? '<button type="button">Undo</button>' : ''}${go ? `<a href="${esc(go.url)}">${esc(go.text)}</a>` : ''}`;
  bar.hidden = false;
  try { bar.popover = 'manual'; bar.hidePopover(); } catch {} // shown anew, it stands above an open dialog too
  try { bar.showPopover(); } catch {}
  if (undo) bar.querySelector('button').onclick = () => { bar.hidden = true; undo(); };
  clearTimeout(timer);
  timer = setTimeout(() => (bar.hidden = true), stay ? 100000 : undo || text.length > 90 ? 9000 : 5000);
}

// ---- a new reply shows on every open desk page within seconds (src/inbox/lookout.js writes it down, src/inbox/pulse.js tells it)
let pulse = null; // the last thing this page knows of
let inbox = null; // and how the chats stood
export const live = { ok: false, text: '' };
async function beat() {
  const r = await fetch(forLogin(`/api/desk/pulse${pulse == null ? '' : `?since=${pulse}`}`), { cache: 'no-store' }).then((x) => x.json()).catch(() => null);
  if (!r?.last && r?.last !== 0) return;
  const first = pulse == null;
  pulse = r.last;
  Object.assign(live, r.watch);
  for (const el of document.querySelectorAll('[data-live]')) showLive(el);
  if (!first && inbox !== r.chats) dispatchEvent(new Event('desk:chats'));
  inbox = r.chats;
  if (first || !r.news.length) return;
  const n = r.news.at(-1);
  toast(`${n.name} wrote: ${n.text.replace(/\s+/g, ' ').slice(0, 140)}${n.text.length > 140 ? '...' : ''}`, { stay: true, go: { text: 'Open', url: forLogin(n.deal ? `/desk/deals?id=${n.deal}` : `/desk/chats?key=${encodeURIComponent(n.key)}`) } });
  dispatchEvent(new CustomEvent('desk:news', { detail: r.news }));
}
export const showLive = (el) => { el.className = `live ${live.ok ? 'on' : ''}`; el.textContent = live.ok ? 'Live' : live.text ? 'Not live' : ''; el.title = live.text; };
if (location.pathname.startsWith('/desk/')) {
  beat();
  setInterval(() => !document.hidden && beat(), 4000);
  document.addEventListener('visibilitychange', () => !document.hidden && beat());
}

const STOPS = ['not_started', 'invited', 'accepted', 'messaged', 'replied', 'deal'];
const NAMES = { not_started: 'Not started', invited: 'Invited', accepted: 'Accepted', messaged: 'Messaged', replied: 'Replied', deal: 'Deal', won: 'Won', lost: 'Lost', later: 'Later', do_not_contact: 'Do not contact' };
export { NAMES as STATUS, STOPS };
/** where: { status, text }. counts: numbers on the stops instead of a position */
export function track(where, counts = null) {
  const at = STOPS.indexOf(where?.status);
  return `<ol class="track" aria-label="${esc(counts ? 'How far its companies have come' : `Status: ${NAMES[where?.status] ?? ''}`)}">${STOPS.map((s, i) => `<li class="${counts ? (counts[s] ? 'on' : '') : i < at ? 'on' : i === at ? 'on at' : ''}">${counts ? `<b>${counts[s] ?? 0}</b>` : ''}${NAMES[s]}</li>`).join('')}</ol>`;
}
/** the same in a table row: dots for how far, or the word it ended with */
export function status(s, text = '') {
  const at = STOPS.indexOf(s);
  if (at < 0) return `<span class="end ${esc(s)}" title="${esc(text)}">${esc(NAMES[s] ?? s)}</span>`;
  return `<span title="${esc(text)}"><span class="dots" aria-hidden="true">${STOPS.map((x, i) => `<i class="${i <= at && at ? 'on' : ''}"></i>`).join('')}</span> ${esc(NAMES[s])}</span>`;
}
export const outside = (u, label) => (/^https?:/.test(u ?? '') ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(label ?? new URL(u).hostname.replace(/^www\./, ''))}</a>` : esc(label ?? ''));
export const company = (key, name) => (key ? `<a href="${forLogin(`/desk/companies?key=${encodeURIComponent(key)}`)}">${esc(name)}</a>` : esc(name ?? ''));

/** the marks of a written message behind its score */
export function score(m) {
  if (m.score == null) return '<span class="bad">Not marked</span>';
  const rows = (m.points ?? []).map((p) => `<tr><td>${esc(p.name)}</td><td>${p.points} of ${p.max}</td></tr>${p.lost.map((l) => `<tr><td colspan="2" class="mu sm">"${esc(l.words)}": ${esc(l.why)}</td></tr>`).join('')}`).join('');
  return E.note(`${m.score} of 100`, `<section><div class="says">${m.score} of 100, the pass mark is 80</div><table class="marks">${rows}</table><div class="m">Marked by a second reader that did not write it. It is a judgement: nobody knows yet whether it predicts replies.</div></section>`, { state: m.score >= 80 ? 'ok' : 'old', cls: 'num' });
}
export function must(m) {
  const bad = (m.must ?? []).filter((x) => !x.ok);
  if (!m.must?.length) return '';
  return E.note(bad.length ? `${plural(bad.length, 'condition')} not met` : 'All conditions met', `<section>${m.must.map((x) => `<div class="${x.ok ? 'ok' : 'bad'}">${x.ok ? '✓' : '✗'} ${esc(x.name)}</div>${x.why ? `<div class="m">${esc(x.why)}</div>` : ''}`).join('')}</section>`, { state: bad.length ? 'old' : 'ok' });
}
export const ours = (m) => (m.ours?.length ? E.note('Has something from our system', `<section>${m.ours.map((o) => `<q>${esc(o.part)}</q><div class="m">${esc(o.why)}</div>`).join('')}<div class="m">Everything else follows the usual pattern.</div></section>`) : '');

/** claims confirmed by hand from any hover card */
E.start({ onConfirm: async (slug, id) => { const r = await post('/api/outreach/claim', { slug, id }); toast(r.ok ? 'Marked as checked by you' : r.error); dispatchEvent(new Event('desk:reload')); } });
/** Claude writes one message; calls back when it is there */
export async function writeFor(key, { kind = null, note = '' } = {}) {
  const r = await post('/api/desk/write', { key, kind, note });
  if (!r.ok) return { error: r.error };
  for (let i = 0; i < 100; i++) {
    await new Promise((ok) => setTimeout(ok, 3000));
    const s = await get(`/api/desk/write?key=${encodeURIComponent(key)}&since=${encodeURIComponent(r.since)}`).catch(() => ({}));
    if (s.done || s.error) return s;
  }
  return { error: 'no answer after five minutes; the log on System says why' };
}
