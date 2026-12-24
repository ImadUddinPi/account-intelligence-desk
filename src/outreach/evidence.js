// Which words of a message rest on which fact. Used by the campaign page and the Outreach page (served at
// /outreach-evidence.js) and by scripts/copy-check.js, so: no imports, plain functions only.
//   spansOf(text, { claims, list }) -> list: the finished list ({ top: [names] }) or null; { spans: [{ start, end, ids: [claim id | 'list'] }], rest: [ids no words were found for] }
// A phrase is found by the words it shares with the fact and with the quote from its page: names and numbers count
// most, ordinary words little. `rest` is shown under the message, so no source is ever hidden.

const STOP = new Set('a an the and or but if in on at of for to from with by is are was were be been do does did has have had can could would should shall will may might who what when where which why how you your yours i we our my me it its they their them there this that these those one two both all any no not so as than then also still next last first new more most less here saw read like liked listed shall send help would over into out up about each some other same looks look runs run'.split(' '));
const MONTH = 'january february march april may june july august september october november december'.split(' ');
const plain = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/(\d),(?=\d{3})/g, '$1');
const stem = (w) => (/^\d/.test(w) ? w.replace(/(st|nd|rd|th)$/, '') : w.length > 4 ? w.replace(/(ies|ing|ed|es|s|e|y)$/, '') : w);

/** words of a text with their place in it */
function wordsOf(text) {
  const out = [];
  for (const m of String(text).matchAll(/[\p{L}\p{N}]+(?:[.,](?=\d)\d+)*/gu)) {
    const w = plain(m[0]);
    if (STOP.has(w) && !/^\d/.test(w)) continue;
    out.push({ w: stem(w), start: m.index, end: m.index + m[0].length, weight: /^\d/.test(w) || (/^\p{Lu}/u.test(m[0]) && m.index > 0 && !/[.?!]\s*$/.test(String(text).slice(0, m.index))) ? 3 : 1 });
  }
  return out;
}

/** sentences, as [start, end] */
function sentences(text) {
  const out = [];
  let from = 0;
  for (const m of String(text).matchAll(/[.?!](?=\s|$)/g)) {
    out.push([from, m.index + 1]);
    from = m.index + 1;
  }
  if (from < text.length) out.push([from, text.length]);
  return out;
}

/** the phrase that offers the list: "about 30 packaging firms from X and Y that I couldn't find in your directory" */
function listSpan(text) {
  for (const [a, b] of sentences(text)) {
    const s = text.slice(a, b);
    if (!/\b(list|listed|found|compared)\b/i.test(s)) continue;
    const m = s.match(/(?:\babout\s+)?(?:\{n_list\}|\b\d+)(?=\s)[^,.?]*/i);
    if (m) return { start: a + m.index, end: a + m.index + m[0].trimEnd().length };
  }
  return null;
}

