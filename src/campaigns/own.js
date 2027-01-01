// The owner's own spreadsheet instead of the one built here: a file they changed in Excel goes along with the message exactly as it
// is, byte for byte. It is kept in data/own/ and stands in for the built one wherever that is shown, saved or attached
// (facts.js fileOf, sample.js outbox), until the owner replaces it or goes back to the built one.
//   put(key, name, bytes)   it is the attachment for this company from now on
//   of(key)                 { name, n, added_at, went_at, hidden, sheets } or null; sheets as the page shows them
//   bytes(key)              the file itself
//   went(key)               it went out with a message: the next one does not take it along by itself
//   drop(key)               back to the built one; the owner's file is kept as <name>.before
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const { slugOf } = await fresh('outreach/copyfile.js');
const { readWorkbook } = await fresh('xlsx.js');
const dir = path.join(root, 'data', 'own');
const at = (key, kind) => path.join(dir, `${slugOf(key)}.${kind}`);
export const MOST = 10e6; // bytes

/** columns and rows as the look inside shows them: what stands above the headings is the note */
function shape({ name, rows, widths }) {
  const full = (r) => (r ?? []).filter((v) => (v?.text ?? v ?? '') !== '').length;
  const head = Math.max(0, rows.findIndex((r) => full(r) > 1));
  const wide = Math.max(...rows.map((r) => r.length), 1);
  const text = (v) => String(v?.text ?? v ?? '');
  return { name, note: rows.slice(0, head).map((r) => r.map(text).filter(Boolean).join(' ')).filter(Boolean).join(' ') || null, columns: Array.from({ length: wide }, (_, i) => [text(rows[head]?.[i]), widths[i] ?? 20]), rows: rows.slice(head + 1).filter(full).slice(0, 2000).map((r) => Array.from({ length: wide }, (_, i) => r[i] ?? '')) };
}
export function put(key, name, bytes) {
  if (bytes.length > MOST) return { ok: false, error: 'the file is larger than 10 MB' };
  let book;
  try { book = readWorkbook(bytes); } catch { return { ok: false, error: 'this file could not be read as an Excel file (.xlsx)' }; }
  const sheets = book.filter((s) => !s.hidden && s.rows.length).map(shape);
  if (!sheets.length) return { ok: false, error: 'there is nothing in this file' };
  const file = `${path.basename(String(name ?? '')).replace(/\.xlsx$/i, '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Companies'}.xlsx`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(at(key, 'xlsx'), bytes);
  writeFileSync(at(key, 'json'), JSON.stringify({ name: file, n: Math.max(...sheets.map((s) => s.rows.length)), added_at: new Date().toISOString(), went_at: null, hidden: book.filter((s) => s.hidden).map((s) => s.name), sheets }));
  return { ok: true, name: file };
}
export function of(key) { try { return key && existsSync(at(key, 'xlsx')) ? JSON.parse(readFileSync(at(key, 'json'), 'utf8')) : null; } catch { return null; } }
export const bytes = (key) => readFileSync(at(key, 'xlsx'));
export function went(key) { const o = of(key); if (o) writeFileSync(at(key, 'json'), JSON.stringify({ ...o, went_at: new Date().toISOString() })); }
export function drop(key) {
  if (!of(key)) return { ok: false, error: 'there is no file of yours here' };
  rmSync(at(key, 'xlsx.before'), { force: true });
  renameSync(at(key, 'xlsx'), at(key, 'xlsx.before'));
  rmSync(at(key, 'json'), { force: true });
  return { ok: true };
}
