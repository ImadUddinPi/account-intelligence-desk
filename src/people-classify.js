// Where a person stands at an events company, for outreach from a GTM / marketing / outbound agency that runs
// outbound for event companies: filling the seller side (sponsors, exhibitors, partners) and the buyer side
// (delegates, visitors, hosted buyers). From the LinkedIn title line (headline) only, so it is a best guess;
// computed on read, so rule changes apply to everyone already stored.
//   seniority  1 Owner / C-suite · 2 VP / Director / Head · 3 Manager / Lead · 4 Specialist / Executive · 5 Junior / Assistant · 0 unknown
//   function   what they own (sponsorship sales, commercial, audience/delegates, marketing, event leadership, ...)
//   fit        Decision-maker · Champion · Influencer · Low priority
//   angle      what to lead with when reaching out
//   score      0–100 outreach priority (seniority + function + company size)

const rx = (s) => new RegExp(s, 'i');

// title part of a headline: "Head of Sales at X | Speaker" -> "Head of Sales"
export function titleOf(headline) {
  const h = String(headline ?? '').replace(/\s+/g, ' ').trim();
  if (!h) return '';
  const first = h.split(/\s[|•·]\s|\s[|]\s?|\s\/\/\s/)[0];
  return first.split(/\s(?:at|@)\s/i)[0].replace(/[,;]\s*$/, '').trim().slice(0, 140);
}

const SENIORITY = [
  // order matters: "Assistant to the CEO" is support, "Account Executive" is not an executive
  [5, 'Junior / Assistant', rx(String.raw`\b(intern|internship|trainee|apprentice|student|graduate|junior|jr\.?)\b|\bassistant\b|\b(ea|pa) to\b|executive assistant|personal assistant|office (assistant|junior)`)],
  [1, 'Owner / C-suite', rx(String.raw`\b(co-?founder|founder|owner|proprietor|ceo|coo|cfo|cmo|cro|cco|cto|cpo|cso|chief [a-z ]*officer|managing director|\bmd\b|president|chair(man|woman|person)?|managing partner|director general|group managing|general partner)\b`)],
  [2, 'VP / Director / Head', rx(String.raw`\b(vp|svp|evp|vice[- ]president|director|head of|head,|\bhead\b|general manager|\bgm\b|partner|chief of staff|publisher)\b`)],
  [3, 'Manager / Lead', rx(String.raw`\b(manager|lead|leader|supervisor|principal|senior producer|team leader)\b`)],
  [4, 'Specialist / Executive', rx(String.raw`\b(executive|specialist|coordinator|co-ordinator|officer|producer|associate|consultant|planner|analyst|designer|developer|engineer|representative|rep|administrator|advisor|adviser|strategist|technician|host|researcher|writer|editor|agent)\b`)],
];

// what they own; first match on the title wins, then the whole headline
const FUNCTIONS = [
  ['sponsorship', 'Sponsorship & exhibition sales', rx(String.raw`sponsor|exhibit(or|ion)? sales|exhibition sales|stand sales|booth sales|space sales|partnership sales|commercial partnerships|delegate sales`)],
  ['audience', 'Audience & delegate acquisition', rx(String.raw`delegate|audience|attendee|visitor|registration|ticket(ing)?|community (manager|lead|director)|hosted buyer|buyer (program|programme|relations)|footfall`)],
  ['revops', 'RevOps, CRM & data', rx(String.raw`rev(enue)? ?ops|revenue operations|sales operations|sales ops|crm|data (manager|lead|director|analyst)|database|marketing operations|martech|automation`)],
  ['commercial', 'Sales, commercial & BD', rx(String.raw`\bsales\b|commercial|business development|\bbd\b|\bbdm\b|revenue|account (manager|executive|director)|key account|partnerships?|\bgrowth\b|new business|client acquisition`)],
  ['marketing', 'Marketing & comms', rx(String.raw`marketing|demand gen|brand (manager|director|lead)|digital|communications|\bcomms\b|\bpr\b|public relations|content marketing|campaign|social media|email|seo|media relations`)],
  ['portfolio', 'Event / portfolio leadership', rx(String.raw`(event|events|show|exhibition|conference|congress|portfolio|brand|festival|summit|expo|programme|program|group) director|portfolio|show director|event director|publisher|\bgm\b|general manager`)],
  ['content', 'Content, programme & speakers', rx(String.raw`conference producer|producer|content|programme|program manager|speaker|agenda|research|editor|journalist|curator`)],
  ['clientservices', 'Client / exhibitor services', rx(String.raw`customer success|client success|client services|customer service|account management|exhibitor services|sponsor (services|relations|success|delivery)|client relations|customer experience`)],
  ['operations', 'Event operations & production', rx(String.raw`operations|\bops\b|logistics|production|project manag|event (manager|coordinator|planner|executive|lead|specialist)|events? (manager|coordinator)|venue|delivery|onsite|registration manager|travel`)],
  ['creative', 'Creative, design & tech', rx(String.raw`design|creative|art director|developer|engineer|\bit\b|technology|technical|\bav\b|audio|video|photograph|software|web`)],
  ['support', 'Finance, HR & admin', rx(String.raw`financ|accountant|accounting|controller|\bhr\b|human resources|talent|recruit|people (partner|manager|director)|payroll|legal|counsel|admin|office manager|procurement`)],
];

