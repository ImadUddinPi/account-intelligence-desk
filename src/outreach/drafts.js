// Draft writer for the outreach desk (docs/design/outreach-desk.md). Pure functions: no database, no network.
// A drafter turns a contact context + step into { text, template, variant, checks }. The 'template' drafter fills
// config/outreach.json templates; another drafter (e.g. an LLM) can be added to DRAFTERS behind the same call.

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

/** "Sanjay Ahuja, CEM" -> "Sanjay"; "Dr. Jane Doe 🚀" -> "Jane"; "Symone K." -> "Symone" */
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

/** a short phrase for the account's freshest dated signal (config `hooks`: signal type -> phrase), only while it is recent enough */
function hookOf(signal, cfg) {
  if (!signal || !cfg.hooks?.[signal.type]) return '';
  return signal.age_days <= (cfg.hookMaxDays ?? 180) ? cfg.hooks[signal.type] : '';
}

export function contextOf(p, cfg, signal = null) {
  const company = shortCompany(p.company_name && !String(p.company_name).startsWith('company/') ? p.company_name : companyFromHeadline(p.headline));
  const insights = cfg.agency?.insights ?? [];
  return {
    key: p.person_key,
    first: firstName(p.name),
    company,
    role: p.title ?? '',
    type: p.company_type ?? '',
    offer: cfg.agency?.offer ?? '',
    insight: insights.length ? insights[hash(p.person_key) % insights.length] : '',
    group: groupOf(p.function, p.company_type, cfg),
    hook: hookOf(signal, cfg),
  };
}

export function lint(text, step, cfg) {
  const checks = [];
  const max = step === 1 ? cfg.lint?.maxChars ?? 300 : cfg.lint?.maxCharsFollowUp ?? 400;
  const missing = [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  if (missing.length) checks.push({ level: 'bad', msg: `fill in: ${[...new Set(missing)].join(', ')}` });
  if (text.length > max) checks.push({ level: 'warn', msg: `${text.length} characters (aim for ≤ ${max})` });
  if (step === 1 && /https?:\/\/|www\./i.test(text)) checks.push({ level: 'warn', msg: 'no links in the first message' });
  if (step === 1 && !/\?\s*$/.test(text.trim())) checks.push({ level: 'warn', msg: 'end the first message with one easy question' });
  if ((text.match(/\?/g) ?? []).length > 2) checks.push({ level: 'warn', msg: 'more than one ask' });
  return checks;
}

function fill(tpl, ctx) {
  // an empty value leaves the placeholder in place, so lint flags it instead of sending "Hi ,"
  // no company known (profile without a company page): "at {company}" reads "at your company" rather than blocking the message
  const t = ctx.company ? tpl : tpl.replace(/\bat \{company\}/g, 'at your company').replace(/\{company\}/g, 'your company');
  // no usable first name: drop the greeting rather than send "{first},"
  const g = ctx.first ? t : t.replace(/^\{first\}[,.]\s*(\w)/, (m, c) => c.toUpperCase());
  return g.replace(/\{(\w+)\}/g, (m, k) => (ctx[k] ? ctx[k] : m)).replace(/\s+/g, ' ').trim();
}

/** which written sequence fits a person: leadership → decision-maker; sponsorship, sales, marketing → champion;
 *  anyone else (operations, event managers) → route (ask who owns new sponsor and exhibitor sales) */
const seqOf = (ctx) => (ctx.group === 'both' ? 'dm' : /route/.test(ctx.group) ? 'route' : 'champion');

/** the account's written copy (data/copy/<slug>.json, passed in by the store as opts.copy): a line written for this person
 *  first, then the account's sequence for their role. Returns null when the account has no copy for this step. */
function fromCopy(ctx, step, cfg, copy) {
  if (!copy) return null;
  const person = (copy.people ?? []).find((x) => x.person_key === ctx.key);
  const seqKey = person?.sequence ?? seqOf(ctx);
  const seq = copy.sequences?.[seqKey] ?? (seqKey === 'route' ? null : copy.sequences?.champion ?? copy.sequences?.dm);
  const own = step === 1 && person?.step1 ? person.step1 : null;
  const tpl = own ?? seq?.steps?.find((s) => s.step === step)?.text;
  if (!tpl) return null;
  const text = fill(tpl, ctx);
  const checks = lint(text, step, cfg);
  if (copy.hold) checks.unshift({ level: 'bad', msg: `hold: ${copy.hold}` });
  return { text, template: `copy:${seqKey}:${step}${own ? ':person' : ''}`, variant: 0, variants: 1, checks, source: 'account copy' };
}

const DRAFTERS = {
  /** used: Map "group:step:variant" -> times sent (keeps A/B balanced: least-used first) */
  template(ctx, step, cfg, { used = new Map(), variant = null } = {}) {
    const group = ctx.group;
    let list = cfg.templates?.[group]?.[String(step)] ?? cfg.templates?.route?.[String(step)] ?? [];
    // wordings that use {hook} need a fresh signal; with one, they are preferred (a reason to write now beats a generic opener)
    const withHook = list.filter((t) => t.includes('{hook}'));
    const hooked = !!ctx.hook && withHook.length > 0;
    list = ctx.hook ? (withHook.length ? withHook : list) : list.filter((t) => !t.includes('{hook}'));
    if (!list.length) return null;
    const name = `${group}:${step}${hooked ? ':hook' : ''}`; // hooked wordings count separately in the which-wording-works table
    let v = variant;
    if (v == null || v >= list.length) {
      const counts = list.map((_, i) => used.get(`${name}:${i}`) ?? 0);
      const min = Math.min(...counts);
      const tied = counts.map((c, i) => (c === min ? i : -1)).filter((i) => i >= 0);
      v = tied[hash(ctx.key + step) % tied.length];
    }
    const text = fill(list[v], ctx);
    return { text, template: name, variant: v, variants: list.length, checks: lint(text, step, cfg) };
  },
};

export function draft(p, step, cfg, opts = {}) {
  const ctx = contextOf(p, cfg, opts.signal ?? null);
  // written account copy wins unless the person picked another wording on the desk
  const own = opts.variant == null ? fromCopy(ctx, step, cfg, opts.copy) : null;
  if (own) return { ...own, group: ctx.group };
  return { ...(DRAFTERS[opts.drafter ?? cfg.drafter ?? 'template'] ?? DRAFTERS.template)(ctx, step, cfg, opts), group: ctx.group };
}
