// What can be wanted from an enrichment, for the panel on the deal page and for the part that does the work (src/enrich/run.js):
// one list of choices, one way to read them, one estimate. No Node and no page in here.
//   clean(options)          the choices with everything missing or impossible put right
//   pick(sample, options)   the rows it is for
//   lacks(row, what)        does this row still miss it?
//   estimate(sample, options, sources)   { rows, minutes, searches, clay, blitz, claude }
export const ROLES = [
  { id: 'events', name: 'Events and sponsorship', titles: ['Events', 'Event Manager', 'Sponsorship', 'Exhibitions', 'Field Marketing', 'Trade Show'] },
  { id: 'marketing', name: 'Marketing and brand', titles: ['Marketing', 'Brand', 'Communications'] },
  { id: 'region', name: 'Runs the region', titles: ['Country Manager', 'Country Director', 'Managing Director', 'General Manager', 'Regional Director', 'Regional Manager', 'Area Manager'] },
  { id: 'partners', name: 'Partnerships', titles: ['Partnership', 'Partnerships', 'Alliances'] },
  { id: 'sales', name: 'Sales', titles: ['Head of Sales', 'Sales Director', 'Director of Sales', 'VP of Sales', 'VP Sales', 'Vice President of Sales', 'Vice President Sales', 'Commercial Director', 'Chief Commercial', 'Chief Revenue', 'Business Development Director', 'Director of Business Development', 'Head of Business Development', 'Sales Manager'] },
  { id: 'chief', name: 'Founder or chief executive', titles: ['Chief Executive', 'CEO', 'Founder', 'President', 'Owner'] },
];
export const LEVELS = [{ id: 'any', name: 'Anybody' }, { id: 'manager', name: 'Manager and up' }, { id: 'head', name: 'Head, director and up' }];
export const DEPTHS = [
  { id: 'quick', name: 'Quick', does: 'Databases and one search each. Nothing is read or judged, so take it as a first look.' },
  { id: 'careful', name: 'Careful', does: 'Also reads their websites and searches the web. Claude chooses the people, and every fact is looked up on its page.' },
  { id: 'deep', name: 'Deep', does: 'Researches the companies in pairs, with more searches and pages for each. For the few that matter.' },
];
export const WHICH = [{ id: 'top', name: 'The marked ones' }, { id: 'first', name: 'The first' }, { id: 'gaps', name: 'All with a gap' }, { id: 'found', name: 'What Find shows' }, { id: 'all', name: 'Everybody' }];
export const GETS = [
  { id: 'facts', name: 'Company facts', does: 'Website, LinkedIn page, size, industry and head office' },
  { id: 'people', name: 'People', does: 'Name, job, LinkedIn page, since when, and why them' },
  { id: 'emails', name: 'Work emails', does: 'For the people on the list, each with how sure it is' },
  { id: 'reasons', name: 'A reason to write now', does: 'Something that happened lately, with the page it is on' },
  { id: 'fit', name: 'How well they fit', does: 'Strong, fair or weak for this show, and what speaks for it' },
  { id: 'lines', name: 'A first line for each', does: 'What to write to them, made from the reason' },
];
export const THEIRS = [
  { id: 'reasons', name: 'What happened lately' }, { id: 'people', name: 'Who to write to' }, { id: 'more', name: 'More people' }, { id: 'emails', name: 'Emails' }, { id: 'facts', name: 'Company facts' }, { id: 'fit', name: 'How well they fit' }, { id: 'answers', name: 'Your questions' }, { id: 'lines', name: 'First lines' },
];
export const IDEAS = ['Have they sponsored or exhibited at a show like this one before?', 'Do they have an office or team near the show?', 'Are they hiring for events or marketing right now?', 'Did they raise money in the last twelve months?'];
/** what their file shows when nobody has chosen: as it was before there was a choice */
export const SHOWN = ['reasons', 'people'];
export const DEFAULTS = { which: 'first', n: 20, names: [], get: ['people', 'emails'], questions: [], each: 1, roles: ['events', 'marketing', 'region'], level: 'manager', region: '', renew: false, depth: 'careful', sources: { clay: true, blitz: true, web: true, sites: true }, theirs: SHOWN };

