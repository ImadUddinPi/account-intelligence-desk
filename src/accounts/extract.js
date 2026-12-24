// Pure extractors for account research (no browser, no database). Word lists and weights come from
// config/accounts.json, so tuning needs no code. Every finding keeps the text that proves it.
import { notASignal } from './quote.js';
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MON = MONTHS.map((m) => m.slice(0, 3));
const monthIdx = (s) => {
  const t = String(s).toLowerCase().slice(0, 3);
  return MON.indexOf(t);
};

/** "2d" / "3w" / "5mo" / "1yr" (LinkedIn post age) -> ISO date */
export function ageToDate(age, base = Date.now()) {
  const m = String(age ?? '').match(/^(\d+)\s?(m|h|d|w|mo|yr)\b/);
  if (!m) return null;
  const mult = { m: 60000, h: 3600000, d: 86400000, w: 7 * 86400000, mo: 30 * 86400000, yr: 365 * 86400000 }[m[2]];
  return new Date(base - Number(m[1]) * mult).toISOString();
}

/** the sentence around position i */
function around(text, i, len) {
  // the sentence (or line) containing the match, trimmed to ~220 characters on word boundaries
  const stops = /[.!?\n]/;
  let a = i;
  while (a > 0 && !stops.test(text[a - 1]) && i - a < 160) a--;
  let b = i + len;
  while (b < text.length && !stops.test(text[b]) && b - i < 200) b++;
  if (a > 0 && !stops.test(text[a - 1])) a = text.indexOf(' ', a) + 1 || a;
  if (b < text.length && !stops.test(text[b])) b = text.lastIndexOf(' ', b) > i + len ? text.lastIndexOf(' ', b) : b;
  return ((a > 0 && !stops.test(text[a - 1]) ? '… ' : '') + text.slice(a, b + 1).replace(/\s+/g, ' ').trim() + (b < text.length - 1 && !stops.test(text[b]) ? ' …' : '')).trim();
}

/** urgency / launch / momentum phrases -> signals [{ type, weight, evidence, factor }] */
export function phraseSignals(text, cfg, source = null) {
  const out = [];
  const low = String(text ?? '').toLowerCase();
  for (const [type, s] of Object.entries(cfg.signals ?? {})) {
    if (s.sources && !s.sources.includes(source)) continue; // e.g. news phrases only apply to search results
    for (const p of s.phrases ?? []) {
      const i = low.indexOf(p);
      if (i >= 0) {
        const evidence = around(String(text), i, p.length);
        if (notASignal(type, evidence)) continue;
        out.push({ type, weight: s.weight, factor: s.factor, evidence, phrase: p });
        break;
      }
    }
  }
  return out;
}

/** event dates in free text: "12-14 March 2027", "March 12, 2027", "12th March 2027", "March 2027" -> [{ date, precision, evidence }]
 *  only future-ish dates (from 30 days ago to 2 years ahead) are kept */
