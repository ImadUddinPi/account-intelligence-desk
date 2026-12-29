// The one rule set for outreach text (docs/outreach/copy-engine-plan.md section 2). Used by the desk drafts
// (drafts.js), the copy checker (scripts/copy-check.js) and the desk page itself (served at /outreach-rules.js),
// so: no Node imports, no database, plain functions only.
//   checkText(text, { step, lint })          shape and wording: what a person editing on the desk also sees
//   checkCopy(message, ctx)                  what the text rests on: claims, the list, the moment, the approval
//   check(text, ctx)                         both
// Every finding is { level: 'bad' | 'warn', msg }. 'bad' = must not be sent as it stands.

const DAY = 86400000;
export const LIMITS = { target: 320, max: 400, followUpMax: 400, deliveryMax: 600, sentenceWords: 25, brands: 2 };

const CLIENTS = /\b(our clients?|we work with|we(?:'ve| have) worked with|other organi[sz]ers (?:we|I)|other event teams|case stud|we helped|we've helped|across organi[sz]ers|results? (?:we|I) (?:got|saw)|\d+%\s*(?:more|lift|increase|uplift))/i;
const HYPE = /\b(game[- ]chang|revolutioni[sz]|synergy|leverag|unlock|cutting[- ]edge|hope this finds|quick question|quick one|touch base|circle back|just checking in|bump(?:ing)? this)/i;
// our method stays out of the copy; "AI" alone is fine (event names), "our AI" / "using AI" is not
const TOOLS = /\b(clay|scrap(?:e|ed|ing)|automat\w*|chatgpt|claude|(?:our|using|with|an) AI (?:tool|model|agent)s?|(?:using|our|with) AI)\b/i;
const FROZEN = /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) weeks? (?:away|out|to go|from now)\b/i;
/** message number -> the id of its follow-up wording */
export const followUpId = (step) => (step > 1 ? `follow-up-${step - 1}` : null);
export const kindOfId = (id) => (id === 'follow-up-1' ? 'follow_up' : /^follow-up-/.test(id ?? '') ? 'close_out' : 'message');
export const OFFERS_LIST = /\b(list|listed|\{n_list\})/i;
const day = (d) => String(d ?? '').slice(0, 10);
const addDays = (d, n) => new Date(new Date(day(d) + 'T12:00:00Z').getTime() + n * DAY).toISOString().slice(0, 10);

/** short stable fingerprint of a text: an approval belongs to these exact words */
export function fingerprint(s) {
  let a = 5381;
  let b = 52711;
  for (const ch of String(s ?? '').replace(/\s+/g, ' ').trim()) {
    a = (Math.imul(a, 33) ^ ch.codePointAt(0)) >>> 0;
    b = (Math.imul(b, 31) + ch.codePointAt(0)) >>> 0;
  }
  return a.toString(36) + b.toString(36);
}

const MONTH = 'january|february|march|april|may|june|july|august|september|october|november|december';
const monday = (d) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x.getTime(); };
/** words that were true on the day the message was written and no longer are, such as "this month" one month later */
export function outdated(text, written, now = new Date()) {
  const w = new Date(written);
  if (!written || isNaN(w)) return [];
  const day = w.toDateString() !== now.toDateString();
  const month = w.getMonth() !== now.getMonth() || w.getFullYear() !== now.getFullYear();
  const year = w.getFullYear() !== now.getFullYear();
  const gone = [[day, /\b(?:yesterday|today|tomorrow|tonight|this (?:morning|afternoon|evening))\b/gi], [monday(w) !== monday(now), /\b(?:this|next|last) week\b/gi], [month, /\b(?:this|next|last) month\b/gi], [year, new RegExp(`\\b(?:this|next|last) (?:year|spring|summer|autumn|fall|winter|${MONTH})\\b`, 'gi')]];
  return [...new Set(gone.flatMap(([changed, re]) => (changed ? String(text ?? '').match(re) ?? [] : [])).map((x) => x.toLowerCase()))];
}

