// The source of every phrase, one hover away. Shared by the campaign page and the Outreach page (served at
// /outreach-evidence-ui.js). A phrase that rests on a fact is underlined; pointing at it, tabbing to it or tapping it
// opens a card with the fact, the words on the page it was read on, when, until when it may be used, and the link.
//   html(text, { claims, list })   the message as HTML, phrases marked
//   start({ onConfirm })           one listener for the whole page; onConfirm(slug, claimId) for "I checked this"
import { spansOf, standing } from '/outreach-evidence.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = new Map(); // id on the page -> what its card shows
let seq = 0;
const day = (d) => (d ? new Date(String(d).slice(0, 10) + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const host = (u) => { try { const x = new URL(u); return x.hostname.replace(/^www\./, '') + (x.pathname.length > 1 ? x.pathname.replace(/\/$/, '').slice(0, 34) : ''); } catch { return u; } };
const WORST = ['old', 'unchecked', 'soon', 'ok'];
export const LABEL = { ok: 'Confirmed', soon: 'Runs out soon', old: 'Out of date', unchecked: 'Not confirmed' };

const CSS = `
.ev { border-bottom:2px solid var(--ev-ok, #12805c66); cursor:help; border-radius:2px; padding:0 1px; outline-offset:2px; }
.ev[data-s="soon"] { border-color:var(--ev-soon, #b26a00aa); } .ev[data-s="old"], .ev[data-s="unchecked"] { border-color:#c0362c; border-bottom-style:dashed; }
.ev:hover, .ev:focus-visible, .ev.on { background:color-mix(in srgb, var(--accent, #0a66c2) 16%, transparent); }
.evcard { position:fixed; z-index:90; width:min(400px, calc(100vw - 24px)); max-height:min(420px, 70vh); overflow:auto; background:var(--card, #fff); color:var(--ink, #18202c); border:1px solid var(--line, #dfe3e9); border-radius:10px; box-shadow:0 10px 32px #0003; padding:4px 14px; font:13px/1.45 "Segoe UI", system-ui, sans-serif; }
.evcard[hidden] { display:none; }
.evcard section { padding:10px 0; } .evcard section + section { border-top:1px solid var(--line, #dfe3e9); }
.evcard .says { font-weight:600; } .evcard q { display:block; margin:6px 0; padding-left:9px; border-left:3px solid var(--line, #dfe3e9); color:var(--mute, #5d6878); quotes:none; }
.evcard .m { color:var(--mute, #5d6878); font-size:12px; } .evcard a { color:var(--accent, #0a66c2); overflow-wrap:anywhere; }
.evcard .st { font-weight:600; } .evcard .st-ok { color:var(--ok, #12805c); } .evcard .st-soon { color:var(--warn, #9a5b00); } .evcard .st-old, .evcard .st-unchecked { color:var(--bad, #c0362c); }
.evcard button { font:inherit; font-size:12px; padding:2px 8px; border-radius:6px; border:1px solid var(--line, #dfe3e9); background:none; color:inherit; cursor:pointer; margin-top:6px; }
.evrest { font-size:12px; color:var(--mute, #5d6878); margin-top:4px; }`;

const evidenceText = (s) => String(s ?? '').split(' | ').map((x) => x.trim()).filter(Boolean).slice(0, 2).join(' … ').slice(0, 320);

function claimHtml(c, slug) {
  const s = standing(c);
  const link = /^https?:/.test(c.source ?? '') ? `<a href="${esc(c.source)}" target="_blank" rel="noopener">${esc(host(c.source))}</a>` : esc(c.source ?? 'no source on file');
  const when = c.verified_at ? `${c.verified_by === 'owner' ? 'checked by you' : 'seen'} ${day(c.verified_at)}${c.expires_on ? `, good until ${day(c.expires_on)}` : ''}` : esc(c.why_not ?? 'never seen at its source');
  return `<section><div class="says">${esc(c.says)}</div>${c.evidence ? `<q>${esc(evidenceText(c.evidence))}</q>` : ''}<div>${link}</div><div class="m"><span class="st st-${s}">${LABEL[s]}</span> · ${when}</div>${['old', 'unchecked'].includes(s) && slug ? `<button data-evok="${esc(c.id)}" data-evslug="${esc(slug)}">I checked this</button>` : ''}</section>`;
}
function listHtml(l) {
  const top = (l.top ?? []).slice(0, 12);
  return `<section><div class="says">${esc(l.n)} companies on the list${l.exists === false ? ' (the file is missing)' : ''}</div>${l.rivals?.length ? `<div>Seen at ${esc(l.rivals.join(' and '))}, and not found among this show's own.</div>` : ''}${top.length ? `<q>${esc(top.join(', '))}${l.n > top.length ? `, and ${l.n - top.length} more` : ''}</q>` : ''}<div><a href="/outreach/list?slug=${esc(l.slug)}" target="_blank">Open the list</a> · <a href="/outreach/list?slug=${esc(l.slug)}&as=csv">CSV</a></div><div class="m">Built ${day(l.built_at)}. Every company has a link to the page it was seen on.</div></section>`;
}

function mark(ids, claims, ctx) {
  const id = `e${++seq}`;
  const facts = ids.filter((x) => x !== 'list').map((x) => claims.get(x)).filter(Boolean);
  store.set(id, (ids.includes('list') && ctx.list ? listHtml(ctx.list) : '') + facts.map((c) => claimHtml(c, ctx.slug)).join(''));
  const s = facts.map((c) => standing(c)).sort((a, b) => WORST.indexOf(a) - WORST.indexOf(b))[0] ?? 'ok';
  return { id, s };
}

export function html(text, ctx = {}) {
  if (store.size > 6000) store.clear();
  const claims = new Map((ctx.claims ?? []).map((c) => [c.id, c]));
  const { spans, rest } = spansOf(text, { claims: ctx.claims ?? [], list: ctx.list ?? null });
  let out = '';
  let at = 0;
  for (const p of spans) {
    const m = mark(p.ids, claims, ctx);
    out += esc(text.slice(at, p.start)) + `<span class="ev" tabindex="0" role="button" aria-haspopup="dialog" data-ev="${m.id}" data-s="${m.s}">${esc(text.slice(p.start, p.end))}</span>`;
    at = p.end;
  }
  out += esc(text.slice(at));
  if (rest.length) out += `<div class="evrest">Also rests on: ${rest.map((r) => { const m = mark([r], claims, ctx); return `<span class="ev" tabindex="0" role="button" aria-haspopup="dialog" data-ev="${m.id}" data-s="${m.s}">${esc(claims.get(r)?.says ?? r)}</span>`; }).join(' · ')}</div>`;
  return out;
}

export function start({ onConfirm } = {}) {
  const st = document.createElement('style');
  st.textContent = CSS;
  document.head.append(st);
  const card = document.createElement('div');
  card.className = 'evcard';
  card.hidden = true;
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', 'Source');
  document.body.append(card);
  let on = null; // the phrase whose card is open
  let pinned = false; // opened by click or key: stays until Escape or a click elsewhere
  let timer = 0;
  const close = () => { clearTimeout(timer); on?.classList.remove('on'); on = null; pinned = false; card.hidden = true; };
  const open = (el, pin = false) => {
    clearTimeout(timer);
    if (on !== el) {
      on?.classList.remove('on');
      on = el;
      card.innerHTML = store.get(el.dataset.ev) ?? '<section>Reload the page to see this source.</section>';
      card.hidden = false;
      card.scrollTop = 0;
      el.classList.add('on');
    }
    pinned = pin;
    const r = [...el.getClientRects()].at(-1) ?? el.getBoundingClientRect();
    const h = card.offsetHeight;
    const below = r.bottom + 6 + h < innerHeight - 8;
    card.style.left = `${Math.max(12, Math.min(r.left, innerWidth - card.offsetWidth - 12))}px`;
    card.style.top = `${below ? r.bottom + 6 : Math.max(8, el.getBoundingClientRect().top - h - 6)}px`;
  };
  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest?.('.ev');
    if (el && !pinned) { clearTimeout(timer); timer = setTimeout(() => el.isConnected && open(el), on ? 60 : 160); }
    else if (e.target.closest?.('.evcard')) clearTimeout(timer);
  });
  document.addEventListener('mouseout', (e) => {
    if (pinned || !e.target.closest?.('.ev, .evcard') || e.relatedTarget?.closest?.('.evcard') || (on && e.relatedTarget === on)) return;
    clearTimeout(timer);
    timer = setTimeout(close, 220); // time to move the mouse into the card
  });
  document.addEventListener('click', (e) => {
    const ok = e.target.closest('[data-evok]');
    if (ok) { onConfirm?.(ok.dataset.evslug, ok.dataset.evok); return close(); }
    const el = e.target.closest('.ev');
    if (el) return on === el && pinned ? close() : open(el, true);
    if (on && !e.target.closest('.evcard')) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && on) { const el = on; close(); el.focus?.({ preventScroll: true }); e.stopPropagation(); }
    else if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('ev')) { e.preventDefault(); e.stopPropagation(); open(e.target, true); card.querySelector('a, button')?.focus({ preventScroll: true }); }
  }, true);
  addEventListener('scroll', (e) => { if (on && !card.contains(e.target)) close(); }, true);
  return { close };
}

/** any words with a source card behind them: a claim in a side list, the list's name */
export function tag(label, ids, ctx = {}) {
  const m = mark(ids, new Map((ctx.claims ?? []).map((c) => [c.id, c])), ctx);
  return `<span class="ev" tabindex="0" role="button" aria-haspopup="dialog" data-ev="${m.id}" data-s="${m.s}">${esc(label)}</span>`;
}
/** any words with a card of our own behind them (marks, a status, a rule). label is text, card is HTML */
export function note(label, card, { state = 'ok', cls = '' } = {}) {
  const id = `e${++seq}`;
  store.set(id, card);
  return `<span class="ev ${cls}" tabindex="0" role="button" aria-haspopup="dialog" data-ev="${id}" data-s="${state}">${esc(label)}</span>`;
}