const FN_POINTS = { sponsorship: 36, commercial: 32, audience: 32, marketing: 27, portfolio: 30, revops: 24, leadership: 32, content: 12, clientservices: 12, operations: 8, creative: 2, support: -6, other: 4 };
const SEN_POINTS = { 1: 42, 2: 34, 3: 22, 4: 10, 5: 0, 0: 8 };

const ANGLE = {
  sponsorship: 'Seller side: outbound that fills the sponsor & exhibitor pipeline',
  commercial: 'Seller side: outbound that fills the sponsor & exhibitor pipeline',
  audience: 'Buyer side: outbound that brings in delegates, visitors & hosted buyers',
  marketing: 'Buyer side: outbound to grow audience/delegates alongside marketing',
  portfolio: 'Both sides: outbound system for sponsors and for buyers on their events',
  leadership: 'Both sides: a full outbound engine for sponsors + delegates/buyers',
  revops: 'Systems: Clay/CRM data, enrichment and sequencing infrastructure',
  content: 'Speaker & content outreach; ask for an intro to the commercial lead',
  clientservices: 'Sponsor retention/upsell data; route to the commercial lead',
  operations: 'Route to the commercial or marketing lead',
  creative: 'Route to the commercial or marketing lead',
  support: 'Not a buyer: skip unless the company is tiny',
  other: 'Check the profile for their actual role',
};

function sizeBand(c) {
  const n = c?.employees_on_linkedin ?? null;
  const s = String(c?.size ?? '');
  const lo = Number((s.match(/([\d,]+)/) ?? [])[1]?.replace(/,/g, '') ?? NaN);
  const est = n ?? (Number.isFinite(lo) ? lo : null);
  if (est == null) return 'unknown';
  if (est <= 10) return 'micro';
  if (est <= 50) return 'small';
  if (est <= 200) return 'mid';
  return 'large';
}

/** p: { headline, name }, company: stored company row (size, employees_on_linkedin) */
/** the parts of a headline ("A | B • C"), each without "at <company>" and without the company's own name */
function segments(headline, companyName) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const co = String(companyName ?? '').replace(/\s*[-–|].*$/, '').trim();
  return String(headline ?? '')
    .split(/\s*[|•·]\s*|\s+\/\/\s+/)
    .map((s) => s.split(/\s(?:at|@)\s/i)[0])
    .map((s) => (co.length > 3 ? s.replace(new RegExp(esc(co), 'ig'), '') : s).replace(/\s+(of|for|-|,)\s*$/i, '').trim())
    .filter((s) => s.length > 1)
    .slice(0, 5);
}
const levelOf = (s) => {
  for (const [lvl, label, re] of SENIORITY) if (re.test(s)) return [lvl, label];
  return [0, 'Unknown'];
};
const fnOf = (s) => {
  for (const [key, label, re] of FUNCTIONS) if (re.test(s)) return [key, label];
  return null;
};

