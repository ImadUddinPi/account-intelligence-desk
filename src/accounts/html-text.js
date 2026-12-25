// Reading a public web page as text: shared by the page-change watcher (pagechange.js), the copy verifier
// (scripts/verify-copy.js) and the list builder (scripts/build-gap-list.js). Pure functions, no network.
const ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', eacute: 'é', ouml: 'ö', uuml: 'ü', auml: 'ä', pound: '£', euro: '€', middot: '·', hellip: '…', reg: '®', trade: '™', copy: '©' };
export const decode = (s) => String(s).replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d))).replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);

const noCode = (html) => html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>|<svg[\s\S]*?<\/svg>/gi, ' ');
// strip, lines and names feed the page-change watcher, which compares them with stored snapshots: any difference in
// their output would be reported as a change on every site. Do not improve them; add a new function instead.
export const strip = (html) =>
  html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>|<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(nav|header|footer)[\s\S]*?<\/\1>/gi, ' ');
export const lines = (html) =>
  strip(html)
    .replace(/<\/(p|div|li|h\d|tr|section|article|br)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 12 && l.length <= 300);
export const names = (html) => {
  const out = new Set();
  for (const m of html.matchAll(/<img[^>]+alt=["']([^"']{2,60})["']/gi)) if (!/logo$|^logo|banner|hero|image|photo|icon|background/i.test(m[1]) || /sponsor|partner|exhibitor/i.test(m[1])) out.add(m[1].trim());
  return [...out].slice(0, 120);
};

const toLines = (h) =>
  decode(h.replace(/<\/(p|div|li|h\d|tr|td|th|section|article|br|a|option|figcaption)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim());
/** every visible line, short ones and menus included, plus the title and description (for looking something up) */
export const allLines = (html) => [
  ...[...html.matchAll(/<title[^>]*>([\s\S]*?)<\/title>/gi)].map((m) => decode(m[1]).trim()),
  ...[...html.matchAll(/<meta[^>]+(?:name|property)=["'](?:og:)?(?:description|title)["'][^>]*content=["']([^"']+)["']/gi)].map((m) => decode(m[1]).trim()),
  ...toLines(noCode(html)).filter(Boolean),
];
/** every picture label, for looking a name up: alt text, title text, and logo file names */
export const pictureLabels = (html) => {
  const out = new Set();
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    for (const a of m[0].matchAll(/\b(?:alt|title)=(?:"([^"]{2,90})"|'([^']{2,90})')/gi)) out.add(decode(a[1] ?? a[2]).trim());
    const f = m[0].match(/\b(?:data-)?src=["']([^"']+)["']/i)?.[1]?.split(/[?#]/)[0].split('/').pop();
    if (f && !/^data:/.test(f)) out.add(decodeURIComponent(f.replace(/%(?![0-9a-f]{2})/gi, '')).replace(/\.\w+$/, '').replace(/[-_+]+/g, ' ').trim());
  }
  return [...out];
};
/** links as { href, t } */
export const links = (html, baseUrl) => {
  const out = [];
  for (const m of noCode(html).matchAll(/<a\b[^>]*href=(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>/gi)) {
    try {
      out.push({ href: new URL(decode(m[1] ?? m[2]), baseUrl).href, t: decode(m[3].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim() });
    } catch {}
  }
  return out;
};
/** for matching: lower case, no accents, "&" as "and", punctuation as spaces */
export const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/&/g, ' and ').replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
/** company names compared without their legal form */
export const normOrg = (s) => norm(s).replace(/\b(ltd|limited|llc|inc|gmbh|plc|corp|corporation|co|ag|sa|bv|srl|se|kg|company|the)\b/g, ' ').replace(/\s+/g, ' ').trim();
