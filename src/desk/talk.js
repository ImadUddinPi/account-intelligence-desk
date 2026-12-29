// The conversation on Today and on the deal page: the bubbles, long ones cut short until "Show more", and what kind of reply
// it was as a small tag beside the bubble. The tag shows while the mouse is on the message; resting on it or a click opens
// the menu, and what was picked stays on the bubble as a chip that opens the same menu again.
//   talk(list)     list: [{ id, by, text, at, label, suggested }], oldest first
//   onLabel(fn)    fn(action, extra) when one is picked: an action of /api/outreach/act and what goes with it
import { esc, when, inDays, toast } from '/desk/ui.js';
import { LABELS, labelOf } from '/campaign-labels.js';

const TAG = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M2 2.8v4.7l6.4 6.4a1 1 0 0 0 1.4 0l4.1-4.1a1 1 0 0 0 0-1.4L7.5 2H2.8a.8.8 0 0 0-.8.8z"/><circle cx="5.2" cy="5.2" r="1"/></svg>';
const LINES = 5; // up to this many a message stands as it is; a longer one shows one less
const whole = new Set();   // messages the owner opened
const shown = new Map();   // id -> the message, for the menu

export function talk(list) {
  if (!list.length) return '';
  const last = list.findLast((m) => m.by === 'them')?.id;
  return `<div class="talk">${list.map((m) => {
    if (!m.text) return '';
    const theirs = m.by === 'them' && m.id != null;
    if (theirs) shown.set(String(m.id), { ...m, last: m.id === last });
    const l = theirs ? labelOf(m.label) : null;
    return `<div class="${m.by}"><div class="say cut" ${m.id != null ? `data-say-id="${m.id}"` : ''}>${esc(m.text)}</div><button type="button" class="on" data-whole hidden>Show more</button><small>${m.by === 'us' ? 'You' : 'They'}, ${when(m.at)}</small>${theirs ? `${l ? `<button type="button" class="chip" data-tag="${m.id}" aria-haspopup="menu" title="Change the label">${esc(l.name)}</button>` : ''}<button type="button" class="tag ${!l && m.id === last ? 'open' : ''}" data-tag="${m.id}" aria-haspopup="menu" aria-label="${l ? 'Change the label of this message' : 'Label this message'}">${TAG}</button>` : ''}</div>`;
  }).join('')}</div>`;
}

// ---------------------------------------------------------------- long messages
const words = new WeakMap(); // bubble -> its whole text: the short view leaves the empty lines out, so it shows words
function cut(root = document) {
  for (const el of root.querySelectorAll('.talk .say')) {
    const b = el.nextElementSibling;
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
new MutationObserver((l) => { if (l.some((m) => [...m.addedNodes].some((n) => n.nodeType === 1 && (n.matches('.talk') || n.querySelector('.talk'))))) cut(); }).observe(document.body, { childList: true, subtree: true });
addEventListener('resize', () => cut());

// ---------------------------------------------------------------- the menu
let pick = () => {};
export const onLabel = (fn) => (pick = fn);
let box = null;
let at = null;      // the button it belongs to
let fixed = false;  // opened by a click: it stays until something is picked, Escape or a click elsewhere
let timer = 0;
const close = (back = false) => { clearTimeout(timer); if (!box || box.hidden) return; box.hidden = true; const b = at; at = null; b?.setAttribute('aria-expanded', 'false'); if (back) b?.focus(); };

function place() {
  const a = at.getBoundingClientRect();
  const w = box.offsetWidth;
  const h = box.offsetHeight;
  const x = a.right + 8 + w < innerWidth ? a.right + 6 : Math.max(8, a.left - w - 6);
  box.style.left = `${x}px`;
  box.style.top = `${Math.max(8, Math.min(a.top - 12, innerHeight - h - 8))}px`;
}
function open(b, click) {
  const m = shown.get(b.dataset.tag);
  if (!m) return;
  if (at === b && !box.hidden) { fixed ||= click; if (click) box.querySelector('button')?.focus(); return; }
  close();
  box ??= document.body.appendChild(Object.assign(document.createElement('div'), { className: 'tags' }));
  at = b;
  fixed = click;
  const s = m.last ? m.suggested : null;
  const like = labelOf(s?.label)?.id;
  const now = labelOf(m.label)?.id;
  box.innerHTML = `${!now && like ? `<p>Looks like <b>${esc(labelOf(like).name)}</b>${s.sure === false ? ', not surely' : ''}</p>` : m.last ? '' : '<p>An earlier message: this only marks it</p>'}<div role="menu" aria-label="What kind of reply is this?">${LABELS.map((l) => `<button type="button" role="menuitem" data-pick="${l.id}" class="${l.id === now ? 'now' : l.id === like && !now ? 'like' : ''}">${l.name}${m.last ? `<span>${esc(l.does)}</span>` : ''}</button>`).join('')}</div>`;
  box.hidden = false;
  b.setAttribute('aria-expanded', 'true');
  place();
  if (click) box.querySelector('.like, .now, button').focus();
}
/** a label that needs a date or a name asks for it in the menu's place */
function ask(l, m) {
  const s = m.suggested;
  box.innerHTML = `<form data-form="${l.id}">${l.asks === 'name' ? `<label class="f">Who did they name? Leave empty if nobody<input type="text" name="v" value="${esc(s?.name ?? '')}"></label>` : `<label class="f">${l.asks === 'back' ? 'When are they back?' : 'Write to them again on'}<input type="date" name="v" min="${inDays(1)}" value="${esc(s?.date ?? (l.asks === 'back' ? '' : inDays(60)))}"></label>`}<div class="act"><button type="submit" class="b main">Save</button><button type="button" class="b" data-stop>Cancel</button></div></form>`;
  fixed = true;
  place();
  box.querySelector('input').focus();
}
const done = (action, extra) => { const id = Number(at.dataset.tag); close(); pick(action, { ...extra, event: id }); };

document.addEventListener('click', (e) => {
  const more = e.target.closest?.('[data-whole]');
  if (more) { const id = more.previousElementSibling.dataset.sayId; whole.has(id) ? whole.delete(id) : whole.add(id); return cut(more.closest('.talk').parentElement); }
  const b = e.target.closest?.('[data-tag]');
  if (b) return at === b && fixed ? close() : open(b, true);
  if (!box || box.hidden) return;
  if (!box.contains(e.target)) return close();
  if (e.target.closest('[data-stop]')) return close(true);
  const p = e.target.closest('[data-pick]');
  if (!p) return;
  const m = shown.get(at.dataset.tag);
  const l = labelOf(p.dataset.pick);
  if (l.id === labelOf(m.label)?.id) return close(true); // it has this one
  if (!m.last) return done('label', { cls: l.id });
  l.asks ? ask(l, m) : done(l.act, {});
});
document.addEventListener('submit', (e) => {
  const f = e.target.closest?.('[data-form]');
  if (!f) return;
  e.preventDefault();
  const l = labelOf(f.dataset.form);
  const v = f.elements.v.value.trim();
  if (l.asks === 'back' && !v) return toast('Pick the day they are back');
  if (l.asks === 'name') return done(v ? 'referral' : l.act, v ? { name: v } : {});
  done(l.act, { until: v });
});
document.addEventListener('keydown', (e) => {
  if (!box || box.hidden) return;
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
