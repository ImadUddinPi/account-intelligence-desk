// The conversation on Today and on the deal page: the bubbles, long ones cut short until "Show more", and what kind of reply
// it was. How that is shown follows from the room there is (ui.css, "the conversation"):
//   room beside the message, and a tall window   the seven flags stand on a mast beside a reply that has no label yet
//   room beside the message                      the flag that was picked flies there with its name
//   little room                                  a small tag, and what was picked as a chip on the message
// Every one of them opens the same menu to pick or change the label.
//   talk(list)     list: [{ id, by, text, at, timed, label, suggested }], oldest first
//   onLabel(fn)    fn(action, extra) when one is picked: an action of /api/outreach/act and what goes with it
//   openLabel()    the menu for their last message, from the keyboard
import { esc, when, clock, inDays, toast } from '/desk/ui.js';
import { flag, atSea } from '/desk/flags.js';
import { LABELS, labelOf } from '/campaign-labels.js';

const TAG = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M3.5 14.5v-13M3.5 2.5h9l-2.4 3 2.4 3h-9"/></svg>';
const LINES = 5; // up to this many a message stands as it is; a longer one shows one less
const whole = new Set();   // messages the owner opened
const shown = new Map();   // id -> the message, for the menu
let raised = null;         // the message that has just got its flag: it goes up once

const mast = (m, last) => {
  const l = labelOf(m.label);
  if (l) return `<div class="mast"><button type="button" class="flown ${raised === String(m.id) ? 'up' : ''}" data-tag="${m.id}" aria-haspopup="menu" title="${esc(atSea(m.label))}">${flag(l.id)}<span>${esc(l.name)}</span></button></div>`;
  const like = last ? labelOf(m.suggested?.label)?.id : null;
  const all = last ? `<div class="hoist" role="group" aria-label="What kind of reply is this?">${LABELS.map((x) => `<button type="button" data-pick="${x.id}" data-of="${m.id}" class="${x.id === like ? 'like' : ''}" title="${esc(x.does)}">${flag(x.id)}<span>${esc(x.name)}</span></button>`).join('')}</div>` : '';
  return `<div class="mast ${last ? 'waits' : ''}">${all}<button type="button" class="tag" data-tag="${m.id}" aria-haspopup="menu" aria-label="Label this message">${TAG}</button></div>`;
};
export function talk(list) {
  if (!list.length) return '';
  const last = list.findLast((m) => m.by === 'them')?.id;
  const html = `<div class="talk">${list.map((m) => {
    if (!m.text) return '';
    const theirs = m.by === 'them' && m.id != null;
    if (theirs) shown.set(String(m.id), { ...m, last: m.id === last });
    return `<div class="${m.by}"><div class="bubble"><div class="say cut" ${m.id != null ? `data-say-id="${m.id}"` : ''}>${esc(m.text)}</div><button type="button" class="on" data-whole hidden>Show more</button><small>${m.by === 'us' ? 'You' : 'They'}, ${when(m.at)}${m.timed ? ` at ${clock(m.at)}` : ''}</small></div>${theirs ? mast(m, m.id === last) : ''}</div>`;
  }).join('')}</div>`;
  raised = null;
  return html;
}

// ---------------------------------------------------------------- long messages
const words = new WeakMap(); // bubble -> its whole text: the short view leaves the empty lines out, so it shows words
function cut(root = document) {
  for (const el of root.querySelectorAll('.talk .say')) {
    const b = el.nextElementSibling;
    if (!el.clientWidth) continue; // folded away: measured when it is on screen
    if (!words.has(el)) words.set(el, el.textContent);
    const all = words.get(el);
    const lines = (t) => { el.textContent = t; return Math.round(el.scrollHeight / parseFloat(getComputedStyle(el).lineHeight)); };
    const tall = lines(all) > LINES;
    const long = tall && lines(all.replace(/\n\s*\n/g, '\n')) > LINES; // else it fits once the empty lines are out
    const open = long && whole.has(el.dataset.sayId);
    if (open) el.textContent = all;
    el.classList.toggle('cut', long && !open);
    b.hidden = !long;
    b.textContent = open ? 'Show less' : 'Show more';
    b.setAttribute('aria-expanded', String(open));
  }
}
// measured again whenever a conversation appears or gets another width: a window made smaller, a pane that opens
const sizes = new ResizeObserver((l) => { for (const x of l) cut(x.target.parentElement ?? document); });
new MutationObserver((l) => {
  for (const m of l) for (const n of m.addedNodes) if (n.nodeType === 1) for (const t of n.matches('.talk') ? [n] : n.querySelectorAll('.talk')) { cut(t.parentElement); sizes.observe(t); }
}).observe(document.body, { childList: true, subtree: true });

// ---------------------------------------------------------------- the menu
let pick = () => {};
export const onLabel = (fn) => (pick = fn);
let box = null;
let at = null;      // the button it belongs to
let of = null;      // the message it is about
let fixed = false;  // opened by a click: it stays until something is picked, Escape or a click elsewhere
let timer = 0;
const isOpen = () => !!box && !box.hidden;
const close = (back = false) => { clearTimeout(timer); if (!isOpen()) return; box.hidden = true; const b = at; at = null; b?.setAttribute('aria-expanded', 'false'); if (back) b?.focus(); };

