// "Enrich" on a deal page: the panel where the owner says for which companies, what, how deep and from where; the strip that
// shows how far it is; and what a row of the list shows of it. The work is done by src/enrich/run.js.
//   openWish(key, sample, { found, onStart })   the panel. found: names Find shows right now, or null
//   strip(key, state, enriched)                 the line above the list while it runs, and what it brought
//   fitTag(r) · mailOf(p) · more(r)             pieces of a row
import { $, $$, esc, get, post, plural, toast, outside, day, forLogin } from '/desk/ui.js';
import { clean, estimate, pick, lacks, peopleOf, rowsOf, nearShow, ROLES, LEVELS, DEPTHS, WHICH, GETS, THEIRS, IDEAS, SHOWN } from '/desk/wants.js';

const SURE = { page: ['on a page', 'It stands on a public page'], blitz: ['Blitz', 'From Blitz. No test mail was sent'], likely: ['likely', 'Built like the other addresses there. No test mail was sent'], guess: ['a guess', 'Built from little. Check it before you use it'] };
export const mailOf = (p) => (p?.email ? `<span class="mail"><button type="button" data-mail="${esc(p.email.address)}" title="Copy it">${esc(p.email.address)}</button> <span class="sure ${p.email.sure}" title="${esc(`${SURE[p.email.sure]?.[1] ?? ''}. ${p.email.how}`)}">${SURE[p.email.sure]?.[0] ?? ''}</span></span>` : '');
export const fitTag = (r) => (r.fit ? `<span class="fit ${r.fit.is}" title="${esc(`${r.fit.points} of 100. ${r.fit.by.filter((b) => b.is === 'yes').map((b) => b.why).filter(Boolean).join('. ')}`)}">${r.fit.is}</span>` : '');
export const hasMore = (r) => (r.people?.length ?? 0) > 1 || r.answers || r.fit || r.linkedin || r.size || r.line;
const SAYS = { yes: 'Yes', no: 'No', unclear: 'Not found' };
export function more(r) {
  const p = peopleOf(r);
  const facts = [r.website || r.site ? outside(r.website ?? r.site) : '', r.linkedin ? outside(r.linkedin, 'LinkedIn page') : '', r.size ? `${esc(r.size)} people` : '', esc(r.industry ?? ''), esc(r.hq ?? '')].filter(Boolean);
  return `<div class="deep">${facts.length ? `<p class="facts-line">${facts.map((f) => `<span>${f}</span>`).join('')}</p>` : ''}
    ${p.length ? `<ul>${p.map((x) => `<li>${outside(x.url, x.name)}<span class="mu">${esc(x.role)}${x.since ? `, since ${day(`${x.since}-15`, { day: undefined, year: 'numeric' })}` : ''}${x.place ? `. ${esc(x.place)}` : ''}</span>${mailOf(x) || '<span class="mu sm">No email found</span>'}${x.why ? `<span class="sm">${esc(x.why)}</span>` : ''}</li>`).join('')}</ul>` : ''}
    ${r.line ? `<p class="first">${esc(r.line)}</p>` : ''}
    ${Object.entries(r.answers ?? {}).map(([q, a]) => `<p class="answer"><span class="mu sm">${esc(q)}</span><b>${SAYS[a.says]}</b> ${esc(a.short)} ${a.url ? outside(a.url) : ''}${a.says !== 'unclear' && !a.checked ? ' <span class="warn sm">Not confirmed: the words were not found on that page</span>' : ''}</p>`).join('')}
    ${r.fit ? `<p class="answer"><span class="mu sm">How well they fit, ${r.fit.points} of 100</span>${r.fit.by.map((b) => `<span class="sm by ${b.is}">${esc(b.name)}: <b>${{ yes: 'yes', partly: 'partly', no: 'no', unknown: 'not known' }[b.is]}</b>${b.why ? `, ${esc(b.why)}` : ''}</span>`).join('')}</p>` : ''}</div>`;
}

