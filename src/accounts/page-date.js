// When a public page was published, from the page itself: what its code says, its address, or a date in its text near a given
// line. A search result's date is not proof.
//   publishedOn(page, url, near) -> { on: 'YYYY-MM-DD' | 'YYYY-MM', how: 'code' | 'address' | 'text' } or null
//   dateNear(page, near)         -> the date written closest to that line, or null: what counts on a page that lists many things
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const LOCAL = { januar: 1, februar: 2, märz: 3, maerz: 3, mai: 5, juni: 6, juli: 7, oktober: 10, dezember: 12, januari: 1, februari: 2, maart: 3, mei: 5, augustus: 8, janvier: 1, février: 2, mars: 3, avril: 4, juin: 6, juillet: 7, août: 8, septembre: 9, octobre: 10, novembre: 11, décembre: 12 };
const two = (n) => String(n).padStart(2, '0');
const NAMES = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec|' + Object.keys(LOCAL).join('|');
const num = (m) => LOCAL[m.toLowerCase()] ?? MONTHS.indexOf(m.toLowerCase().slice(0, 3)) + 1;
const real = (y, m, d = 1) => y >= 2015 && y <= new Date().getFullYear() + 1 && m >= 1 && m <= 12 && d >= 1 && d <= 31;

/** every date written out in a line: [{ on }] */
export function datesIn(line) {
  const out = [];
  const put = (y, m, d) => { if (real(+y, +m, d ? +d : 1)) out.push(d ? `${y}-${two(m)}-${two(d)}` : `${y}-${two(m)}`); };
  let t = String(line);
  const take = (re, f) => { t = t.replace(re, (...a) => { f(a); return ' ; '; }); };
  take(/\b(20\d\d)-(\d\d)-(\d\d)/g, (a) => put(a[1], a[2], a[3]));
  take(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\.?\\s+(?:of\\s+)?(${NAMES})\\.?,?\\s+(20\\d\\d)\\b`, 'gi'), (a) => put(a[3], num(a[2]), a[1]));
  take(new RegExp(`(?<!\\p{L})(${NAMES})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(20\\d\\d)\\b`, 'giu'), (a) => put(a[3], num(a[1]), a[2]));
  take(/\b(\d{1,2})\.(\d{1,2})\.(20\d\d)\b/g, (a) => put(a[3], a[2], a[1]));
  take(new RegExp(`(?<!\\p{L})(${NAMES})\\.?,?\\s+(20\\d\\d)\\b`, 'giu'), (a) => put(a[2], num(a[1])));
  return out;
}

export function dateNear(page, near = '') {
  const lines = page?.lines ?? [];
  const key = String(near).split(' | ')[0].slice(0, 40);
  const at = key ? lines.findIndex((l) => l.includes(key)) : -1;
  if (at < 0) return null;
  // the line itself, then the closest one above it, then just below
  for (const i of [at, ...Array.from({ length: 14 }, (_, k) => at - 1 - k), at + 1, at + 2, at + 3]) { const d = datesIn(lines[i] ?? '')[0]; if (d) return d; }
  return null;
}

export function publishedOn(page, url, near = '') {
  const html = page?.html ?? '';
  const code = [
    /<meta[^>]+(?:property|name|itemprop)=["'](?:article:published_time|og:published_time|datePublished|date|dc\.date(?:\.issued)?|dcterms\.(?:date|created)|publish[-_]?date|pubdate|parsely-pub-date|sailthru\.date)["'][^>]*content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name|itemprop)=["'](?:article:published_time|og:published_time|datePublished|date|publish[-_]?date|pubdate|parsely-pub-date)["']/i,
    /"datePublished"\s*:\s*"([^"]+)"/i,
  ];
  for (const re of code) {
    const d = datesIn(html.match(re)?.[1] ?? '')[0];
    if (d) return { on: d, how: 'code' };
  }
  const a = String(url).match(/\/(20\d\d)[/-](0?[1-9]|1[0-2])(?:[/-](0?[1-9]|[12]\d|3[01]))?(?=[/-])/);
  if (a && real(+a[1], +a[2])) return { on: `${a[1]}-${two(a[2])}${a[3] ? `-${two(a[3])}` : ''}`, how: 'address' };
  const text = dateNear(page, near);
  if (text) return { on: text, how: 'text' };
  const t = datesIn(html.match(/<time[^>]+datetime=["']([^"']+)["']/i)?.[1] ?? '')[0];
  return t ? { on: t, how: 'code' } : null;
}
