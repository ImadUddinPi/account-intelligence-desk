// Draft writer for the outreach desk (docs/design/outreach-desk.md, docs/outreach/copy-engine-plan.md). Pure functions:
// no database, no network. A contact + the account's written copy (data/copy/<slug>.json, version 3) becomes
// { text, template, variant, checks }. With no written copy, config/outreach.json has one honest question per role.
// What a message must pass lives in rules.js, shared with the checker and the desk page.
const { check, weeksOut, roundList, fingerprint, followUpId, kindOfId, claimState } = await import('./rules.js' + new URL(import.meta.url).search); // same code stamp as this file

/** person function (people-classify.js) -> template group */
const GROUP = {
  sponsorship: 'seller', commercial: 'seller',
  audience: 'buyer', marketing: 'buyer',
  portfolio: 'both', leadership: 'both',
  revops: 'systems',
};
// suppliers (agencies, production, event tech, services) don't sell sponsorships: their need is new client projects
const SUPPLIER = /agency|production|technology|service provider|experiential/i;
export function groupOf(fn, companyType, cfg = {}) {
  const map = cfg.groups ?? GROUP; // a system with other roles (deal firms) lists its own function -> group map in config/outreach.json
  const g = map[fn] ?? 'route';
  if (cfg.groups || !SUPPLIER.test(companyType ?? '') || g === 'systems') return g;
  return g === 'route' ? 'supplier_route' : 'supplier';
}

/** "Sam Example, CEM" -> "Sam"; "Dr. Jane Doe 🚀" -> "Jane"; "Jane D." -> "Jane" */
export function firstName(name) {
  const clean = String(name ?? '')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
    .replace(/\(.*?\)|".*?"/g, ' ')
    .split(',')[0]
    .trim()
    .replace(/^(dr|mr|mrs|ms|miss|prof|sir)\.?\s+/i, '');
  const w = clean.split(/\s+/).filter(Boolean)[0] ?? '';
  if (w.length < 2 || /^[A-Z]\.?$/.test(w)) return '';
  // a team or role posing as a first name ("Production Team", "Events"): leave it empty so the draft is flagged instead of saying "Production,"
  if (/^(production|events?|team|marketing|sales|admin|info|office|support|sponsorship|exhibit(ions?|ors?)|operations|hr|careers?|press|media|conference|congress|summit|expo)$/i.test(w)) return '';
  return w[0].toUpperCase() + w.slice(1);
}

/** "Acme Events Ltd | Global" -> "Acme Events" */
export function shortCompany(name) {
  return String(name ?? '')
    .replace(/\s*[|–—/]\s.*$/, '')
    .replace(/\s*-\s+[A-Z].*$/, '')
    .replace(/,?\s+(ltd\.?|limited|llc|inc\.?|gmbh|bv|b\.v\.|s\.?l\.?|srl|plc|pty\.? ltd\.?|ag|sa|s\.a\.|co\.)$/i, '')
    .trim();
}

/** company named in a headline: "Head of Sales at Acme Events | Speaker" -> "Acme Events" */
export function companyFromHeadline(headline) {
  const m = String(headline ?? '').match(/\s(?:at|@)\s+([^|•·,]+)/i);
  return m ? m[1].trim().slice(0, 60) : '';
}

/** stable small hash (variant picking falls back to it) */
const hash = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

/** which message fits a person (first matching row wins): decision-makers get `dm` whatever they run; then by function */
export function roleOf(p) {
  if (/decision-maker/i.test(p.fit ?? '')) return 'dm';
  if (['sponsorship', 'commercial'].includes(p.function)) return 'champion';
  if (['marketing', 'audience'].includes(p.function)) return 'marketing'; // the buyer side: visitors, delegates, registration
  return 'route'; // operations, content, other
}

