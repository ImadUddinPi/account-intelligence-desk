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
export function groupOf(fn, companyType) {
  const g = GROUP[fn] ?? 'route';
  if (!SUPPLIER.test(companyType ?? '') || g === 'systems') return g;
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

export function contextOf(p, cfg) {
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
    group: groupOf(p.function, p.company_type),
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
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (ctx[k] ? ctx[k] : m)).replace(/\s+/g, ' ').trim();
}

const DRAFTERS = {
  /** used: Map "group:step:variant" -> times sent (keeps A/B balanced: least-used first) */
  template(ctx, step, cfg, { used = new Map(), variant = null } = {}) {
    const group = ctx.group;
    const list = cfg.templates?.[group]?.[String(step)] ?? cfg.templates?.route?.[String(step)] ?? [];
    if (!list.length) return null;
    let v = variant;
    if (v == null || v >= list.length) {
      const counts = list.map((_, i) => used.get(`${group}:${step}:${i}`) ?? 0);
      const min = Math.min(...counts);
      const tied = counts.map((c, i) => (c === min ? i : -1)).filter((i) => i >= 0);
      v = tied[hash(ctx.key + step) % tied.length];
    }
    const text = fill(list[v], ctx);
    return { text, template: `${group}:${step}`, variant: v, variants: list.length, checks: lint(text, step, cfg) };
  },
};

export function draft(p, step, cfg, opts = {}) {
  const ctx = contextOf(p, cfg);
  return { ...(DRAFTERS[opts.drafter ?? cfg.drafter ?? 'template'] ?? DRAFTERS.template)(ctx, step, cfg, opts), group: ctx.group };
}
