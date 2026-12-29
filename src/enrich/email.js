// Work emails without guessing in the dark. For one company: every address of its own that stands on a public page, and how its
// addresses are built. For one person: their address when it stands there, else the one the pattern gives.
//   learn(domains, { pages, searches, site }) -> { domain, mx, seen: [{ address, url }], pattern, samples, said, url }
//   addressOf(name, learned)                  -> { address, sure, how, url } or null
//     sure: page     it stands on a public page, and it is theirs by its letters
//           likely   built like at least three other addresses of the company, or as nearly all of them are
//           guess    built like one or two others, or as a page about the company says
// Nothing is sent to a mail server to try an address, and no person's name leaves this laptop: only the company's address is
// searched for. An address from Blitz (blitz.js) comes before all of this.
import dns from 'node:dns/promises';
import { readPage } from '../accounts/page-read.js';
import { find } from './web.js';

const BUILD = {
  'first.last': (f, l) => `${f}.${l}`, first: (f) => f, last: (f, l) => l, flast: (f, l) => f[0] + l, 'f.last': (f, l) => `${f[0]}.${l}`, firstl: (f, l) => f + l[0], 'first.l': (f, l) => `${f}.${l[0]}`,
  first_last: (f, l) => `${f}_${l}`, 'first-last': (f, l) => `${f}-${l}`, firstlast: (f, l) => f + l, 'last.first': (f, l) => `${l}.${f}`, lastf: (f, l) => l + f[0],
};
/** mailboxes that belong to a job or a team, not to a person */
const ROLE = /^(info|contact|hello|hi|sales|support|help|helpdesk|press|media|pr|news|marketing|events?|jobs?|careers?|hr|recruit\w*|talent|office|admin|service|services|customer\w*|care|feedback|enquir\w*|inquir\w*|billing|accounts?|accounting|finance|invoices?|legal|privacy|dpo|gdpr|dataprotection|security|abuse|webmaster|postmaster|noreply|no-reply|donotreply|team|partners?|partnerships?|investors?|ir|investor\w*|compliance|complaints?|business|corporate|communications?|general|reception|secretary|newsletter|subscribe|unsubscribe|orders?|shop|store|web|email|mail|name|firstname|lastname|first|last|user|username|example|test|you|your\w*|someone|john\.?doe|jane\.?doe|procurement|suppliers?|vendors?|africa|nigeria|kenya|ghana|southafrica|global|emea|apac)$/i;
/** the made-up names of sites that describe how a company writes its addresses: they show the pattern, they are nobody's */
const EXAMPLE = /^(?:[a-z]|[a-z][._-][a-z]|\w{0,4}[._-]?doe|john[._-]?michael|fir(?:st)?[._-]?(?:last|middle)|(?:john|jane|joe|j|jon)[._-]?(?:doe|smith|d|s)|(?:doe|smith)[._-]?(?:john|jane|j)|(?:first|last|f|l|fn|ln)(?:_?name|_?initial)?(?:[._-]?(?:last|first|f|l|fn|ln)(?:_?name|_?initial)?)?|firstinitiallastname|jdoe|jsmith|janed|johnd|john|jane|flast|lastf|a\.?lee|abc|xyz|xxx+)$/i;
const LETTERS = { ł: 'l', ø: 'o', đ: 'd', ð: 'd', ß: 'ss', æ: 'ae', œ: 'oe', þ: 'th', ı: 'i' };
const EDGE = new Set('dr mr mrs ms miss prof jr sr ii iii iv phd md mba cpa cfa esq pe acca cim arpa nipr mnim eng engr chief barr hon'.split(' '));
const PARTICLE = new Set('van von de del della da di der den la le bin al el st ten ter dos du ben abu'.split(' '));

/** [first, last] in plain letters, or null when an address cannot safely be built from the name */
export function plainName(full) {
  const s = String(full ?? '').replace(/\([^)]*\)|"[^"]*"/g, ' ').split(/[,|]/)[0].toLowerCase().replace(/[łøđðßæœþı]/g, (c) => LETTERS[c]).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/['`’.]/g, (c) => (c === '.' ? ' ' : ''));
  if (/[^a-z\s-]/.test(s) || /[a-z]-[a-z]/.test(s)) return null; // another script, a number, a double name: which part they use is not known
  const w = s.split(/\s+/).filter(Boolean);
  while (w.length && EDGE.has(w[0])) w.shift();
  while (w.length && EDGE.has(w.at(-1))) w.pop();
  if (w.length < 2 || (w.length > 2 && PARTICLE.has(w.at(-2))) || w[0].length < 2 || w.at(-1).length < 2) return null;
  return [w[0], w.at(-1)];
}
const mxOf = new Map();
/** does the domain take mail? */
export const takesMail = (d) => {
  const ask = () => dns.resolveMx(d).then((m) => m.some((x) => x.exchange && x.exchange !== '.'));
  if (!mxOf.has(d)) mxOf.set(d, ask().catch((e) => (['ENODATA', 'ENOTFOUND'].includes(e.code) ? false : ask().catch(() => false)))); // no answer in time is asked again
  return mxOf.get(d);
};

