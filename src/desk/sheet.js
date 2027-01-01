// A look inside the spreadsheet that goes to them: the same sheets, columns and words as in the file, across the whole window.
// It opens while the mouse rests on the file's card (or by a click, Enter, or V on the deal page) and goes away with Escape.
// On the card the owner can also put a file of their own in its place (src/campaigns/own.js): it goes out as it is.
//   fileCard(file, { on })   the card; on: true | false shows the tick "Attach it to the message", null leaves it out
//   peek(key)                open it by hand
import { esc, get, post, toast, plural, forLogin, when, clock } from '/desk/ui.js';

const SHEET = '<svg width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M5 2.5h8.5L18 7v12.5H5z"/><path d="M13.5 2.5V7H18M7.5 10.5h8M7.5 13.5h8M7.5 16.5h8M11 10.5v6"/></svg>';
const saveUrl = (key) => forLogin(`/desk/sample.xlsx?key=${encodeURIComponent(key)}`);

export const fileCard = (f, { on = null, hint = false } = {}) => (f ? `<div class="file"><div class="in">
  <button type="button" class="look" data-peek="${esc(f.key)}" aria-haspopup="dialog">${SHEET}<span class="grow"><b class="cut">${esc(f.name)}</b><span class="mu sm">${f.own ? `Your file, added ${when(f.own.at)} at ${clock(f.own.at)}. ${plural(f.n, 'row')} on ${plural(f.own.sheets, 'sheet')}${f.own.went ? `. Went out ${when(f.own.went)}` : ''}` : plural(f.n, 'company', 'companies')}. Rest the mouse here to look inside${f.own?.hidden.length ? `. <span class="warn">It has a hidden sheet: ${esc(f.own.hidden.join(', '))}</span>` : ''}${f.old ? '. <span class="warn">Older than 45 days: build it again first</span>' : ''}</span></span>${hint ? '<kbd aria-hidden="true">V</kbd>' : ''}</button>
  ${on === null ? '' : `<label class="along"><input type="checkbox" data-attach ${on ? 'checked' : ''}> Attach it</label>`}</div>${on === null ? '' : `<p class="swap">${f.own ? `<button type="button" data-ownfile="${esc(f.key)}">Replace your file</button><button type="button" data-builtfile="${esc(f.key)}">Use the one built here</button>` : `<button type="button" data-ownfile="${esc(f.key)}">Use a file of mine</button>`}</p>`}</div>` : '');

/** a file of the owner's own in its place, or the built one again. The page is told by desk:file */
const changed = (key, said) => { forgetSheet(key); toast(said); dispatchEvent(new CustomEvent('desk:file', { detail: key })); };
function choose(key) {
  const pick = Object.assign(document.createElement('input'), { type: 'file', accept: '.xlsx' });
  pick.onchange = async () => {
    const f = pick.files[0];
    if (!f) return;
    const r = await fetch(forLogin(`/api/desk/file?key=${encodeURIComponent(key)}&name=${encodeURIComponent(f.name)}`), { method: 'POST', body: f }).then((x) => x.json()).catch(() => ({ ok: false, error: 'the desk does not answer' }));
    r.ok ? changed(key, `${r.name} is the attachment now`) : toast(`Not taken: ${r.error}`);
  };
  pick.click();
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest?.('[data-ownfile], [data-builtfile]');
  if (!b) return;
  if (b.dataset.ownfile) return choose(b.dataset.ownfile);
  const r = await post(`/api/desk/file?ours=1&key=${encodeURIComponent(b.dataset.builtfile)}`);
  r.ok ? changed(b.dataset.builtfile, 'The list built here is the attachment again') : toast(r.error);
});

const kept = new Map(); // key -> the sheets, asked for once per page
const sheets = (key) => {
  if (!kept.has(key)) kept.set(key, get(`/api/desk/sheet?key=${encodeURIComponent(key)}`).then((r) => (r.sheets ? r : Promise.reject(new Error(r.error)))).catch((e) => { kept.delete(key); throw e; }));
  return kept.get(key);
};
/** the list was built again: what was fetched is out of date */
export const forgetSheet = (key) => kept.delete(key);