/** the best phrase for one fact, or null */
function phraseFor(text, claim, words, taken) {
  // a company seen at another show: its name is the phrase
  const name = claim.kind === 'name_at_event' ? String(claim.says).match(/^(.+?)\s+(?:is|are)\s+(?:listed|named)/)?.[1] : null;
  if (name) {
    const short = name.replace(/,?\s+(inc|ltd|llc|gmbh|plc|ag|ab|co|corp|corporation|limited)\.?$/i, '');
    for (const n of [name, short]) {
      const i = text.toLowerCase().indexOf(n.toLowerCase());
      if (i >= 0) return { start: i, end: i + n.length };
    }
    return null;
  }
  const iso = `${claim.says ?? ''} ${claim.evidence ?? ''} ${(claim.look_for ?? []).join(' ')}`;
  const months = [...iso.matchAll(/20\d\d-(\d\d)-(\d\d)/g)].map((m) => `${MONTH[m[1] - 1]} ${Number(m[2])}`).join(' ');
  const fact = new Set((plain(`${iso} ${months}`).match(/[\p{L}\p{N}]+(?:\.\d+)*/gu) ?? []).map(stem));
  let best = null;
  for (const [a, b] of sentences(text)) {
    const hits = words.filter((x) => x.start >= a && x.end <= b && fact.has(x.w) && !taken.some((t) => x.start >= t.start && x.end <= t.end));
    if (!hits.length) continue;
    // the tightest run of matching words: a gap of more than 45 characters starts a new one
    let run = [hits[0]];
    const runs = [run];
    for (const h of hits.slice(1)) {
      if (h.start - run.at(-1).end > 45) runs.push((run = []));
      run.push(h);
    }
    for (const r of runs) {
      const score = r.reduce((n, x) => n + x.weight, 0);
      if (score >= 2 && (!best || score > best.score)) best = { start: r[0].start, end: r.at(-1).end, score };
    }
  }
  if (!best) return null;
  // "Grow Up", "New York": do not cut a name in half
  const after = text.slice(best.end).match(/^\s\p{Lu}[\p{L}]*/u);
  if (after && /\p{Lu}[\p{L}]*$/u.test(text.slice(best.start, best.end))) best.end += after[0].length;
  const before = text.slice(0, best.start).match(/[^.?!,]\s(\p{Lu}[\p{L}]+\s)$/u);
  if (before && /^\p{Lu}/u.test(text.slice(best.start))) best.start -= before[1].length;
  return { start: best.start, end: best.end };
}

export function spansOf(text, { claims = [], list = false } = {}) {
  const t = String(text ?? '');
  const words = wordsOf(t);
  const spans = [];
  const rest = [];
  const l = list ? listSpan(t) : null;
  if (l) spans.push({ ...l, ids: ['list'] });
  // companies named from the list that have no fact of their own
  const own = claims.filter((c) => c.kind === 'name_at_event').map((c) => String(c.says).toLowerCase());
  for (const n of list?.top ?? []) {
    const short = n.replace(/,?\s+(mfg\.?|inc|ltd|llc|gmbh|plc|ag|ab|co|corp|uk)\b\.?.*$/i, '');
    const i = t.indexOf(short);
    if (short.length > 3 && i >= 0 && !own.some((s) => s.startsWith(short.toLowerCase())) && !(l && i >= l.start && i < l.end)) spans.push({ start: i, end: i + short.length, ids: ['list'] });
  }
  const names = claims.filter((c) => c.kind === 'name_at_event');
  for (const c of [...names, ...claims.filter((c) => c.kind !== 'name_at_event')]) {
    const p = phraseFor(t, c, words, spans.filter((s) => s.ids[0] === 'list' || names.some((n) => s.ids.includes(n.id))));
    if (!p) {
      rest.push(c.id);
      continue;
    }
    const over = spans.filter((s) => p.start < s.end && p.end > s.start);
    if (!over.length) spans.push({ start: p.start, end: p.end, ids: [c.id] });
    else if (over.length === 1 && over[0].ids[0] !== 'list') {
      over[0].ids.push(c.id);
      over[0].start = Math.min(over[0].start, p.start);
      over[0].end = Math.max(over[0].end, p.end);
    } else rest.push(c.id);
  }
  // two phrases can grow into each other when a third joins them
  spans.sort((a, b) => a.start - b.start);
  for (let i = 1; i < spans.length; i++) {
    if (spans[i].start >= spans[i - 1].end) continue;
    spans[i - 1].end = Math.max(spans[i - 1].end, spans[i].end);
    spans[i - 1].ids.push(...spans[i].ids);
    spans.splice(i--, 1);
  }
  return { spans, rest };
}

/** how a fact stands today: ok · soon (expires within ten days) · old · unchecked */
export function standing(c, today = new Date().toISOString().slice(0, 10)) {
  if (!c?.verified_at) return 'unchecked';
  if (!c.expires_on) return 'ok';
  const d = String(c.expires_on).slice(0, 10);
  if (d < today) return 'old';
  return (new Date(d) - new Date(today)) / 86400000 <= 10 ? 'soon' : 'ok';
}