const uncloak = (h) => { try { const k = parseInt(h.slice(0, 2), 16); return h.slice(2).match(/../g).map((x) => String.fromCharCode(parseInt(x, 16) ^ k)).join(''); } catch { return ''; } }; // Cloudflare writes addresses this way
const inText = (t, domains) => [...String(t ?? '').replace(/\s*[[(]\s*at\s*[\])]\s*/gi, '@').replace(/\s*[[(]\s*dot\s*[\])]\s*/gi, '.').matchAll(/([a-z0-9][a-z0-9._%+-]{0,40})@((?:[a-z0-9-]+\.)+[a-z]{2,})/gi)].map((m) => ({ local: m[1].toLowerCase().replace(/^u003e|^x3e|^20/, ''), host: m[2].toLowerCase().replace(/\.$/, ''), at: m.index })).filter((x) => domains.some((d) => x.host === d || x.host.endsWith(`.${d}`)));
/** "[first].[last]@", "{f}{last}@", "first initial + last" on a page that says how a company's addresses are built */
function stated(text) {
  const m = text.match(/[[{(]?\s*(first|last|f|l)(?:[ _]?(name|initial))?\s*[\]})]?\s*([._-]?)\s*[[{(]?\s*(first|last|f|l)?(?:[ _]?(name|initial))?\s*[\]})]?\s*@/i);
  if (!m) return null;
  const part = (w, k) => (!w ? '' : /^(f|l)$/i.test(w) || /initial/i.test(k ?? '') ? w[0].toLowerCase() : w.toLowerCase());
  const k = `${part(m[1], m[2])}${m[3]}${part(m[4], m[5])}`;
  return BUILD[k] ? k : null;
}
/** which patterns can this address be, with a name that stands beside it? */
function shapeOf(local, near) {
  const [a, b, c] = local.split(/[._-]/);
  const sep = local.match(/[._-]/)?.[0];
  if (c || /\d/.test(local)) return null;
  const names = [...near.matchAll(/\b(\p{Lu}[\p{L}'’]+)\s+(?:\p{Lu}\.?\s+)?(\p{Lu}[\p{L}'’]+)\b/gu)].map((m) => plainName(`${m[1]} ${m[2]}`)).filter(Boolean);
  for (const [f, l] of names) for (const [k, make] of Object.entries(BUILD)) if (make(f, l) === local && !(k === 'first' && near.length > 400)) return k;
  if (!sep) return null; // jsmith, john: which it is cannot be told without the name
  if (a.length > 1 && b.length > 1) return sep === '.' ? 'first.last' : sep === '_' ? 'first_last' : 'first-last';
  return a.length === 1 && b.length > 1 && sep === '.' ? 'f.last' : a.length > 1 && b.length === 1 && sep === '.' ? 'first.l' : null;
}