export function contextOf(p, cfg, copy = null, signal = null) {
  const company = shortCompany(p.company_name && !String(p.company_name).startsWith('company/') ? p.company_name : companyFromHeadline(p.headline));
  return {
    key: p.person_key,
    name: p.name ?? '',
    first: firstName(p.name),
    company,
    type: p.company_type ?? '',
    role: roleOf(p),
    group: groupOf(p.function, p.company_type, cfg),
    weeks_out: weeksOut(copy?.event?.starts_on),
    n_list: copy?.asset?.n ? `about ${roundList(copy.asset.n)}` : '',
    // {post}: "your post from 22 December", only when they wrote one in the last two weeks (src/accounts/personsignals.js)
    post: signal && signal.type !== 'person.new_job' ? `your post from ${new Date(signal.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })}` : '',
    // the show without its year; the company when the show has no name
    event: String(copy?.event?.name ?? '').replace(/\s*\b20\d\d\b/g, '').trim() || company,
  };
}

function fill(tpl, ctx) {
  // an empty value leaves the placeholder in place, so lint flags it instead of sending "Hi ,"
  // no company known (profile without a company page): "at {company}" reads "at your company" rather than blocking the message
  const t = ctx.company ? tpl : tpl.replace(/\bat \{company\}/g, 'at your company').replace(/\{company\}/g, 'your company');
  // no usable first name: drop the greeting rather than send "{first},"
  const n = ctx.weeks_out ? t : t.replace(/,?\s*\{weeks_out\}/g, ''); // the show is far off or its date unknown: say nothing about timing
  const g = ctx.first ? n : n.replace(/^(?:hi\s+)?\{first\}[,.]\s*(\w)/i, (m, c) => c.toUpperCase());
  return g.replace(/\{(\w+)\}/g, (m, k) => (ctx[k] ? ctx[k] : m)).replace(/\s+/g, ' ').trim();
}

/** a stored text as one person would receive it (the checker and the campaign page use this) */
export const fillFor = (text, copy, first = '{first}') => fill(text, { ...contextOf({ name: first }, {}, copy), first, company: shortCompany(copy?.name) });

/** version 3 copy: the messages that fit a person, best first: a line written for them, then their role's alternates */
export function messagesFor(copy, ctx) {
  const own = (copy.people ?? []).filter((x) => x.person_key === ctx.key && x.text).map((x) => ({ ...x, id: x.id ?? `p-${x.person_key}`, role: 'person' }));
  const m = copy.messages ?? {};
  const role = m[ctx.role]?.length ? ctx.role : 'route';
  return [...own, ...(m[role] ?? []).map((x) => ({ ...x, role }))];
}

/** the account's written copy. opts.turn: this person's place among open contacts with the same role (0 first), so two
 *  colleagues never get the same alternate; opts.variant: another wording picked on the desk. null = no copy for this step. */
function fromCopy(ctx, step, cfg, copy, opts) {
  if (!copy) return null;
  let list;
  if (copy.version === 3) {
    const id = followUpId(step);
    if (!id) list = messagesFor(copy, ctx).filter((m) => !opts.sent?.has(fingerprint(m.text)));
    else list = copy.follow_ups?.[id]?.text ? [{ ...copy.follow_ups[id], id, role: 'follow_up', kind: kindOfId(id) }] : [];
  } else {
    // older files: shown so the owner can see what exists, always flagged by the rules
    const key = ctx.role === 'marketing' ? 'route' : ctx.role;
    const st = copy.sequences?.[key]?.steps?.find((x) => x.step === step);
    list = st ? [{ id: `v2-${key}`, role: key, text: st.text, uses: st.uses }] : [];
  }
  if (!list.length) return null;
  const v = opts.variant != null ? opts.variant % list.length : list[0].role === 'person' ? 0 : Math.min(opts.turn ?? 0, list.length - 1);
  const message = list[v];
  const text = fill(message.text, ctx);
  const checks = check(text, { step, lint: cfg.lint, kind: message.kind ?? 'message', message, copy, person: ctx.name, company: ctx.company, assetExists: opts.assetExists, gapNames: opts.gapNames });
  return { text, template: `copy:${message.role}:${step}`, message_id: message.id, fp: fingerprint(message.text), uses: message.uses ?? [], opens_with: message.opens_with ?? null, variant: v, variants: list.length, checks, source: 'account copy', approvable: copy.version === 3 };
}

/** one checkable fact for the first follow-up: a company seen at a comparable show, from a claim that is confirmed and
 *  still good, and that they have not had from us yet. null when there is none, and then there is no follow-up to send. */