/** shape, length and wording. kind: message (default) · follow_up · close_out · delivery */
export function checkText(text, { step = 1, lint = {}, kind = 'message' } = {}) {
  const L = { ...LIMITS, ...lint };
  const t = String(text ?? '').trim();
  const out = [];
  const bad = (msg) => out.push({ level: 'bad', msg });
  const warn = (msg) => out.push({ level: 'warn', msg });
  if (!t) return [{ level: 'bad', msg: 'empty' }];
  const missing = [...new Set([...t.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))];
  if (missing.length) bad(`fill in: ${missing.join(', ')}`);
  const first = kind === 'message' && step === 1;
  const max = kind === 'delivery' ? L.deliveryMax : first ? L.max : L.followUpMax;
  if (t.length > max) bad(`${t.length} characters (limit ${max})`);
  else if (first && t.length > L.target) warn(`${t.length} characters (aim for ${L.target} or fewer)`);
  if (first && /https?:\/\/|www\./i.test(t)) bad('no links in the first message');
  if ((first || kind === 'delivery') && !/\?$/.test(t)) warn('end with the question');
  if ((t.match(/\?/g) ?? []).length > 1) warn('more than one ask');
  const long = t.split(/(?<=[.?!])\s+/).map((s) => s.split(/\s+/).length).filter((n) => n > L.sentenceWords);
  if (long.length) warn(`a sentence of ${Math.max(...long)} words (limit ${L.sentenceWords})`);
  const c = t.match(CLIENTS);
  if (c) bad(`implies clients or results: "${c[0]}"`);
  const m = t.match(TOOLS);
  if (m) bad(`mentions tools or method: "${m[0]}"`);
  const h = t.match(HYPE);
  if (h) warn(`stock phrase: "${h[0]}"`);
  if (/[—–]/.test(t)) warn('dash');
  if (/!/.test(t)) warn('exclamation mark');
  if (/\p{Extended_Pictographic}/u.test(t)) warn('emoji');
  if (first) {
    const r = t.match(/\breply\s+["“']?(?:list|yes)\b/i);
    if (r) warn(`"${r[0]}" keyword ask`);
    if (/\bfree\b(?! (?:up|to)\b)/i.test(t)) warn('the word "free"');
    if (/(?:[$£€]|\b(?:USD|GBP|EUR|CAD)\s?)\d/.test(t)) warn('a price in the first message');
  }
  return out;
}

const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
const has = (hay, needle) => (' ' + hay + ' ').includes(' ' + needle + ' ');
// capitalised words that open a sentence or are ordinary English, not names
const PLAIN = new Set('i a an the and or but if in on at of for to from with by is are was were be do does did has have had can could would should shall will may might want who what when where which why how you your yours it its they their there this that these those we our my me one two three most some each both all any no not so as than then also still already since after before while during next last first new more less here hi hello thanks happy useful worth monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december uk us eu usa'.split(' '));

/** proper names and numbers in the text that nothing in `known` (one normalised string) covers */
export function uncovered(text, known) {
  const t = String(text ?? '').replace(/\{\w+\}/g, ' ');
  const miss = new Set();
  for (const m of t.matchAll(/\p{Lu}[\p{L}\p{N}'’.&+-]*(?:\s+(?:(?:of|and|for|the|de|&)\s+)?\p{Lu}[\p{L}\p{N}'’&+-]*)*/gu)) {
    const whole = norm(m[0].replace(/['’]s\b/g, ''));
    if (!whole || has(known, whole)) continue;
    for (const w of m[0].split(/\s+/)) {
      const n = norm(w.replace(/['’]s\b/g, ''));
      if (!n || PLAIN.has(n) || n.length < 2 || has(known, n)) continue;
      miss.add(w.replace(/[.,;:?]+$/, ''));
    }
  }
  for (const m of t.matchAll(/(?<![\p{L}\d])\d[\d,.]*(?![\p{L}\d])/gu)) { // not the digit inside a name (Within3, 8th)
    const n = m[0].replace(/[,.]+$/, '');
    if (!known.replace(/(\d) (?=\d{3}\b)/g, '$1').split(' ').includes(n.replace(/,/g, '')) && !has(known, norm(n))) miss.add(n);
  }
  return [...miss];
}

/** how long the show's date blocks a first message (test 6): null, or { msg, until } */
export function moment(event, today = new Date().toISOString().slice(0, 10)) {
  if (!event?.starts_on) return null;
  const start = day(event.starts_on);
  const end = day(event.ends_on ?? event.starts_on);
  const quietFrom = addDays(start, -28);
  const quietTo = addDays(end, 14);
  if (today >= quietFrom && today <= end) return { msg: `too close to the show (${start}): wait until ${addDays(quietTo, 1)}`, until: addDays(quietTo, 1) };
  if (today > end && today <= quietTo) return { msg: `just after the show (${end}): wait until ${addDays(quietTo, 1)}`, until: addDays(quietTo, 1) };
  if (today > quietTo) return { msg: `written for a show that has passed (${end}): rewrite for the next edition`, until: null, passed: true };
  return null;
}

export const claimState = (c, today) => (!c ? 'missing' : !c.verified_at ? 'unverified' : c.expires_on && day(c.expires_on) < today ? 'expired' : 'ok');

/** what a stored version 3 message rests on.
 *  message { id, text, uses }; ctx { copy, today, person, company, assetExists (true/false), gapRejected [names], approval (false = do not ask) } */
export function checkCopy(message, ctx = {}) {
  const { copy, today = new Date().toISOString().slice(0, 10) } = ctx;
  const out = [];
  const bad = (msg) => out.push({ level: 'bad', msg });
  const warn = (msg) => out.push({ level: 'warn', msg });
  if (!copy) return out;
  const text = String(message.text ?? '');
  if (copy.hold) bad(`account on hold: ${copy.hold}`);
  if (copy.version !== 3) {
    bad('older copy: its facts were never checked at the source, and you have not approved it');
    return out;
  }
  const f = text.match(FROZEN);
  if (f) bad(`frozen countdown "${f[0]}": use {weeks_out}`);
  const claims = new Map((copy.claims ?? []).map((c) => [c.id, c]));
  const uses = message.uses ?? [];
  // the second follow-up only closes the round politely: it states nothing, so it needs no claim
  if (!uses.length && !['delivery', 'close_out'].includes(message.kind)) bad('names no claim it rests on');
  for (const u of uses) {
    const c = claims.get(u);
    const s = claimState(c, today);
    if (s === 'missing') bad(`uses ${u}, which is not in the claims`);
    else if (s === 'unverified') bad(`not checked at its source: ${c.says}`);
    else if (s === 'expired') bad(`out of date since ${day(c.expires_on)}: ${c.says}`);
  }
  // follow-ups are held by the gate during a show window; their wording does not depend on the date
  if (!['delivery', 'follow_up', 'close_out'].includes(message.kind) && !copy.moment_ok) {
    const m = moment(copy.event, today);
    if (m) bad(m.msg);
  }
  const offers = message.kind !== 'delivery' && OFFERS_LIST.test(text);
  const asset = copy.asset ?? {};
  if (offers) {
    if (!asset.file || ctx.assetExists === false) bad('offers a list that has not been built');
    else if ((asset.n ?? 0) < 8) bad(`offers a list of only ${asset.n ?? 0} names (needs 8)`);
  }
  // names and numbers: covered by a claim it uses, by the list, or by who we are writing to
  const top = asset.top ?? [];
  const known = norm([
    copy.name, copy.event?.name, copy.event?.city, ctx.company, ctx.person,
    ...uses.map((u) => claims.get(u)).filter(Boolean).flatMap((c) => [c.says, c.evidence]),
    ...(offers || message.kind === 'delivery' ? [...top, ...(asset.rivals ?? []), asset.n] : []),
  ].filter(Boolean).join(' · '));
  const nt = norm(text);
  if (message.kind === 'close_out' && /\?$/.test(text.trim())) warn('the last message asks for something: let them go');
  for (const n of ctx.gapNames ?? []) if (norm(n).length > 3 && has(nt, norm(n)) && !top.some((x) => norm(x) === norm(n)) && !has(known, norm(n))) bad(`names ${n}, which is not on the finished list`);
  if (message.kind !== 'delivery' && top.filter((n) => has(nt, norm(n))).length > (ctx.lint?.brands ?? LIMITS.brands)) warn(`names more than ${ctx.lint?.brands ?? LIMITS.brands} companies`);
  const loose = uncovered(text, known);
  if (loose.length) warn(`says something no claim covers: ${loose.slice(0, 5).join(', ')}`);
  if (ctx.approval !== false && !approvedText(copy, message)) bad(copy.approved?.ids?.includes(message.id) ? 'the wording changed after you approved it' : 'you have not approved this wording yet');
  return out;
}

/** has the owner approved exactly these words for this account? */
export const approvedText = (copy, message) => !!copy?.approved?.ids?.includes(message.id) && copy.approved.texts?.[message.id] === fingerprint(message.text);

/** both halves: `text` as it will be sent, ctx.message as it is stored */
export function check(text, ctx = {}) {
  return [...(ctx.message && ctx.copy ? checkCopy(ctx.message, ctx) : []), ...checkText(text, ctx)];
}

/** "about 7 weeks out" / "next week" / "" when the show is more than 26 weeks away (or has started) */
export function weeksOut(startsOn, today = new Date().toISOString().slice(0, 10)) {
  if (!startsOn) return '';
  const d = Math.round((new Date(day(startsOn)) - new Date(today)) / DAY);
  if (d <= 0 || d > 182) return '';
  const w = Math.round(d / 7);
  return w <= 1 ? 'next week' : `about ${w} weeks out`;
}
/** 27 -> 25, 9 -> 9 (rounded down to the nearest five from ten up) */
export const roundList = (n) => (n >= 10 ? Math.floor(n / 5) * 5 : n);