export async function learn(domains, { searches = 1, pages = 0, site = null } = {}) {
  domains = [...new Set(domains.filter(Boolean).map((d) => d.toLowerCase()))];
  const seen = new Map(); // address -> { address, url, near }
  const saidBy = new Map(); // pattern -> { url, share: how many of a hundred, as that page says }
  const take = (text, url) => {
    for (const x of inText(text, domains)) { const address = `${x.local}@${x.host}`; if (!seen.has(address)) seen.set(address, { address, local: x.local, host: x.host, url, near: String(text).slice(Math.max(0, x.at - 160), x.at + 160) }); }
    const k = domains.some((d) => String(text).toLowerCase().includes(d)) ? stated(String(text)) : null;
    const pc = String(text).match(/(?:used|format|time|cases|addresses)[^.%]{0,70}?(\d{1,3}(?:\.\d+)?)\s?%|(\d{1,3}(?:\.\d+)?)\s?% (?:of|for)/i);
    const share = Number(pc?.[1] ?? pc?.[2] ?? 0);
    if (k && (saidBy.get(k)?.share ?? -1) < share) saidBy.set(k, { url, share: share <= 100 ? share : 0 });
  };
  const d = domains[0];
  const asks = [`${d} email address format employees`, `${d} contact email address`, `${d} press contact email marketing events`].slice(0, searches); // anything with "@..." in it is refused by the search service
  for (const hits of await Promise.all(asks.map((q) => find(q, { n: 20 }).catch(() => [])))) for (const h of hits) take(h.text, h.url);
  if (pages && site) {
    const home = await readPage(site, { render: false }).catch(() => null);
    const more = home?.ok ? [...new Set((home.links ?? []).map((l) => l.url ?? l.href ?? l).filter((u) => typeof u === 'string' && /contact|about|team|press|media|news|leader|people|kontakt|impressum/i.test(u) && domains.some((x) => { try { return new URL(u).hostname.endsWith(x); } catch { return false; } })))].slice(0, pages) : [];
    for (const pg of [home, ...await Promise.all(more.map((u) => readPage(u, { render: false }).catch(() => null)))]) if (pg?.ok) {
      take(pg.lines.join('\n'), pg.url);
      take([...pg.html.matchAll(/mailto:([^"'?>\s]+)/gi)].map((m) => decodeURIComponent(m[1].replace(/%(?![0-9a-f]{2})/gi, ''))).join('\n'), pg.url);
      take([...pg.html.matchAll(/data-cfemail="([0-9a-f]+)"/gi)].map((m) => uncloak(m[1])).join('\n'), pg.url);
    }
  }
  const all = [...seen.values()];
  const own = all.filter((x) => !ROLE.test(x.local) && !EXAMPLE.test(x.local));
  const votes = {};
  for (const x of own) { const k = shapeOf(x.local, x.near); x.shape = k; if (k) (votes[`${k}@${x.host}`] ??= []).push(x); }
  const ranked = Object.entries(votes).sort((a, b) => b[1].length - a[1].length);
  const total = ranked.reduce((n, [, v]) => n + v.length, 0);
  let pattern = null; let host = null; let samples = 0; let url = null;
  if (ranked.length && ranked[0][1].length * 3 >= total * 2) { [pattern, host] = ranked[0][0].split('@'); samples = ranked[0][1].length; url = ranked[0][1][0].url; }
  const [said, about] = [...saidBy].sort((a, b) => b[1].share - a[1].share)[0] ?? [];
  if (said && !pattern) { pattern = said; url = about.url; } else if (said && pattern !== said && samples < 3) { if (samples < 2 || about.share >= 70) pattern = null; } // two sources that differ prove nothing
  // the domain their addresses are on: where most of them were seen, else the first that takes mail
  if (!host) { const by = {}; for (const x of all) by[x.host] = (by[x.host] ?? 0) + 1; host = Object.entries(by).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null; }
  if (!host) for (const x of domains) if (await takesMail(x)) { host = x; break; }
  return { domain: host ?? d, mx: await takesMail(host ?? d), seen: all.filter((x) => !EXAMPLE.test(x.local)).map(({ address, url: u }) => ({ address, url: u })), pattern, samples, share: pattern && said === pattern ? about.share : 0, url };
}

export function addressOf(name, k) {
  const n = plainName(name);
  if (!n || !k?.mx) return null;
  const mine = new Set(Object.values(BUILD).slice(0, 1).concat(BUILD.flast, BUILD['f.last'], BUILD.first_last, BUILD['first-last'], BUILD.firstlast, BUILD['last.first'], BUILD.firstl, BUILD.lastf).map((b) => b(...n)));
  const there = k.seen.find((x) => mine.has(x.address.split('@')[0]));
  if (there) return { address: there.address, sure: 'page', how: 'stands on a public page', url: there.url };
  if (!k.pattern) return null;
  const address = `${BUILD[k.pattern](...n)}@${k.domain}`;
  const like = `${k.pattern}, as in ${k.samples} other address${k.samples === 1 ? '' : 'es'} of theirs`;
  const says = `${k.pattern}, as a page about them says${k.share ? ` (${Math.round(k.share)} of 100 of their addresses)` : ''}`;
  return { address, sure: k.samples >= 3 || k.share >= 80 || (k.samples && k.share >= 50) ? 'likely' : 'guess', how: k.samples ? like : says, url: k.url };
}
