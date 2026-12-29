// A small spreadsheet file (.xlsx) without a dependency: sheets with a heading row, column widths, wrapped text and links.
//   workbook([{ name, note, columns: [[title, width]], rows: [[text | number | { text, url }]] }]) -> Buffer
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

const x = (v) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const col = (i) => String.fromCharCode(65 + i); // up to 26 columns is all a list needs
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/';

function zip(files) {
  const parts = [];
  const central = [];
  let at = 0;
  for (const [name, text] of files) {
    const n = Buffer.from(name);
    const raw = Buffer.from(text, 'utf8');
    const z = deflateRawSync(raw);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8); h.writeUInt16LE(0, 10); h.writeUInt16LE(0x5a21, 12);
    h.writeUInt32LE(crc32(raw), 14); h.writeUInt32LE(z.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); h.copy(c, 6, 4, 30); c.writeUInt32LE(at, 42);
    parts.push(h, n, z);
    central.push(c, n);
    at += h.length + n.length + z.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}

function sheetXml(s) {
  const links = [];
  const cell = (v, r, i, style) => {
    const ref = `${col(i)}${r}`;
    if (v && typeof v === 'object') { links.push([ref, v.url]); return `<c r="${ref}" s="3" t="inlineStr"><is><t xml:space="preserve">${x(v.text)}</t></is></c>`; }
    if (typeof v === 'number') return `<c r="${ref}" s="${style}"><v>${v}</v></c>`;
    return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${x(v)}</t></is></c>`;
  };
  const top = s.note ? 3 : 1; // the note, an empty line, then the headings
  const last = col(s.columns.length - 1);
  const rows = [
    s.note ? `<row r="1" ht="34" customHeight="1">${cell(s.note, 1, 0, 4)}</row>` : '',
    `<row r="${top}" ht="22" customHeight="1">${s.columns.map(([t], i) => cell(t, top, i, 1)).join('')}</row>`,
    ...s.rows.map((r, k) => `<row r="${top + 1 + k}">${r.map((v, i) => cell(v, top + 1 + k, i, 2)).join('')}</row>`),
  ].join('');
  const xml = `${HEAD}<worksheet xmlns="${NS}spreadsheetml/2006/main" xmlns:r="${NS}officeDocument/2006/relationships"><sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane ySplit="${top}" topLeftCell="A${top + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${s.columns.map(([, w], i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${rows}</sheetData>${s.note ? `<mergeCells count="1"><mergeCell ref="A1:${last}1"/></mergeCells>` : ''}${links.length ? `<hyperlinks>${links.map(([ref], i) => `<hyperlink ref="${ref}" r:id="rId${i + 1}"/>`).join('')}</hyperlinks>` : ''}</worksheet>`;
  const rels = links.length ? `${HEAD}<Relationships xmlns="${NS}package/2006/relationships">${links.map(([, u], i) => `<Relationship Id="rId${i + 1}" Type="${NS}officeDocument/2006/relationships/hyperlink" Target="${x(u)}" TargetMode="External"/>`).join('')}</Relationships>` : null;
  return { xml, rels };
}

const border = '<border><left/><right/><top/><bottom style="thin"><color rgb="FFDADDE2"/></bottom><diagonal/></border>';
const align = '<alignment vertical="top" wrapText="1"/>';
const STYLES = `${HEAD}<styleSheet xmlns="${NS}spreadsheetml/2006/main"><fonts count="4"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><u/><sz val="11"/><color rgb="FF3F7A0C"/><name val="Calibri"/></font><font><sz val="11"/><color rgb="FF565B66"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEF9D2"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>${border}</borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="5"><xf/><xf fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf><xf fontId="0" borderId="1" applyBorder="1" applyAlignment="1">${align}</xf><xf fontId="2" borderId="1" applyFont="1" applyBorder="1" applyAlignment="1">${align}</xf><xf fontId="3" applyFont="1" applyAlignment="1">${align}</xf></cellXfs></styleSheet>`;

export function workbook(sheets) {
  const made = sheets.map(sheetXml);
  const R = `${NS}officeDocument/2006/relationships`;
  return zip([
    ['[Content_Types].xml', `${HEAD}<Types xmlns="${NS}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `${HEAD}<Relationships xmlns="${NS}package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${HEAD}<workbook xmlns="${NS}spreadsheetml/2006/main" xmlns:r="${R}"><sheets>${sheets.map((s, i) => `<sheet name="${x(s.name).slice(0, 31)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${HEAD}<Relationships xmlns="${NS}package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${R}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', STYLES],
    ...made.flatMap((m, i) => [[`xl/worksheets/sheet${i + 1}.xml`, m.xml], ...(m.rels ? [[`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, m.rels]] : [])]),
  ]);
}

// ---------------------------------------------------------------- reading one, for a look inside a file the owner saved in Excel
const plainText = (s) => String(s ?? '').replace(/&(?:lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-f]+));/gi, (m, d, h) => (d ? String.fromCodePoint(Number(d)) : h ? String.fromCodePoint(parseInt(h, 16)) : { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' }[m.toLowerCase()] ?? m));
function unzip(buf) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('no zip file');
  const files = new Map();
  let p = buf.readUInt32LE(end + 16);
  let all = 0;
  for (let i = 0; i < buf.readUInt16LE(end + 10); i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('a broken zip file');
    const [how, size, n, x, c, at] = [buf.readUInt16LE(p + 10), buf.readUInt32LE(p + 20), buf.readUInt16LE(p + 28), buf.readUInt16LE(p + 30), buf.readUInt16LE(p + 32), buf.readUInt32LE(p + 42)];
    const name = buf.toString('utf8', p + 46, p + 46 + n);
    const from = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    if (/\.(xml|rels)$/i.test(name)) {
      const raw = buf.subarray(from, from + size);
      const text = (how === 8 ? inflateRawSync(raw, { maxOutputLength: 60e6 }) : raw).toString('utf8');
      if ((all += text.length) > 120e6) throw new Error('too much in it');
      files.set(name, text);
    }
    p += 46 + n + x + c;
  }
  return files;
}
const attr = (s, k) => plainText(s.match(new RegExp(`(?:^|\\s)${k}="([^"]*)"`))?.[1]);
const words = (s) => plainText([...s.replace(/<rPh[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => m[1]).join(''));
const column = (ref) => [...(ref.match(/^[A-Z]+/)?.[0] ?? 'A')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
/** [{ name, hidden, widths, rows: [[text or { text, url }]] }], the sheets in the order of the file */
export function readWorkbook(buf) {
  const f = unzip(buf);
  const book = f.get('xl/workbook.xml');
  if (!book) throw new Error('no Excel file');
  const rels = (name) => new Map([...(f.get(name) ?? '').matchAll(/<Relationship\s([^>]*?)\/?>/g)].map((m) => [attr(m[1], 'Id'), attr(m[1], 'Target')]));
  const shared = [...(f.get('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => words(m[1] ?? ''));
  const target = rels('xl/_rels/workbook.xml.rels');
  return [...book.matchAll(/<sheet\s([^>]*?)\/?>/g)].map((m) => {
    const to = target.get(attr(m[1], 'r:id')) ?? '';
    const file = to.startsWith('/') ? to.slice(1) : `xl/${to}`;
    const x = f.get(file) ?? '';
    const links = rels(file.replace(/([^/]+)$/, '_rels/$1.rels'));
    const url = new Map([...x.matchAll(/<hyperlink\s([^>]*?)\/?>/g)].map((h) => [attr(h[1], 'ref').split(':')[0], links.get(attr(h[1], 'r:id'))]).filter(([, u]) => /^https?:\/\//i.test(u ?? '')));
    const rows = [];
    for (const r of x.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const row = [];
      for (const c of (r[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attr(c[1], 'r');
        const v = c[2]?.match(/<v>([^<]*)<\/v>/)?.[1];
        const text = attr(c[1], 't') === 's' ? shared[Number(v)] ?? '' : attr(c[1], 't') === 'inlineStr' ? words(c[2] ?? '') : plainText(v ?? '');
        const i = ref ? column(ref) : row.length;
        while (row.length < i) row.push('');
        row[i] = text && url.has(ref) ? { text, url: url.get(ref) } : text;
      }
      rows[Number(attr(r[1], 'r') || rows.length + 1) - 1] = row;
    }
    const widths = [];
    for (const c of x.matchAll(/<col\s([^>]*?)\/?>/g)) for (let i = Number(attr(c[1], 'min')); i <= Math.min(200, Number(attr(c[1], 'max'))); i++) widths[i - 1] = Number(attr(c[1], 'width')) || undefined;
    return { name: attr(m[1], 'name'), hidden: /hidden/i.test(attr(m[1], 'state')), widths, rows: Array.from(rows, (r) => r ?? []) };
  });
}
