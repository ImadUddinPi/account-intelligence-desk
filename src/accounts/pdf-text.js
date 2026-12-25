// The text of a simple PDF (exhibitor listings that show organisers publish), one line per text row. Plain Node: only
// deflate streams and literal or hex strings with a one-byte encoding are read. Anything fancier gives an empty list.
import { inflateSync } from 'node:zlib';

const unescape = (s) => s.replace(/\\([nrtbf()\\]|[0-7]{1,3}|\r?\n)/g, (m, c) => (/^[0-7]/.test(c) ? String.fromCharCode(parseInt(c, 8)) : { n: '\n', r: '', t: ' ', b: '', f: '', '(': '(', ')': ')', '\\': '\\' }[c] ?? ''));
const hex = (s) => Buffer.from(s.replace(/\s+/g, ''), 'hex').toString('latin1');

// two-byte glyph numbers of the standard Windows fonts: the printable ASCII letters sit 29 below their character code
const glyphs = (t) => (/^(?:\0[\s\S])+$/.test(t) && t.length % 2 === 0 ? t.replace(/\0([\s\S])/g, (m, c) => (c.charCodeAt(0) >= 3 && c.charCodeAt(0) <= 97 ? String.fromCharCode(c.charCodeAt(0) + 29) : '')) : t);

export function pdfLines(buf) {
  const raw = Buffer.from(buf).toString('latin1');
  const out = [];
  for (const m of raw.matchAll(/stream\r?\n/g)) {
    const from = m.index + m[0].length;
    const to = raw.indexOf('endstream', from);
    if (to < 0) continue;
    let s;
    try {
      s = inflateSync(Buffer.from(raw.slice(from, to), 'latin1')).toString('latin1');
    } catch {
      continue;
    }
    if (!/\bT[jJ]\b/.test(s)) continue;
    const rows = new Map(); // baseline -> [[x, text]]
    let x = 0;
    let y = 0;
    for (const t of s.matchAll(/([-\d.]+) ([-\d.]+) T[dD]\b|(?:[-\d.]+ ){4}([-\d.]+) ([-\d.]+) Tm\b|\bBT\b|((?:\[(?:\((?:\\.|[^\\)])*\)|<[^>]*>|[^\]])*\]\s*TJ)|(?:(?:\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>)\s*(?:Tj|'|")))/g)) {
      if (t[0] === 'BT') [x, y] = [0, 0];
      else if (t[1] !== undefined) [x, y] = [x + Number(t[1]), y + Number(t[2])];
      else if (t[3] !== undefined) [x, y] = [Number(t[3]), Number(t[4])];
      else {
        const text = [...t[5].matchAll(/\(((?:\\.|[^\\)])*)\)|<([0-9A-Fa-f\s]+)>/g)].map((p) => (p[1] !== undefined ? glyphs(unescape(p[1])) : glyphs(hex(p[2])))).join('');
        const k = Math.round(y);
        if (!rows.has(k)) rows.set(k, []);
        rows.get(k).push([x, text]);
      }
    }
    for (const [, r] of [...rows].sort((a, b) => b[0] - a[0])) out.push(...r.sort((a, b) => a[0] - b[0]).map((c) => c[1].replace(/\s+/g, ' ').trim()).filter(Boolean));
  }
  return out;
}