export function datesIn(text, now = new Date()) {
  const t = String(text ?? '');
  const out = [];
  const mn = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  const res = [
    [new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*[-–]\\s*\\d{1,2}(?:st|nd|rd|th)?)?\\s+${mn}\\.?,?\\s+(20\\d\\d)\\b`, 'gi'), (m) => [Number(m[3]), monthIdx(m[2]), Number(m[1]), 'day']],
    [new RegExp(`\\b${mn}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*[-–]\\s*\\d{1,2})?,?\\s+(20\\d\\d)\\b`, 'gi'), (m) => [Number(m[3]), monthIdx(m[1]), Number(m[2]), 'day']],
    [new RegExp(`\\b${mn}\\s+(20\\d\\d)\\b`, 'gi'), (m) => [Number(m[2]), monthIdx(m[1]), 1, 'month']],
  ];
  const seen = new Set();
  for (const [re, f] of res) {
    for (const m of t.matchAll(re)) {
      const [y, mo, d, precision] = f(m);
      if (mo < 0 || d < 1 || d > 31) continue;
      const date = new Date(Date.UTC(y, mo, d));
      const days = (date - now) / 86400000;
      if (days < -30 || days > 730) continue;
      const key = date.toISOString().slice(0, 10);
      // a month-only match inside a day date already found ("12-14 March 2027" also matches "March 2027")
      if (seen.has(key) || (precision === 'month' && [...seen].some((k) => k.slice(0, 7) === key.slice(0, 7)))) continue;
      seen.add(key);
      out.push({ date: key, precision, evidence: around(t, m.index, m[0].length) });
    }
  }
  return out;
}

/** event names next to a date: Title-Case words ending in an event word, optional year */
export function eventNames(text) {
  const re = /\b((?:(?:[A-Z][\w'’-]*|&|of|the|for|and)\s){0,6}(?:Summit|Expo|Conference|Congress|Forum|Show|Festival|Awards|Week|Live|Exhibition|Fair|Symposium|Convention)(?:\s(?:20\d\d|\d{1,2}(?:st|nd|rd|th)))?)\b/g;
  const out = new Map();
  const t = String(text ?? '');
  for (const m of t.matchAll(re)) {
    // a venue, not an event: "McEnery Convention Center", "ExCeL Exhibition Centre"
    if (/^\s*(cent(re|er)|hall|halls|arena|grounds|park|venue|complex|palace)\b/i.test(t.slice(m.index + m[0].length, m.index + m[0].length + 12))) continue;
    // drop leading connectors and verbs ("and the Future Energy Summit", "Visit the International Festival")
    let words = m[1].trim().split(/\s+/);
    // "…Convention Center for AI & Big Data Expo": the event starts after the venue word
    const v = words.findLastIndex((w) => /^(cent(re|er)|hall|arena|venue)$/i.test(w));
    if (v >= 0) words = words.slice(v + 1);
    while (words.length > 1 && /^(&|of|the|for|and|visit|join|attend|at|meet|see|register|book|discover|welcome|our|this|next|during)$/i.test(words[0])) words.shift();
    const name = words.join(' ');
    if (name.split(/\s+/).length < 2 || /^(The|Our|This|Next|A|An) (Summit|Expo|Conference|Show|Event|Awards|Week|Forum)$/i.test(name)) continue;
    out.set(name.replace(/\s+20\d\d$/, ''), name);
  }
  return [...out.keys()];
}
export const slugOf = (name, date) => `${String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}${date ? '-' + date.slice(0, 4) : ''}`;

/** prices: "£12,500", "€ 8.000", "$15k", "GBP 2,950", "per sqm" -> [{ currency, amount, perSqm, evidence }] */
export function pricesIn(text) {
  const out = [];
  const re = /(£|€|\$|GBP|EUR|USD|AUD|CAD|A\$|C\$)\s?(\d{1,3}(?:[,.]\d{3})+|\d+(?:\.\d+)?)\s?(k)?(\s*(?:\+\s*VAT)?\s*(?:per|\/)\s*(?:sq\.?\s?m|sqm|m2|m²|square metre|square meter))?/gi;
  for (const m of String(text ?? '').matchAll(re)) {
    let n = Number(m[2].replace(/[,.](?=\d{3}\b)/g, ''));
    if (m[3]) n *= 1000;
    if (!Number.isFinite(n) || n < 50) continue;
    out.push({ currency: m[1].toUpperCase().replace('A$', 'AUD').replace('C$', 'CAD').replace('£', 'GBP').replace('€', 'EUR').replace('$', 'USD'), amount: n, perSqm: !!m[4], evidence: around(String(text), m.index, m[0].length) });
  }
  return out;
}

// ---------------------------------------------------------------- organisations (sponsors, exhibitors, partners)
// Website logo walls and link lists carry noise: cookie and site vendors, contact links, package names, image captions,
// the organiser itself. cleanOrg() returns a tidy { org_key, org_name } or null when it isn't an organisation.
const VENDOR_HOST = /(onetrust|cookie|eventsair|ticketsource|ticket(tailor|master)|registration|regfox|gotowebinar|vimeo|youtube|youtu.be|cookiebot|cookieyes|usercentrics|asp\.events|wa\.me|whatsapp|mailto|calendly|typeform|jotform|gstatic|cloudflare|wix|squarespace|webflow|shopify|godaddy|bit\.ly|linktr\.ee|lnkd\.in|addtoany|sharethis|trustpilot|apple\.com|google\.|bing\.|microsoft\.com\/edge|adobe\.com|zoom\.us|teams\.microsoft|cvent|swapcard|bizzabo|eventbrite|hopin|whova|map(s)?\.)/i;
const NOT_ORG = /^(image|logo|photo|picture|banner|icon|placeholder|thumbnail|slide|close|menu|search|home|next|previous|prev|play|video|read more|learn more|view all|see all|more|click here|download|brochure|prospectus|media pack)$/i;
const PACKAGE_WORDS = /\b(sponsor(ship|s|ing)?|sponny|exhibit(or|ors|ing|ion)?|package|packages|opportunit(y|ies)|stand|booth|partner(ship)? (level|tier|package)|platinum|gold|silver|bronze|headline|title sponsor|party|masterclass|tickets?|register|book|enquire|enquiry|interested|contact us|ask us|become a|apply)\b/i;
const LINK_TEXT = /\b(download|brochure|read more|learn more|find out|purposes|cookies?|privacy|terms|newsletter|subscribe|sign up|log ?in|visit site|website|our (team|story|events?)|click)\b/i;
const SITE_CREDIT = /^(website|site|web design|designed|powered|built|developed|hosted) by\b|^part of the\b|all rights reserved|copyright|©/i;
export function cleanOrg(name, { href = null, companyName = '', companyHost = '' } = {}) {
  let n = String(name ?? '').replace(/\s+/g, ' ').trim()
    .replace(/^(exhibitor|sponsor|partner|company)?\s*(profile\s*)?(image|logo|photo)\s*(for|of)\s+/i, '')
    .replace(/\s*(logo|image|icon)$/i, '')
    .replace(/\s*opens in a new (tab|window)$/i, '')
    .trim();
  let host = null;
  if (href) {
    if (/^(mailto|tel|javascript|sms):/i.test(href)) return null;
    try {
      host = new URL(href).hostname.replace(/^www\./, '');
    } catch {
      return null;
    }
    if (!host || VENDOR_HOST.test(host) || VENDOR_HOST.test(href)) return null;
    if (companyHost && (host === companyHost || host.endsWith('.' + companyHost))) return null;
  }
  if (/@/.test(n) || /^https?:/i.test(n)) n = '';
  // link text that is a sentence or a package name: fall back to the host name
  if (!n || n.split(' ').length > 6 || PACKAGE_WORDS.test(n) || SITE_CREDIT.test(n) || LINK_TEXT.test(n)) {
    if (!host) return null;
    n = host.replace(/\.(com|org|net|co|io|events?|eu|ai|tech|info|biz)(\.[a-z]{2})?$/i, '').replace(/\.(co|com)\.[a-z]{2}$/i, '');
  }
  if (n.length < 2 || n.length > 60 || NOT_ORG.test(n) || SITE_CREDIT.test(n) || /^[\d\W]+$/.test(n)) return null;
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (companyName && norm(n) && (norm(companyName).includes(norm(n)) || norm(n).includes(norm(companyName)))) return null; // the organiser itself
  return { org_key: host ? `web:${host}` : `web:${n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`, org_name: n };
}

/** "7.2K followers" / "11-50 employees" in a company page header */
export function headerFacts(text) {
  const t = String(text ?? '');
  const f = t.match(/([\d.,]+)\s*([KM])?\s+followers/i);
  const e = t.match(/(\d[\d,]*(?:\s*-\s*\d[\d,]*)?\+?)\s+employees/i);
  let followers = null;
  if (f) followers = Math.round(Number(f[1].replace(/,/g, '')) * (f[2]?.toUpperCase() === 'K' ? 1000 : f[2]?.toUpperCase() === 'M' ? 1e6 : 1));
  return { followers, employeesRange: e ? e[1].replace(/\s/g, '') : null };
}

/** jobs from the Jobs tab text ("Recently posted jobs" ... "Show all"): [{ title, location, posted }] */
export function jobsFromText(text) {
  const t = String(text ?? '');
  const a = t.indexOf('Recently posted jobs');
  if (a < 0) return [];
  const end = ['People also viewed', 'People also follow', '\nShow all'].map((s) => t.indexOf(s, a)).filter((i) => i > a).sort((x, y) => x - y)[0] ?? t.length;
  const lines = t.slice(a, end).split('\n').map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (let i = 0; i < lines.length - 1; i++) {
    const clean = lines[i].replace(/\s*\((?:Verified job|Promoted)\)\s*$/i, '').trim();
    if (clean && clean === lines[i + 1] && !/^(Easy Apply|Actively|Posted|Recently)/i.test(clean)) {
      const posted = lines.slice(i + 2, i + 8).find((l) => /^Posted /i.test(l)) ?? null;
      out.push({ title: clean, location: lines[i + 3] ?? null, posted: posted?.replace(/^Posted\s+/i, '') ?? null });
      i++;
    }
  }
  return out;
}