const GOT = [['people', 'person', 'people'], ['emails', 'email'], ['facts', 'company looked up', 'companies looked up'], ['reasons', 'reason'], ['answers', 'answer'], ['fit', 'company judged', 'companies judged'], ['lines', 'first line']];
/** the same in a few words, for the line on the deal page */
export const brief = (key, s) => (!s || s.state === 'back' ? '' : s.state === 'running' ? `${s.stage && s.stage !== 'starting' ? s.stage.toLowerCase() : 'starting'}${s.left ? `, about ${plural(s.left, 'minute')} left` : ''}` : sessionStorage.getItem(`enrich:${key}`) === s.started_at ? '' : s.state === 'failed' ? 'the enrichment stopped' : gotText(s.got) ? `new: ${gotText(s.got)}` : '');
const gotText = (g = {}) => GOT.filter(([k]) => g[k]).map(([k, one, many]) => plural(g[k], one, many)).join(', ');
export function strip(key, s) {
  if (!s || sessionStorage.getItem(`enrich:${key}`) === s.started_at) return '';
  if (s.state === 'running') return `<div class="strip-run" role="status"><progress max="1" value="${s.done || 0.01}"></progress><p><b>${esc(s.stage && s.stage !== 'starting' ? s.stage : 'Starting')}</b> <span class="mu">${[gotText(s.got) && `${gotText(s.got)} so far`, s.stopping ? 'stopping after this step' : s.left ? `about ${plural(s.left, 'minute')} left` : ''].filter(Boolean).join(', ')}</span></p><button class="b small" data-enrich="stop" ${s.stopping ? 'disabled' : ''}>Stop</button></div>`;
  if (s.state === 'back') return '';
  const bad = s.state === 'failed';
  const g = s.got ?? {};
  const mails = g.emails ? ` Of the emails ${[['page', 'stand on a page'], ['blitz', 'are from Blitz'], ['likely', 'are likely'], ['guess', 'are a guess']].filter(([k]) => g[`emails_${k}`]).map(([k, t]) => `${g[`emails_${k}`]} ${t}`).join(', ')}.` : '';
  return `<div class="strip-run over ${bad ? 'failed' : ''}"><div class="said"><b>${bad ? 'It stopped' : s.state === 'stopped' ? 'Stopped' : 'Enriched'}</b> <span class="mu">${bad ? esc(s.why ?? '') : `${gotText(g) || 'Nothing new was found'}${s.took ? ` in ${s.took < 90 ? `${s.took} seconds` : plural(Math.round(s.took / 60), 'minute')}` : ''}.${mails}`}</span>${s.notes?.length ? `<details><summary class="sm">${plural(s.notes.length, 'remark')}</summary><ul class="sm">${s.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></details>` : ''}</div><a class="b small" href="${forLogin(`/desk/sample.xlsx?all=1&key=${encodeURIComponent(key)}`)}" download title="Your own copy: every person, email and source">Save everything</a>${s.before ? '<button class="b small" data-enrich="back" title="The list as it was before">Take it back</button>' : ''}<button class="b small quiet" data-enrich="hide" data-of="${esc(s.started_at)}" aria-label="Put this message away">Put away</button></div>`;
}

// ---------------------------------------------------------------- the panel
let box = null;
export async function openWish(key, sample, { found = null, onStart }) {
  if (box?.open) return;
  const d = await get(`/api/desk/enrich?key=${encodeURIComponent(key)}`).catch(() => null);
  if (!d) return toast('The desk does not answer');
  let kept = {};
  try { kept = JSON.parse(localStorage.getItem('desk:wish') ?? '{}'); } catch {}
  let o = clean({ region: nearShow(d.about?.city), ...kept, ...(kept.key === key ? {} : { region: nearShow(d.about?.city), questions: [], names: [] }), theirs: sample.theirs ?? SHOWN, ...(found ? { which: 'found' } : kept.which === 'found' ? { which: 'first' } : {}), names: found ?? [] });
  const src = d.sources;
  const all = rowsOf(sample);
  box ??= document.body.appendChild(Object.assign(document.createElement('dialog'), { className: 'wish' }));
  box.setAttribute('aria-labelledby', 'wish-title');
  const have = (what) => all.length - all.filter((r) => lacks(r, what, o)).length;
  const tick = (name, v, on, text, extra = '', off = false) => `<label class="tick ${off ? 'off' : ''}"><input type="checkbox" name="${name}" value="${v}" ${on ? 'checked' : ''} ${off ? 'disabled' : ''}><span><b>${esc(text)}</b>${extra}</span></label>`;
  const chip = (name, v, on, text) => `<label class="chip"><input type="checkbox" name="${name}" value="${v}" ${on ? 'checked' : ''}><span>${esc(text)}</span></label>`;
  const dot = (name, v, on, text, extra = '', off = false) => `<label class="dot ${off ? 'off' : ''}"><input type="radio" name="${name}" value="${v}" ${on ? 'checked' : ''} ${off ? 'disabled' : ''}><span><b>${esc(text)}</b>${extra}</span></label>`;
  const state = (s, ok) => `<small class="${s?.ok ? 'ok' : 'warn'}">${s?.ok ? ok : esc(s?.why ?? 'not ready')}</small>`;

  const form = () => `<form method="dialog" class="ask">
    <section><h3>Which companies</h3><div class="opts">${WHICH.filter((w) => w.id !== 'found' || found).map((w) => { const n = w.id === 'first' ? '' : pick(sample, { ...o, which: w.id, names: found ?? [] }).length; return dot('which', w.id, o.which === w.id, w.name, w.id === 'first' ? ` <input type="number" name="n" min="1" max="${all.length}" value="${Math.min(o.n, all.length)}" aria-label="How many">` : ` <small class="num" data-n="${w.id}">${n}</small>`, w.id !== 'first' && w.id !== 'gaps' && !n); }).join('')}</div></section>
    <section><h3>What to get</h3><div class="grid2">${GETS.map((g) => tick('get', g.id, o.get.includes(g.id), g.name, `<small data-have="${g.id}">${esc(g.does)}. <span class="mu">${have(g.id)} of ${all.length} have it</span></small>`)).join('')}</div>
      <div class="sub" data-if="people"><div class="opts"><span class="lab">For each company</span>${[1, 2, 3, 5].map((n) => dot('each', n, o.each === n, String(n))).join('')}<label class="f inline">Working for <input type="text" name="region" value="${esc(o.region)}" placeholder="Anywhere, or a country or region" size="24"></label></div>
        <div class="opts"><span class="lab">Who</span>${ROLES.map((r) => chip('roles', r.id, o.roles.includes(r.id), r.name)).join('')}</div>
        <div class="opts"><span class="lab">How senior</span>${LEVELS.map((l) => dot('level', l.id, o.level === l.id, l.name)).join('')}</div>
        ${tick('renew', '1', o.renew, 'Look again where there is somebody already', '<small>The people on the list now make room for the new choice</small>')}</div></section>
    <section><h3>Your own questions</h3><p class="mu sm">Answered for each company with yes, no or not found, and the page that shows it.</p><div class="qs">${[...o.questions, ''].slice(0, 4).map((q, i) => `<input type="text" name="q" value="${esc(q)}" maxlength="200" placeholder="${i ? 'Another question' : 'Do they sponsor shows in this field?'}" aria-label="Question ${i + 1}">`).join('')}</div><div class="opts">${IDEAS.filter((q) => !o.questions.includes(q)).map((q) => `<button type="button" class="b small" data-idea="${esc(q)}">${esc(q)}</button>`).join('')}</div></section>
    <section><h3>How deep</h3><div class="grid3">${DEPTHS.map((x) => dot('depth', x.id, o.depth === x.id, x.name, `<small>${esc(x.does)}</small>`)).join('')}</div></section>
    <section><h3>Where from</h3><div class="grid2">
      ${tick('sources', 'clay', o.sources.clay, 'Clay', state(src.clay, 'Its search only: no credits are spent'), !src.clay?.ok)}
      ${tick('sources', 'web', o.sources.web, 'Web search', state(src.web, `${(src.web?.left ?? 0).toLocaleString('en-GB')} searches left this month`), !src.web?.ok)}
      ${tick('sources', 'sites', o.sources.sites, 'Their own websites', state(src.sites, 'Contact, team and press pages'))}
      <div>${tick('sources', 'blitz', o.sources.blitz && src.blitz?.ok, 'Blitz', src.blitz?.ok ? state(src.blitz, `${src.blitz.left == null ? 'Ready' : `${Number(src.blitz.left).toLocaleString('en-GB')} records left`}. One for each find`) : '<small>Work emails by LinkedIn address. It needs your key</small>', !src.blitz?.ok)}${src.blitz?.ok ? '' : `<div class="opts key"><input type="password" name="blitz" placeholder="Paste the Blitz key" aria-label="Blitz key" autocomplete="off"><button type="button" class="b small" data-key>Save</button></div>${src.blitz?.why && src.blitz.why !== 'no key' ? `<p class="warn sm">${esc(src.blitz.why)}</p>` : ''}`}</div>
    </div></section>
    <section><h3>What their file shows</h3><p class="mu sm">Everything found stays on your list. Only what is ticked here goes into the spreadsheet you send.</p><div class="opts">${THEIRS.map((t) => chip('theirs', t.id, o.theirs.includes(t.id), t.name)).join('')}</div></section></form>`;

  /** one company of the choice as it will look: what is there, and what will be looked for */
  const specimen = () => {
    const rows = pick(sample, o);
    const r = rows.find((x) => o.get.some((g) => lacks(x, g, o))) ?? rows[0];
    if (!r) return '<p class="mu">No company is chosen.</p>';
    const slot = (t) => `<span class="slot">${esc(t)}</span>`;
    const w = (k) => o.get.includes(k);
    const p = o.renew && w('people') ? [] : peopleOf(r).slice(0, w('people') ? Math.max(o.each, 1) : 3);
    const people = [...p, ...Array.from({ length: w('people') ? Math.max(0, o.each - p.length) : 0 }, () => null)];
    return `<div class="card"><div class="row"><b class="sign">${esc(r.name)}</b>${r.fit ? fitTag(r) : w('fit') ? slot('fit') : ''}</div><p class="mu sm">${esc(r.sells ?? '')}</p>
      ${w('facts') || r.linkedin || r.size ? `<p class="sm facts-line">${[r.website ?? r.site ? esc(new URL(r.website ?? r.site).hostname.replace(/^www\./, '')) : w('facts') ? slot('website') : '', r.linkedin ? 'LinkedIn page' : w('facts') ? slot('LinkedIn page') : '', r.size ? `${esc(r.size)} people` : w('facts') ? slot('size') : '', r.hq ? esc(r.hq) : w('facts') ? slot('head office') : ''].filter(Boolean).map((x) => `<span>${x}</span>`).join('')}</p>` : ''}
      ${people.map((x) => `<div class="who-line">${x ? `<b>${esc(x.name)}</b> <span class="mu sm">${esc(x.role)}</span>` : slot('a person, their job and LinkedIn')}${x?.email ? `<br>${mailOf(x)}` : w('emails') ? `<br>${slot(x ? 'their work email' : 'work email')}` : ''}</div>`).join('')}
      ${r.reason ? `<p class="sm">${esc((r.why || r.reason.says).slice(0, 150))}${(r.why || r.reason.says).length > 150 ? '...' : ''}</p>` : w('reasons') && o.depth !== 'quick' ? `<p>${slot('something that happened lately, with its page')}</p>` : ''}
      ${r.first_line || r.line ? `<p class="first sm">${esc((r.first_line || r.line).slice(0, 130))}...</p>` : w('lines') ? `<p class="first">${slot('the first line to send')}</p>` : ''}
      ${o.depth === 'quick' ? '' : o.questions.map((q) => `<p class="sm"><span class="mu">${esc(q)}</span><br>${r.answers?.[q] ? `<b>${SAYS[r.answers[q].says]}</b> ${esc(r.answers[q].short)}` : slot('yes or no, with the page')}</p>`).join('')}</div>`;
  };
  const side = () => {
    const e = estimate(sample, o, src);
    const nothing = !Object.values(e.need).some(Boolean) && !(o.questions.length && o.depth !== 'quick');
    const web = e.searches > (src.web?.left ?? 0) ? `<span class="warn">${e.searches} web searches, but only ${src.web?.left ?? 0} are left</span>` : `${e.searches} web searches`;
    return `<h3>One of them, afterwards</h3>${specimen()}
      <div class="cost"><p><b class="num">${e.rows}</b> ${e.rows === 1 ? 'company' : 'companies'}, about <b class="num">${e.minutes}</b> ${e.minutes === 1 ? 'minute' : 'minutes'}</p><p class="mu sm">${nothing ? 'They have all of this already.' : [e.searches ? web : '', e.clay ? `${e.clay} free Clay questions` : '', e.blitz ? `up to ${e.blitz} Blitz records` : '', e.claude > 1 ? `about ${e.claude} questions to Claude` : ''].filter(Boolean).join(', ') + '. No Clay credits.'}</p>
      ${o.questions.length && o.depth === 'quick' ? '<p class="warn sm">Quick reads no pages, so your own questions stay open. Choose Careful or Deep.</p>' : ''}${o.get.includes('people') && !(o.sources.clay && src.clay?.ok) && !(o.sources.blitz && src.blitz?.ok) ? '<p class="warn sm">People need Clay or Blitz.</p>' : ''}
      <div class="act"><button type="button" class="b main" data-go ${nothing ? 'disabled' : ''}>Start</button><button type="button" class="b" data-three ${nothing || e.rows < 4 ? 'disabled' : ''}>Try 3 first</button><button type="button" class="b quiet" data-shows title="Only change what their file shows">Save the columns only</button></div></div>`;
  };
  const readForm = () => {
    const f = $('.ask', box);
    const v = (n) => $$(`[name="${n}"]:checked`, f).map((x) => x.value);
    o = clean({ ...o, which: v('which')[0], n: $('[name=n]', f)?.value, get: v('get'), each: v('each')[0], roles: v('roles'), level: v('level')[0], region: $('[name=region]', f).value, renew: v('renew').length > 0, questions: $$('[name=q]', f).map((x) => x.value), depth: v('depth')[0], sources: { clay: v('sources').includes('clay'), web: v('sources').includes('web'), sites: v('sources').includes('sites'), blitz: src.blitz?.ok ? v('sources').includes('blitz') : true }, theirs: v('theirs') });
  };
  const refresh = () => {
    readForm();
    $('.see', box).innerHTML = side();
    $('.sub', box).hidden = !o.get.includes('people');
    for (const w of ['gaps']) { const n = $(`[data-n="${w}"]`, box); if (n) n.textContent = pick(sample, { ...o, which: w }).length; }
    for (const g of GETS) { const n = $(`[data-have="${g.id}"] .mu`, box); if (n) n.textContent = `${have(g.id)} of ${all.length} have it`; }
  };
  const draw = () => { const y = $('.ask', box)?.scrollTop ?? 0; box.innerHTML = `<header><h2 id="wish-title" tabindex="-1">Enrich the list</h2><span class="grow"></span><button type="button" class="b small" data-shut>Close <kbd>Esc</kbd></button></header><div class="two">${form()}<aside class="see"></aside></div>`; refresh(); $('.ask', box).scrollTop = y; };
  const go = async (wish) => {
    localStorage.setItem('desk:wish', JSON.stringify({ ...o, names: [], key }));
    const r = await post('/api/desk/enrich', { key, options: wish });
    if (!r.ok) return toast(r.error ?? 'It did not start');
    sessionStorage.removeItem(`enrich:${key}`);
    box.close();
    toast(`Started for ${plural(r.n, 'company', 'companies')}. You can go on working`);
    onStart();
  };
  box.oninput = refresh;
  box.onkeydown = (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.preventDefault(); };
  box.onclick = async (e) => {
    const b = e.target.closest('button');
    if (e.target === box || b?.dataset.shut !== undefined) return box.close();
    if (!b) return;
    if (b.dataset.idea) { readForm(); if (o.questions.length >= 4) return toast('Four questions at most'); o.questions.push(b.dataset.idea); return draw(); }
    if (b.dataset.key !== undefined) { const r = await post('/api/desk/enrich', { key, blitz: $('[name=blitz]', box).value }); if (!r.ok) return toast(r.error); src.blitz = r; readForm(); o.sources.blitz = true; toast('The Blitz key works and is kept on this computer'); return draw(); }
    if (b.dataset.go !== undefined) return go(o);
    if (b.dataset.three !== undefined) return go({ ...o, which: 'found', names: pick(sample, o).filter((r) => o.questions.length || o.renew || o.get.some((g) => lacks(r, g, o))).slice(0, 3).map((r) => r.name) });
    if (b.dataset.shows !== undefined) { const r = await post('/api/desk/enrich', { key, theirs: o.theirs }); toast(r.ok ? 'Their file shows these columns now' : r.error); if (r.ok) { box.close(); onStart(); } }
  };
  draw();
  box.showModal();
  $('#wish-title', box).focus();
}
document.addEventListener('click', (e) => { const b = e.target.closest?.('[data-mail]'); if (b) navigator.clipboard.writeText(b.dataset.mail).then(() => toast(`Copied ${b.dataset.mail}`), () => toast('Could not copy')); });