const REGIONS = {
  'west africa': ['Nigeria', 'Ghana', 'Senegal', "Côte d'Ivoire", 'Benin', 'Togo', 'Cameroon', 'Mali', 'Liberia', 'Sierra Leone'],
  'east africa': ['Kenya', 'Uganda', 'Tanzania', 'Rwanda', 'Ethiopia'], 'southern africa': ['South Africa', 'Botswana', 'Namibia', 'Zambia', 'Zimbabwe', 'Mozambique', 'Angola', 'Mauritius', 'Malawi'], 'north africa': ['Egypt', 'Morocco', 'Tunisia', 'Algeria'],
  gulf: ['United Arab Emirates', 'Saudi Arabia', 'Qatar', 'Kuwait', 'Bahrain', 'Oman'], 'middle east': ['United Arab Emirates', 'Saudi Arabia', 'Qatar', 'Kuwait', 'Bahrain', 'Oman', 'Jordan', 'Lebanon', 'Israel', 'Turkey'],
  uk: ['United Kingdom'], 'united kingdom': ['United Kingdom'], ireland: ['Ireland'], nordics: ['Norway', 'Sweden', 'Denmark', 'Finland', 'Iceland'], dach: ['Germany', 'Austria', 'Switzerland'], benelux: ['Netherlands', 'Belgium', 'Luxembourg'],
  usa: ['United States'], us: ['United States'], 'united states': ['United States'], 'north america': ['United States', 'Canada'], canada: ['Canada'], australia: ['Australia'], 'australia and new zealand': ['Australia', 'New Zealand'], 'southeast asia': ['Singapore', 'Malaysia', 'Indonesia', 'Thailand', 'Vietnam', 'Philippines'],
};
REGIONS.africa = ['west africa', 'east africa', 'southern africa', 'north africa'].flatMap((k) => REGIONS[k]);
REGIONS.europe = ['United Kingdom', 'Ireland', 'Germany', 'Austria', 'Switzerland', 'Netherlands', 'Belgium', 'Luxembourg', 'France', 'Spain', 'Portugal', 'Italy', 'Norway', 'Sweden', 'Denmark', 'Finland', 'Poland', 'Czech Republic', 'Hungary', 'Romania', 'Greece'];
const CITY = { lagos: 'Nigeria', abuja: 'Nigeria', nairobi: 'Kenya', accra: 'Ghana', cairo: 'Egypt', 'cape town': 'South Africa', johannesburg: 'South Africa', dubai: 'United Arab Emirates', london: 'United Kingdom', birmingham: 'United Kingdom', manchester: 'United Kingdom', dublin: 'Ireland', toronto: 'Canada', vancouver: 'Canada', montreal: 'Canada', ottawa: 'Canada', 'new york': 'United States', 'las vegas': 'United States', chicago: 'United States', philadelphia: 'United States', orlando: 'United States', singapore: 'Singapore', sydney: 'Australia', melbourne: 'Australia', brisbane: 'Australia', amsterdam: 'Netherlands', berlin: 'Germany', munich: 'Germany', frankfurt: 'Germany', paris: 'France', barcelona: 'Spain', madrid: 'Spain', oslo: 'Norway', stavanger: 'Norway', stockholm: 'Sweden', copenhagen: 'Denmark' };
/** "Nigeria, West Africa" -> { countries: [...], words: ['Nigeria', 'West Africa'] }: where people live, and what their title may say */
export function whereOf(text) {
  const words = String(text ?? '').split(/[,;/]|\band\b/i).map((s) => s.trim()).filter((s) => s && !/^(anywhere|world(wide)?|global)$/i.test(s)).slice(0, 8);
  return { words, countries: [...new Set(words.flatMap((w) => REGIONS[w.toLowerCase()] ?? [w.replace(/\b\p{Ll}/gu, (c) => c.toUpperCase())]))] };
}
/** a first idea of where the people should be, from the city of the show */
export const nearShow = (city) => { const c = CITY[String(city ?? '').toLowerCase().trim()]; if (!c) return ''; const r = ['west africa', 'east africa', 'southern africa', 'north africa'].find((k) => REGIONS[k].includes(c)); return r ? `${c}, Africa` : c; };