export function classifyPerson(p, company = {}) {
  const headline = String(p.headline ?? '');
  const segs = segments(headline, company.name);
  // seniority: the strongest role named anywhere in the headline ("Marketing Leader | Managing Director" is an
  // MD), except that a junior first role ("Junior Producer") stays junior
  let [sen, senLabel] = levelOf(segs[0] ?? '');
  let best = segs[0] ?? '';
  if (sen !== 5) {
    for (const s of segs) {
      const [l, lab] = levelOf(s);
      if (l && l !== 5 && (!sen || l < sen)) [sen, senLabel, best] = [l, lab, s];
    }
  }
  const title = best || titleOf(headline);
  // function: from the role that set the seniority, then the first part, then any part
  let fn = fnOf(best) ?? fnOf(segs[0] ?? '') ?? segs.map(fnOf).find(Boolean) ?? null;
  // a bare "Director" / "Partner" / "Head" with no area means running the company
  if (!fn && sen === 1) fn = ['leadership', 'Company leadership'];
  if (!fn && sen === 2 && /^(director|executive director|partner|managing partner|head|general manager|gm)$/i.test(best.trim())) fn = ['leadership', 'Company leadership'];
  if (!fn) fn = ['other', 'Unclear from the title'];
  // a founder/CEO who also names a function ("Founder & Sales Director") still counts as leadership
  if (sen === 1 && !['sponsorship', 'commercial', 'audience', 'marketing'].includes(fn[0])) fn = ['leadership', 'Company leadership'];

  const band = sizeBand(company);
  let score = SEN_POINTS[sen] + FN_POINTS[fn[0]];
  const why = [];
  if (sen === 1 && (band === 'micro' || band === 'small')) { score += 14; why.push('owner of a small company: decides and buys'); }
  if (sen === 1 && band === 'large') { score -= 10; why.push('C-suite of a large company: hard to reach, better via a director'); }
  if (sen === 2 && ['sponsorship', 'commercial', 'audience', 'marketing', 'portfolio', 'revops'].includes(fn[0]) && (band === 'mid' || band === 'large')) { score += 8; why.push('owns the budget in a larger company'); }
  if (sen === 5) why.push('junior or assistant role');
  score = Math.max(0, Math.min(100, score));

  const owns = ['sponsorship', 'commercial', 'audience', 'marketing', 'portfolio', 'leadership', 'revops'].includes(fn[0]);
  let fit;
  if (sen === 1 || (sen === 2 && owns)) fit = 'Decision-maker';
  else if ((sen === 3 && owns) || (sen === 2 && !owns && fn[0] !== 'support')) fit = 'Champion';
  else if ((sen === 4 && owns) || (sen === 3 && ['content', 'clientservices', 'operations'].includes(fn[0])) || (sen === 0 && owns)) fit = 'Influencer';
  else fit = 'Low priority';
  if (fit === 'Low priority' && sen === 0 && band === 'micro') fit = 'Influencer';

  const angle = ANGLE[fn[0]];
  const standing = `${senLabel === 'Unknown' ? 'Level unclear' : senLabel} · ${fn[1]}`;
  return { title, seniority: sen, seniority_label: senLabel, function: fn[0], function_label: fn[1], fit, angle, standing, score, size_band: band, fit_why: why };
}

export const FIT_ORDER = ['Decision-maker', 'Champion', 'Influencer', 'Low priority'];

// ---------------------------------------------------------------- network archetypes (connect strategy)
// Who might link you to many event companies. Hypotheses to be ranked by measured acceptance and uplift.
export const ARCHETYPES = {
  events_recruiter: 'Events recruiter',
  association: 'Association / community',
  event_tech_sales: 'Event-tech sales',
  sponsorship_bd: 'Sponsorship / BD at an organiser',
  gtm_agency: 'GTM / agency operator',
  target_employee: 'Target-company employee',
  other: 'Other',
};
const cats = (c) => String(Array.isArray(c?.categories) ? c.categories.join(',') : c?.categories ?? '');
export function archetypeOf(headline, company = {}) {
  const hl = String(headline ?? '');
  const ctx = `${hl} ${company.name ?? ''} ${company.industry ?? ''} ${company.type_label ?? company.type ?? ''}`;
  const sales = /\b(sales|business development|BDM?|BDR|SDR|account (executive|manager|director)|partnerships?|partner manager|commercial|revenue)\b/i;
  const k = (key) => ({ key, label: ARCHETYPES[key] });
  if (/recruit|talent (acquisition|partner)|headhunt|executive search/i.test(hl) && /event|exhibition|hospitality|conference|meetings|MICE/i.test(ctx)) return k('events_recruiter');
  if (/\b(association|society|federation|chamber|council|institute)\b|community (lead|manager|builder|director)|membership (director|manager)/i.test(hl)
    || /association|non-?profit|chamber|federation/i.test(`${company.type_label ?? ''} ${company.company_type ?? ''} ${company.name ?? ''}`)) return k('association');
  if (sales.test(hl) && (/E/.test(cats(company)) || /event (tech|technology|app|platform)|ticketing|registration|badg|lead retrieval|virtual event|hybrid event|venue|AV\b|audio.?visual|software|SaaS/i.test(ctx))) return k('event_tech_sales');
  if (/sponsor|exhibit(ion|or)? sales|delegate sales|partnerships?|commercial/i.test(hl) && (/[AB]/.test(cats(company)) || /organi[sz]er|conference|summit|expo|exhibition|events?\b/i.test(ctx))) return k('sponsorship_bd');
  if (/\bGTM\b|go.to.market|rev ?ops|demand gen|growth (marketing|lead|hacker)|outbound|lead gen|appointment setting|agency (owner|founder)|fractional (cmo|cro)/i.test(hl)) return k('gtm_agency');
  if (company.tier === 'target' || company.tier === 'secondary') return k('target_employee');
  return k('other');
}