function place() {
  const a = at.getBoundingClientRect();
  const w = box.offsetWidth;
  const h = box.offsetHeight;
  box.style.left = `${a.right + 8 + w < innerWidth ? a.right + 6 : Math.max(8, a.left - w - 6)}px`;
  box.style.top = `${Math.max(8, Math.min(a.top - 12, innerHeight - h - 8))}px`;
}
function show(b, id, click) {
  close();
  box ??= document.body.appendChild(Object.assign(document.createElement('div'), { className: 'tags' }));
  at = b;
  of = id;
  fixed = click;
  box.hidden = false;
  b.setAttribute('aria-expanded', 'true');
}
function open(b, click) {
  const m = shown.get(b.dataset.tag);
  if (!m) return;
  if (at === b && isOpen()) { fixed ||= click; if (click) box.querySelector('button')?.focus(); return; }
  show(b, b.dataset.tag, click);
  const s = m.last ? m.suggested : null;
  const like = labelOf(s?.label)?.id;
  const now = labelOf(m.label)?.id;
  box.innerHTML = `${!now && like ? `<p>Looks like <b>${esc(labelOf(like).name)}</b>${s.sure === false ? ', not surely' : ''}</p>` : m.last ? '' : '<p>An earlier message: this only marks it</p>'}<div role="menu" aria-label="What kind of reply is this?">${LABELS.map((l) => `<button type="button" role="menuitem" data-pick="${l.id}" class="${l.id === now ? 'now' : l.id === like && !now ? 'like' : ''}">${flag(l.id)}<span><b>${l.name}</b>${m.last ? esc(l.does) : ''}</span></button>`).join('')}</div>`;
  place();
  if (click) box.querySelector('.like, .now, button').focus();
}
/** a label that needs a date or a name asks for it in the menu's place */
function ask(l, m) {
  const s = m.suggested;
  box.innerHTML = `<form data-form="${l.id}"><p>${flag(l.id)} <b>${esc(l.name)}</b></p>${l.asks === 'name' ? `<label class="f">Who did they name? Leave empty if nobody<input type="text" name="v" value="${esc(s?.name ?? '')}"></label>` : `<label class="f">${l.asks === 'back' ? 'When are they back?' : 'Write to them again on'}<input type="date" name="v" min="${inDays(1)}" value="${esc(s?.date ?? (l.asks === 'back' ? '' : inDays(60)))}"></label>`}<div class="act"><button type="submit" class="b main">Save</button><button type="button" class="b" data-stop>Cancel</button></div></form>`;
  fixed = true;
  place();
  box.querySelector('input').focus();
}
const done = (id, action, extra) => { close(); raised = String(id); pick(action, { ...extra, event: Number(id) }); };
export function openLabel() {
  const b = [...document.querySelectorAll('.talk [data-tag]')].findLast((x) => shown.get(x.dataset.tag)?.last);
  if (!b) return;
  b.closest('.them').scrollIntoView({ block: 'nearest' });
  b.offsetParent ? open(b, true) : b.closest('.mast').querySelector('.like, [data-pick]')?.focus(); // the flags stand there already
}

document.addEventListener('click', (e) => {
  const more = e.target.closest?.('[data-whole]');
  if (more) { const id = more.previousElementSibling.dataset.sayId; whole.has(id) ? whole.delete(id) : whole.add(id); return cut(more.closest('.talk').parentElement); }
  const p = e.target.closest?.('[data-pick]');
  if (p) {
    const id = p.dataset.of ?? of;
    const m = shown.get(id);
    const l = labelOf(p.dataset.pick);
    if (l.id === labelOf(m.label)?.id) return close(true); // it has this one
    if (!m.last) return done(id, 'label', { cls: l.id });
    if (!l.asks) return done(id, l.act, {});
    if (p.dataset.of) show(p, id, true); // straight from the mast
    return ask(l, m);
  }
  const b = e.target.closest?.('[data-tag]');
  if (b) return at === b && fixed ? close() : open(b, true);
  if (!isOpen()) return;
  if (!box.contains(e.target)) return close();
  if (e.target.closest('[data-stop]')) close(true);
});
document.addEventListener('submit', (e) => {
  const f = e.target.closest?.('[data-form]');
  if (!f) return;
  e.preventDefault();
  const l = labelOf(f.dataset.form);
  const v = f.elements.v.value.trim();
  if (l.asks === 'back' && !v) return toast('Pick the day they are back');
  if (l.asks === 'name') return done(of, v ? 'referral' : l.act, v ? { name: v } : {});
  done(of, l.act, { until: v });
});
document.addEventListener('keydown', (e) => {
  if (!isOpen()) return;
  if (e.key === 'Escape') { e.stopPropagation(); return close(true); }
  if (!/^Arrow(Up|Down)$/.test(e.key) || !box.contains(document.activeElement)) return;
  const l = [...box.querySelectorAll('[data-pick]')];
  if (!l.length) return;
  e.preventDefault();
  e.stopPropagation();
  l[(l.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + l.length) % l.length].focus();
}, true);
document.addEventListener('pointerover', (e) => {
  if (e.pointerType !== 'mouse') return;
  const b = e.target.closest?.('[data-tag]');
  clearTimeout(timer);
  if (b && at !== b && !fixed) timer = setTimeout(() => b.isConnected && open(b, false), 160);
  else if (!b && at && !fixed && !box.contains(e.target)) timer = setTimeout(close, 260);
});
document.addEventListener('scroll', (e) => { if (at && !box.contains(e.target)) at.isConnected && !fixed ? close() : at.isConnected && place(); }, true);