const cell = (v) => (v && typeof v === 'object' ? `<a href="${esc(v.url)}" target="_blank" rel="noopener">${esc(v.text)}</a>` : esc(v));
function table(s) {
  const sum = s.columns.reduce((n, [, w]) => n + w, 0);
  return `${s.note ? `<p class="mu">${esc(s.note)}</p>` : ''}<table><colgroup><col style="width:42px">${s.columns.map(([, w]) => `<col style="width:${((w / sum) * 100).toFixed(2)}%">`).join('')}</colgroup><thead><tr><th aria-label="Row"></th>${s.columns.map(([t]) => `<th scope="col">${esc(t)}</th>`).join('')}</tr></thead><tbody>${s.rows.map((r, i) => `<tr><td class="no">${i + 1}</td>${r.map((v) => `<td>${cell(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

let box = null;
let shut = null; // closed while the mouse was still on this card: it stays closed until the mouse has left it
export async function peek(key) {
  if (!key || box?.open) return;
  let d;
  try { d = await sheets(key); } catch (e) { return toast(e.message || 'The spreadsheet could not be read'); }
  if (box?.open) return;
  box ??= document.body.appendChild(Object.assign(document.createElement('dialog'), { className: 'inside' }));
  let at = d.sheets.reduce((b, s, i) => (s.rows.length > d.sheets[b].rows.length ? i : b), 0); // everybody: that is what is looked for
  const draw = () => {
    box.innerHTML = `<header><b class="cut">${esc(d.name)}</b><div role="tablist" aria-label="Sheets">${d.sheets.map((s, i) => `<button type="button" role="tab" class="b small ${i === at ? 'pick' : ''}" aria-selected="${i === at}" data-tab="${i}">${esc(s.name)} <span class="mu num">${s.rows.length}</span></button>`).join('')}</div><span class="grow"></span><a class="b small" href="${saveUrl(key)}" download>Save</a><button type="button" class="b small" data-shut>Close <kbd>Esc</kbd></button></header><div class="grid" tabindex="0" autofocus>${table(d.sheets[at])}</div>`;
    box.querySelector('.grid').focus();
  };
  box.setAttribute('aria-label', d.name);
  box.onclick = (e) => {
    const b = e.target.closest('button');
    if (b?.dataset.tab !== undefined) { at = Number(b.dataset.tab); return draw(); }
    if (b?.dataset.shut !== undefined || e.target === box) box.close();
  };
  box.onclose = () => { shut = key; box.innerHTML = ''; };
  box.showModal(); // the page behind is out of reach, and Escape closes it wherever the focus is
  draw();
}

let timer = 0;
let moved = 0;
let at = ''; // where the mouse was last seen
document.addEventListener('pointermove', (e) => { at = `${e.clientX} ${e.clientY}`; if (e.movementX || e.movementY) moved = performance.now(); }, { passive: true });
document.addEventListener('pointerover', (e) => {
  if (box?.open) return;
  const key = e.target.closest?.('[data-peek]')?.dataset.peek ?? null;
  clearTimeout(timer);
  if (!key) { shut = null; return; }
  if (key === shut || e.pointerType !== 'mouse' || e.buttons) return;
  if (at === `${e.clientX} ${e.clientY}`) { shut = key; return; } // the page moved under a resting mouse, after a button was pressed
  sheets(key).catch(() => {}); // on its way while the mouse settles
  // only a mouse that came here by itself: not a card that was scrolled under it
  timer = setTimeout(() => performance.now() - moved < 1200 && peek(key), 280);
});
document.addEventListener('click', (e) => { const b = e.target.closest?.('[data-peek]'); if (b) { clearTimeout(timer); peek(b.dataset.peek); } });