function exampleOf(copy, usedClaims = []) {
  const today = new Date().toISOString().slice(0, 10);
  const ok = (copy?.claims ?? []).filter((c) => c.kind === 'name_at_event' && claimState(c, today) === 'ok');
  return ok.find((c) => !usedClaims.includes(c.id)) ?? null;
}

/** the follow-up template for this role (config/outreach.json followUps), with its slots filled for this account */
function followUp(ctx, step, cfg, { copy = null, approvals = {}, variant = null, usedClaims = [], gapNames = [], assetExists } = {}) {
  const id = followUpId(step);
  const group = cfg.followUps?.[ctx.role] ? ctx.role : 'route';
  const list = cfg.followUps?.[group]?.[id] ?? [];
  if (!list.length) return null;
  const v = variant != null ? variant % list.length : 0;
  const kind = kindOfId(id);
  const ex = /\{example\}/.test(list[v]) ? exampleOf(copy, usedClaims) : null;
  const text = fill(list[v], { ...ctx, example: ex ? String(ex.says).replace(/\.$/, '') : '' });
  const uses = ex ? [ex.id] : [];
  const checks = check(text, { step, lint: cfg.lint, kind, message: { id, text, uses, kind }, copy, person: ctx.name, company: `${ctx.company} · ${ctx.event}`, approval: false, gapNames, assetExists });
  if (kind === 'follow_up' && !ex && !checks.some((x) => /names no claim/.test(x.msg))) checks.unshift({ level: 'bad', msg: 'names no claim it rests on' });
  if (!approvals[fingerprint(list[v])]) checks.unshift({ level: 'bad', msg: 'you have not approved this follow-up yet' });
  return { text, template: `${group}:${id}`, message_id: id, fp: fingerprint(list[v]), uses, opens_with: ex ? 'example' : null, variant: v, variants: list.length, checks, source: 'follow-up template', approvable: true };
}

const DRAFTERS = {
  /** used: Map "group:step:variant" -> times sent (least-used wording first); approvals: fingerprints the owner approved */
  template(ctx, step, cfg, { used = new Map(), variant = null, approvals = {}, sent = new Set() } = {}) {
    const group = ctx.group;
    const list = (cfg.templates?.[group]?.[String(step)] ?? cfg.templates?.route?.[String(step)] ?? []);
    if (!list.length) return null;
    const name = `${group}:${step}`;
    let v = variant;
    if (v == null || v >= list.length) {
      const counts = list.map((_, i) => used.get(`${name}:${i}`) ?? 0);
      const min = Math.min(...counts);
      const tied = counts.map((c, i) => (c === min ? i : -1)).filter((i) => i >= 0);
      v = tied[hash(ctx.key + step) % tied.length];
    }
    if (sent.has(fingerprint(list[v]))) { // a second round: only a question they have not had
      v = list.findIndex((x) => !sent.has(fingerprint(x)));
      if (v < 0) return null;
    }
    const text = fill(list[v], ctx);
    const checks = check(text, { step, lint: cfg.lint });
    if (!approvals[fingerprint(list[v])]) checks.unshift({ level: 'bad', msg: 'you have not approved this question yet' });
    return { text, template: name, message_id: `${name}:${v}`, fp: fingerprint(list[v]), uses: [], variant: v, variants: list.length, checks, source: 'question template', approvable: true };
  },
};

export function draft(p, step, cfg, opts = {}) {
  const ctx = contextOf(p, cfg, opts.copy, opts.signal);
  const own = fromCopy(ctx, step, cfg, opts.copy, opts);
  if (own) return { ...own, group: ctx.group, role: ctx.role };
  if (step > 1) {
    const f = followUp(ctx, step, cfg, opts);
    return f && { ...f, group: ctx.group, role: ctx.role };
  }
  if (opts.copy) return null; // the account has copy but nothing for this role: a gap for the writer, not a generic question
  const t = (DRAFTERS[opts.drafter ?? cfg.drafter ?? 'template'] ?? DRAFTERS.template)(ctx, step, cfg, opts);
  return t && { ...t, group: ctx.group, role: ctx.role };
}