const one = (v, list, d) => (list.some((x) => x.id === v) ? v : d);
const some = (v, list, d) => (Array.isArray(v) ? v.filter((x) => list.some((y) => y.id === x)) : d);
export function clean(o = {}) {
  const x = { ...DEFAULTS, ...o };
  return {
    which: one(x.which, WHICH, 'first'), n: Math.min(500, Math.max(1, Math.round(Number(x.n) || 20))), names: (Array.isArray(x.names) ? x.names : []).map(String).slice(0, 500),
    get: some(x.get, GETS, DEFAULTS.get), questions: (Array.isArray(x.questions) ? x.questions : []).map((s) => String(s).replace(/\s+/g, ' ').trim().slice(0, 200)).filter(Boolean).slice(0, 4),
    each: Math.min(5, Math.max(1, Math.round(Number(x.each) || 1))), roles: some(x.roles, ROLES, DEFAULTS.roles).length ? some(x.roles, ROLES, DEFAULTS.roles) : DEFAULTS.roles, level: one(x.level, LEVELS, 'manager'), region: String(x.region ?? '').slice(0, 160), renew: !!x.renew,
    depth: one(x.depth, DEPTHS, 'careful'), sources: Object.fromEntries(Object.entries(DEFAULTS.sources).map(([k, v]) => [k, typeof x.sources?.[k] === 'boolean' ? x.sources[k] : v])), theirs: some(x.theirs, THEIRS, SHOWN),
  };
}
export const rowsOf = (s) => [...s.top, ...s.rest];
export const peopleOf = (r) => r.people ?? (r.contact ? [r.contact] : []);
export function lacks(r, what, o = DEFAULTS) {
  const p = peopleOf(r);
  if (what === 'facts') return !(r.website || r.site) || !r.linkedin || !r.size;
  if (what === 'people') return p.length < (o.each ?? 1);
  if (what === 'emails') return p.length ? p.slice(0, o.each ?? 1).some((x) => !x.email) : true;
  if (what === 'reasons') return !r.reason;
  if (what === 'fit') return !r.fit;
  if (what === 'lines') return !r.first_line && !r.line;
  return false;
}
const misses = (r, o) => o.get.some((g) => lacks(r, g, o)) || o.questions.some((q) => !r.answers?.[q]);
export function pick(s, o) {
  const all = rowsOf(s);
  if (o.which === 'top') return s.top;
  if (o.which === 'first') return all.slice(0, o.n);
  if (o.which === 'gaps') return all.filter((r) => misses(r, o));
  if (o.which === 'found') return all.filter((r) => o.names.includes(r.name));
  return all;
}
/** how much work it is. The seconds are measured ones (docs/design/enrichment.md); what is known already costs nothing */
export function estimate(s, o, src = {}) {
  const rows = pick(s, o);
  const on = (k) => o.sources[k] && src[k]?.ok !== false;
  const n = (what) => (o.get.includes(what) ? rows.filter((r) => lacks(r, what, o) || (o.renew && what === 'people')).length : 0);
  const need = { facts: n('facts'), people: n('people'), emails: n('emails'), reasons: o.depth === 'quick' ? 0 : n('reasons'), fit: n('fit'), lines: n('lines') };
  const deep = o.depth === 'deep';
  const quick = o.depth === 'quick';
  const noSite = rows.filter((r) => !(r.website || r.site)).length;
  const address = need.facts || need.people || need.emails ? noSite : 0;
  const heads = need.emails ? rows.reduce((k, r) => k + Math.max(0, Math.min(o.each, Math.max(peopleOf(r).length, need.people ? o.each : 0)) - peopleOf(r).filter((p) => p.email).length), 0) : 0;
  const asked = quick ? 0 : rows.length * o.questions.length;
  const searches = on('web') ? address + need.emails * (deep ? 3 : 2) : 0;
  const clay = on('clay') ? need.facts + need.people * (quick ? 3 : 4) : 0;
  const claude = Math.ceil(address / 20) + (quick ? 0 : Math.ceil(need.people / 8)) + Math.ceil(need.reasons / (deep ? 2 : 6)) * 1.3 + (asked ? Math.ceil(rows.length / (deep ? 2 : 5)) : 0) + Math.ceil(need.fit / 10) + Math.ceil(need.lines / 8) * 1.5;
  // seconds for each part of the work, in the order it is done
  const by = {
    address: address * 0.6 + (address ? 8 : 0), facts: on('clay') && need.facts ? 8 + need.facts * 0.4 : 0,
    people: need.people ? (on('clay') ? 10 + need.people * 1.1 : need.people * 0.5) + (quick ? 0 : Math.ceil(Math.ceil(need.people / 8) / 5) * 50) : 0,
    emails: need.emails * (quick ? 0.8 : deep ? 3 : 1.8), reasons: Math.ceil(Math.ceil(need.reasons / (deep ? 2 : 6)) / 4) * 150,
    answers: asked ? Math.ceil(Math.ceil(rows.length / (deep ? 2 : 5)) / 4) * (deep ? 150 : 120) : 0, fit: Math.ceil(Math.ceil(need.fit / 10) / 4) * 40, lines: Math.ceil(Math.ceil(need.lines / 8) / 4) * 80,
  };
  const seconds = Object.values(by).reduce((a, b) => a + b, 0);
  return { rows: rows.length, need, by, minutes: Math.max(rows.length ? 1 : 0, Math.ceil(seconds / 60)), searches, clay, blitz: on('blitz') ? heads + (on('clay') ? 0 : need.people * o.each) : 0, claude: Math.ceil(claude) };
}
