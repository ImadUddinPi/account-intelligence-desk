// Pieces that Today and the deal page share: the message with its sources and marks, the conversation (talk.js), and the
// column with what is known about a company.
import { $, $$, esc, get, post, day, clock, when, plural, toast, outside, score, must, ours, writeFor, E, forLogin } from '/desk/ui.js';
import { openChat, sendNow } from '/outreach-client.js';
import { checkText, outdated } from '/outreach-rules.js';
import { fileCard } from '/desk/sheet.js';
export { talk, onLabel, openLabel } from '/desk/talk.js';

/** a Map that outlives a reload of the page, not the tab */
class Kept extends Map {
  #name = null;
  constructor(name) { super(); try { for (const [k, v] of JSON.parse(sessionStorage.getItem(name) ?? '[]')) super.set(k, v); } catch {} this.#name = name; }
  #keep() { try { sessionStorage.setItem(this.#name, JSON.stringify([...this])); } catch {} }
  set(k, v) { super.set(k, v); this.#keep(); return this; }
  delete(k) { const had = super.delete(k); this.#keep(); return had; }
}
export const edits = new Kept('desk:edits'); // person -> the text the owner changed or wrote
const bare = (t) => String(t ?? '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
/** the text that was being written stands in the conversation now, however it got there: it is no draft any more */
export function wentOut(key, thread) {
  if (edits.has(key) && thread?.some((m) => m.by === 'us' && bare(m.text) === bare(edits.get(key)))) { edits.delete(key); editing.delete(key); ended.delete(key); }
}
export const editing = new Set(); // whose message is open for editing
export const busy = new Map();    // person -> Claude is writing
const sending = new Map();        // person -> { id, name } while their message is on its way
const ended = new Kept('desk:ended'); // person -> how the last press of Send ended, when it did not go out
const along = new Map();          // person -> does the list go with the message? the owner's tick

/** the text with every sourced phrase underlined; the greeting rests on nothing */
const sourced = (text, m, changed = false) => {
  const hi = text.match(/^(?:Thanks for connecting, [^.]*\.|[^\s,]+,)\s*/)?.[0] ?? '';
  const html = E.html(text.slice(hi.length), { claims: m?.facts ?? m?.claims ?? [], list: m?.list ?? null });
  return esc(hi) + (changed ? html.split('<div class="evrest">')[0] : html); // what a changed text no longer says is not listed under it
};

/** does the list go with this message? the owner's tick; else a file of their own goes along the first time, and otherwise what the message says of itself */
const goes = (key, text, m, file) => !!file && (along.get(key) ?? ((file.own && !file.own.went) || m?.pattern === 'send_list' || /\battached\b|\bhere(?:'s| is| are| it is)\b[^.?!]{0,60}(?:list|companies|names)|\bhere it is\b/i.test(text)));
// ---------------------------------------------------------------- suggestions that were not sent: they stay until the owner uses or removes them
const KIND_OF = { reply: 'Suggested reply', first: 'Suggested first message', follow_up: 'Suggested follow-up', last_note: 'Suggested last note' };
const OVER = { us: 'You wrote your own words instead', them: 'They wrote again after this' };
/** the next message and the other suggestions, as the owner left them: a minimized one makes room for their own words */
export const arrange = (m, left = []) => ({ m: m && !m.folded ? m : null, cards: [...(m?.folded ? [m] : []), ...(left ?? [])] });
const card = (key, m, { original = false } = {}) => `<div class="sheet hint ${m.folded && !original ? 'folded' : ''}" data-for="${esc(key)}" data-id="${m.id}"><div class="bar"><b>${KIND_OF[m.kind] ?? 'Suggestion'}</b><span class="mu sm cut">${m.folded && !original ? esc(m.text.replace(/\s+/g, ' ')) : [original ? 'As Claude wrote it' : OVER[m.over] ?? '', `${when(m.written_at)} at ${clock(m.written_at)}`].filter(Boolean).join(', ')}</span><button type="button" class="b small" data-use>Use it</button>${original ? '' : `<button type="button" class="b small" data-keep="${m.folded ? 'unfold' : 'fold'}">${m.folded ? 'Show' : 'Minimize'}</button>`}<button type="button" class="b small" data-keep="remove">Delete</button></div>${m.folded && !original ? '' : `<p class="msg">${sourced(m.text, m)}</p>`}</div>`;
const texts = new Map(); // id -> the text of a suggestion on the page
/** cards: from arrange(). Two stand open to see, older ones behind a line */
export function suggestions(key, cards) {
  if (!cards?.length) return '';
  for (const m of cards) texts.set(String(m.id), m.text);
  const [near, far] = [cards.slice(0, 2), cards.slice(2)];
  return `<section class="hints" aria-label="Suggestions you have not sent">${near.map((m) => card(key, m)).join('')}${far.length ? `<details><summary>${plural(far.length, 'older suggestion')}</summary>${far.map((m) => card(key, m)).join('')}</details>` : ''}</section>`;
}
const told = (key, draw) => dispatchEvent(new CustomEvent('desk:suggestion', { detail: { key, draw } }));
document.addEventListener('click', async (e) => {
  const b = e.target.closest?.('[data-use], [data-keep], [data-own]');
  if (!b || b.disabled) return;
  const box = b.closest('[data-for]');
  const key = box.dataset.for;
  if (b.dataset.own !== undefined) { edits.set(key, ''); editing.add(key); told(key, true); return void $('#text')?.focus(); }
  const id = box.dataset.id;
  if (b.dataset.use !== undefined) {
    const mine = (edits.get(key) ?? '').trim();
    edits.set(key, texts.get(id)); editing.add(key); told(key, true); $('#text')?.focus();
    if (mine && mine !== texts.get(id)) toast('It took the place of your words', { undo: () => { edits.set(key, mine); told(key, true); } });
    return;
  }
  const what = b.dataset.keep;
  const r = await post('/api/desk/suggestion', { id, what });
  if (!r.ok) return toast(r.error);
  if (what === 'remove') toast('Suggestion deleted', { undo: async () => { await post('/api/desk/suggestion', { id, what: 'restore' }); told(key, false); } });
  told(key, false);
});

/** the owner's own words, not that text with changes: fewer than about half of the words are the same (madeFrom in campaigns/store.js) */
const ownWords = (text, m) => {
  const w = (t) => new Set(String(t ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const [a, b] = [w(text), w(m.text)];
  return [...a].filter((x) => b.has(x)).length / (new Set([...a, ...b]).size || 1) < 0.55;
};
/** the message: read with its sources, or changed by hand, and what can be done with it. m: null when nothing is written */
/** own: a chat outside the campaign, written by hand only. url: where it is on LinkedIn */
export function paper(key, m, { reply = false, step = 1, lint = {}, off = false, kinds = null, file = null, own = false, url = null } = {}) {
  const open = own || editing.has(key);
  if (!open && edits.has(key) && !edits.get(key).trim()) edits.delete(key); // closed without a word: the suggestion stands there again
  const text = edits.get(key) ?? m?.text ?? '';
  const changed = edits.has(key) && edits.get(key) !== m?.text;
  if (m?.id != null) texts.set(String(m.id), m.text);
  if (busy.has(key)) return `<div class="sheet paper"><p class="mu" style="margin:0">Claude is writing three drafts, and a second reader marks them. This takes one to three minutes. You can go on with something else.</p></div>`;
  if (sending.has(key)) return `<div class="sheet paper" data-for="${esc(key)}"><p style="margin:0" role="status"><b>Sending to ${esc(sending.get(key).name)}</b>${sending.get(key).why ? `<br><span class="mu sm">Waiting: ${esc(sending.get(key).why)}</span>` : ''}</p><div class="msg mu" style="margin-top:10px">${esc(text)}</div><div class="act"><button class="b" data-stop ${sending.get(key).id ? '' : 'disabled'}>Stop</button></div></div>`;
  const pick = kinds ? `<div class="act" style="margin-top:0">${kinds.map(([k, name, now]) => `<button class="b small ${now ? 'pick' : ''}" data-kind="${k}">${esc(name)}</button>`).join('')}</div>` : '';
  if (!m && !open && !text) return `<div class="sheet paper">${pick ? `<p style="margin:0 0 8px">What should it do?</p>${pick}` : '<p style="margin:0">Not written yet.</p>'}<div class="act">${pick ? '' : '<button class="b main" data-write>Write it now</button>'}<button class="b" data-edit>Write it myself</button></div></div>`;
  const faults = own ? [] : checkText(text, { step: reply ? 2 : step, lint: { ...lint, ...(reply ? { deliveryMax: 700 } : {}) }, kind: reply ? 'delivery' : step === 1 ? 'message' : step === 2 ? 'follow_up' : 'close_out' }).filter((f) => !/\(aim|end with the question|^empty$/.test(f.msg));
  const failed = m?.state === 'blocked' && !changed;
  const old = m && !changed ? outdated(text, m.written_at) : [];
  if (old.length) faults.unshift({ level: 'bad', msg: `Written ${when(m.written_at)}, so ${old.map((x) => `"${x}"`).join(' and ')} may no longer be true` });
  return `<div class="sheet paper" data-for="${esc(key)}" ${m?.id != null ? `data-id="${m.id}"` : ''}>
    ${m?.id != null && !changed ? `<div class="tools"><button type="button" class="b small quiet" data-keep="fold" title="Makes room for your own words. The suggestion stays below">Minimize</button><button type="button" class="b small quiet" data-keep="remove" title="Takes this suggestion away. You can undo it">Delete</button></div>` : ''}
    ${m?.state === 'blocked' && !changed ? `<p class="note" style="margin:0 0 12px">This did not pass, so it needs your words. ${esc(m.why ?? '')}</p>` : ''}
    ${howItEnded(ended.get(key))}
    ${(m?.reason || m?.why_this) && !(changed && ownWords(text, m)) ? `<p class="mu sm" style="margin:0 0 10px">${esc(m.why_this ?? m.reason)}</p>` : ''}
    ${open ? `<textarea id="text" aria-label="The message">${esc(text)}</textarea>` : `<div class="msg">${sourced(text, m, changed)}</div>`}
    <div class="meta">${own ? '' : !m ? '<span>Written by you</span>' : changed ? `<span>${ownWords(text, m) ? 'Written by you' : 'Changed by you'}</span>` : m ? `<span>${score(m)}</span><span>${must(m)}</span>${ours(m) ? `<span>${ours(m)}</span>` : ''}` : ''}<span class="num" id="count">${text.length} characters</span></div>
    ${faults.length ? `<p class="${faults.some((f) => f.level === 'bad') ? 'bad' : 'warn'} sm" style="margin:8px 0 0">${faults.map((f) => esc(f.msg)).join('. ')}</p>` : ''}
    ${file ? fileCard(file, { on: goes(key, text, m, file) }) : ''}
    <div class="act"><button class="b main" data-send ${text.trim() && !off && !failed ? '' : 'disabled'} ${off ? 'data-off' : ''} title="${failed ? 'It did not pass: change it first' : 'Sends it on LinkedIn'}">${ended.get(key)?.theirs ? 'Send anyway' : 'Send'}</button>${own ? `${url ? `<a class="b" href="${esc(url)}" target="_blank" rel="noopener">Open in LinkedIn</a>` : ''}</div>` : `<button class="b" data-openchat ${text.trim() && !off ? '' : 'disabled'} ${off ? 'data-off' : ''} title="Puts it in their chat box on LinkedIn, and you send it there">Open in LinkedIn</button><button class="b" data-do="${reply ? 'answered' : 'sent'}" ${off ? 'disabled' : ''}>${reply ? 'I answered' : 'I sent it'}</button><button class="b" data-edit>${!open ? 'Edit' : m && !changed ? 'Show sources' : 'Done'}</button>${m && !changed && !open ? '<button class="b" type="button" data-own title="An empty box for your own words. The suggestion stays below">Write my own</button>' : ''}<button class="b" data-write>${m ? 'Write it again' : 'Let Claude write it'}</button><span class="grow"></span>
      ${reply ? '' : `<button class="b quiet" data-do="snooze">Not today</button><details class="menu"><summary class="b quiet">More</summary><div><button data-do="wrongperson">Wrong person<span>The next person there gets the turn</span></button><button data-do="skip">Skip them<span>Not a fit. The next person gets the turn</span></button><button data-do="dnc">Do not contact<span>Never again, and the company is closed</span></button></div></details>`}</div>`}
    ${m?.alts?.length && !changed && !open ? `<details class="alts"><summary>${plural(m.alts.length, 'other draft')} that would do</summary>${m.alts.map((a, i) => `<div><p class="msg">${sourced(a.text, a)}</p><div class="row"><span class="mu sm grow">${esc(a.reason ?? '')}</span><span class="sm">${score(a)}</span><button class="b small" data-other="${i}">Use this one</button></div></div>`).join('')}</details>` : ''}
    ${pick && m ? `<details style="margin-top:12px"><summary>Write something else</summary><div style="margin-top:8px">${pick}</div></details>` : ''}
    <div id="ask" hidden class="act"><input type="text" id="wish" class="grow" placeholder="What should be different? Optional" aria-label="What should be different"><button class="b main" data-go-write>Write</button></div>
  </div>${m?.id != null && changed && m.text ? card(key, m, { original: true }) : ''}`;
}

/** why it did not go out, on the message itself until the next try */
const howItEnded = (r) => (!r ? '' : r.theirs ? `<div class="note" role="alert" style="margin:0 0 12px"><b>Not sent: they wrote again</b><p class="said">${esc(r.theirs)}</p>Your message is still here. Change it, or send it as it is.</div>`
  : r.state === 'unclear' ? `<p class="note bad" role="alert" style="margin:0 0 12px"><b>It may have gone out.</b> Send was pressed, but ${esc(r.why)}. Look at their chat on LinkedIn before you send it again.</p>`
  : `<p class="note bad" role="alert" style="margin:0 0 12px"><b>Not sent:</b> ${esc(r.why)}</p>`);
/** one press: it goes out on LinkedIn, and the page says how that ended */
async function sendIt({ key, name, m, reply, chat, file, draw, load }) {
  const text = (edits.get(key) ?? m?.text ?? '').trim();
  if (!text || sending.has(key)) return;
  const seen = ended.get(key)?.theirs ?? null;
  ended.delete(key);
  sending.set(key, { id: null, name });
  draw();
  const r = await sendNow({ ...chat, key, draft: m, answer: reply, file: goes(key, text, m, file) ? file.key : null }, text, { seen, queued: (id) => { sending.set(key, { id, name }); draw(); }, waits: (why) => { const s = sending.get(key); if (s && (s.why ?? null) !== why) { s.why = why; draw(); } } }).catch(() => ({ state: 'unclear', why: 'the page lost track of it' }));
  sending.delete(key);
  if (r?.state === 'sent' || r?.state === 'already') {
    edits.delete(key); editing.delete(key); along.delete(key);
    toast(r.state === 'sent' ? `Sent to ${name}${r.attached ? ', with the list' : ''}` : `It had already gone out to ${name}`);
  } else if (r) ended.set(key, r);
  draw();
  load();
}

/** the clicks inside the message. ctx: { key, name, m, reply, chat: what openChat needs, draw, load, act } -> true when handled */
export async function onPaper(b, ctx) {
  const { key, m, reply } = ctx;
  if (b.dataset.edit !== undefined) { editing.has(key) ? editing.delete(key) : editing.add(key); ctx.draw(); $('#text')?.focus(); return true; }
  if (b.dataset.write !== undefined) { if (!m) return write(ctx, ''), true; $('#ask').hidden = false; $('#wish').focus(); return true; }
  if (b.dataset.goWrite !== undefined) return write(ctx, $('#wish').value.trim()), true;
  if (b.dataset.kind) return write({ ...ctx, kind: b.dataset.kind }, ''), true;
  if (b.dataset.other !== undefined) { const r = await post('/api/desk/other', { id: m.id, i: Number(b.dataset.other) }); toast(r.ok ? 'Taken instead' : r.error); ctx.load(); return true; }
  if (b.dataset.send !== undefined) return void sendIt(ctx), true;
  if (b.dataset.stop !== undefined) { b.disabled = true; await post('/api/outreach/stop', { id: sending.get(key)?.id }); return true; }
  if (b.dataset.openchat !== undefined) { const text = edits.get(key) ?? m?.text; await openChat({ ...ctx.chat, key, draft: m, answer: reply, file: goes(key, text ?? '', m, ctx.file) ? ctx.file.key : null }, text, { toast, reload: ctx.load, readerOffline: ctx.offline }); return true; }
  if (b.dataset.do === 'answered') { await ctx.act(key, 'answered', { file: goes(key, edits.get(key) ?? m?.text ?? '', m, ctx.file) }); return true; }
  if (b.dataset.do === 'sent' && !reply) { const text = edits.get(key) ?? m?.text ?? null; await ctx.act(key, 'sent', { step: ctx.chat.next_step, text, template: m?.template, message_id: m?.message_id, fp: m?.fp, claims: m?.uses, opens_with: m?.opens_with, reason: m?.reason, edited: !!m && text !== m.text, drafted: m?.text }); return true; }
  return false;
}
/** the tick on the file's card */
document.addEventListener('change', (e) => { if (e.target.dataset?.attach !== undefined) along.set(e.target.closest('[data-for]').dataset.for, e.target.checked); });
async function write({ key, name, kind = null, m, reply, draw, load }, note) {
  along.delete(key); ended.delete(key);
  busy.set(key, true); edits.delete(key); editing.delete(key); draw();
  const r = await writeFor(key, { kind: kind ?? (reply ? m?.pattern ?? 'answer' : null), note });
  busy.delete(key);
  toast(r.error ? `Not written: ${r.error}` : r.message.state === 'ready' ? `Written for ${name}, ${r.message.score} of 100` : `Written for ${name}, but it did not pass`);
  load();
}
document.addEventListener('input', (e) => { if (e.target.id === 'text') { const c = $('#count'); if (c) c.textContent = `${e.target.value.length} characters`; for (const b of $$('[data-send], [data-openchat]', e.target.closest('.paper'))) b.disabled = !e.target.value.trim() || b.dataset.off !== undefined; } });
document.addEventListener('click', (e) => { if (!e.target.closest('.menu')) $$('.menu[open]').forEach((m) => (m.open = false)); });
/** a drafted answer in the shape the chat needs */
export const answerOf = (a) => a && { ...a, message_id: `m${a.id}`, template: 'written:reply' };

const held = new Map(); // company -> what is known
export const forget = () => held.clear();
export async function known(key) {
  if (!held.has(key)) held.set(key, await get(`/api/desk/company?key=${encodeURIComponent(key)}`).catch(() => null));
  return held.get(key);
}
/** the whole conversation as plain text, to paste anywhere: who, when and the words. The hour only where it is known */
export async function copyTalk(b, list, name) {
  const said = list.filter((m) => m.text);
  const text = said.map((m) => `${m.by === 'us' ? 'Me' : name}, ${day(m.at, { year: 'numeric' })}${m.timed ? `, ${clock(m.at)}` : ''}\n${m.text.trim()}`).join('\n\n');
  try { await navigator.clipboard.writeText(text); } catch { return toast('Could not copy'); }
  toast(`Conversation copied, ${plural(said.length, 'message')}`);
  b.classList.add('done');
  setTimeout(() => b.classList.remove('done'), 1500);
}
/** what can be written in a talk, and the steps of the campaign before there is one */
export const KINDS = [['answer', 'Answer them'], ['accept', 'They want the list'], ['send_list', 'Send the list'], ['after_list', 'Ask about the list'], ['offer_call', 'Offer the next step'], ['nudge', 'Nudge'], ['revive', 'Start again after a break']];
export const STEPS = [['first', 'First message'], ['follow_up', 'Follow-up'], ['last_note', 'Last note']];
/** what people ask and what to say: a list to look things up in, each with a copy button */
let ready = null;
export async function readyAnswers() { ready ??= await get('/api/desk/answers').catch(() => []); return ready; }
export const ifTheyAsk = () => (ready?.length ? `<details class="asks"><summary>If they ask something</summary><ul class="list">${ready.map((a, i) => `<li><details><summary>${esc(a.ask)}</summary><p>${esc(a.say)}</p><button class="b" data-say="${i}">Copy</button></details></li>`).join('')}</ul></details>` : '');
document.addEventListener('click', (e) => { const b = e.target.closest('[data-say]'); if (b) navigator.clipboard.writeText(ready[Number(b.dataset.say)].say).then(() => toast('Copied'), () => toast('Could not copy')); });
export const reasonText = (r) => (typeof r === 'string' ? r : r?.text ?? r?.reason ?? r?.why ?? r?.label ?? '');
export const eventLine = (c) => (c.event?.starts_on ? `${esc(c.event.name ?? 'Next show')}, ${day(c.event.starts_on, { year: 'numeric' })}` : 'No date known for their next show');
export function aside(c, rests = []) {
  if (!c?.key) return '<p class="mu">Nothing is on file for this company.</p>';
  return `${rests.length ? `<section><h3>What the message rests on</h3><ul class="list">${rests.map((f) => `<li>${E.tag(f.says, [f.id], { claims: rests, slug: c.slug })}</li>`).join('')}</ul></section>` : ''}
    <section><h3>The company</h3><p style="margin:0">${[eventLine(c), esc(c.hq ?? ''), c.size ? esc(/[a-z]/i.test(c.size) ? c.size : `${c.size} people`) : ''].filter(Boolean).join('<br>')}</p><p class="sm" style="margin:6px 0 0">${[c.website && outside(c.website, 'Website'), c.linkedin && outside(c.linkedin, 'LinkedIn'), `<a href="/accounts/brief?key=${encodeURIComponent(c.key)}" target="_blank" rel="noopener">Full brief</a>`, `<a href="${forLogin(`/desk/companies?key=${encodeURIComponent(c.key)}`)}">Everything</a>`].filter(Boolean).join(', ')}</p>${c.campaign ? `<p class="mu sm" style="margin:6px 0 0">In the campaign ${esc(c.campaign)}</p>` : ''}</section>
    ${c.need_why?.length ? `<section><h3>Why they may need us</h3><ul class="list">${c.need_why.slice(0, 5).map((r) => `<li>${esc(reasonText(r))}${r?.url ? ` <span class="mu sm">${outside(r.url)}</span>` : ''}</li>`).join('')}</ul></section>` : ''}
    ${c.sample ? `<section><h3>The list we built</h3><p style="margin:0">${plural(c.sample.n, 'company', 'companies')} for ${esc(c.sample.show)}, first ${esc(c.sample.top.join(', '))}. <a href="/desk/sample.xlsx?slug=${esc(c.sample.slug)}" download>Save as a spreadsheet</a>${c.sample.old ? '. <span class="warn">Its reasons are more than 45 days old</span>' : ''}</p></section>` : c.list ? `<section><h3>The list we built</h3><p style="margin:0">${plural(c.list.n, 'company', 'companies')} seen at ${esc(c.list.rivals.join(' and '))}. <a href="/outreach/list?slug=${esc(c.list.slug)}" target="_blank" rel="noopener">Read it</a>, <a href="/outreach/list?slug=${esc(c.list.slug)}&as=csv">save as a spreadsheet</a></p></section>` : ''}
    ${c.signals.length ? `<section><h3>Lately</h3><ul class="list">${c.signals.slice(0, 7).map((s) => `<li>${esc(s.text)}<div class="mu sm">${when(s.at)}${s.url ? `, ${outside(s.url)}` : ''}</div></li>`).join('')}</ul></section>` : ''}`;
}
