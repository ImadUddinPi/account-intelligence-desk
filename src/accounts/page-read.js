// One public page, fetched politely: a plain request first, Firecrawl when that gives nothing readable (within its
// monthly cap). LinkedIn is never fetched here. Each page is read once per run. Only public addresses go out.
import { scrapeHtml } from '../firecrawl.js';
import { pdfLines } from './pdf-text.js';
import { allLines, pictureLabels, links } from './html-text.js';

const UA = 'Mozilla/5.0 (compatible; account-research)';
const seen = new Map();
const last = new Map(); // host -> time of the last request
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** { ok, url, html, lines, labels, links, via } or { ok: false, why }. thin: true = the page needs rendering and could not be
 *  rendered now, so something missing from it proves nothing. */
export function readPage(url, { render = true } = {}) {
  const k = String(url).split('#')[0];
  if (!seen.has(k)) seen.set(k, read(k, render));
  return seen.get(k);
}
async function read(url, render) {
  if (!/^https?:\/\//.test(url)) return { ok: false, why: 'not a web page' };
  const host = new URL(url).hostname;
  if (/(^|\.)linkedin\.com$/.test(host)) return { ok: false, why: 'a LinkedIn page: open it yourself' };
  const wait = (last.get(host) ?? 0) + 1200 - Date.now();
  last.set(host, Math.max(Date.now(), (last.get(host) ?? 0) + 1200));
  if (wait > 0) await sleep(wait);
  let html = null;
  let why = 'page did not load';
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'en' }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
    if (r.ok && /pdf/i.test(r.headers.get('content-type') ?? '')) {
      const rows = pdfLines(await r.arrayBuffer());
      return rows.length ? { ok: true, url, html: '', lines: rows, labels: [], links: [], via: 'pdf' } : { ok: false, why: 'a PDF whose text could not be read' };
    }
    if (r.ok && /html|text|xml/i.test(r.headers.get('content-type') ?? 'html')) html = (await r.text()).slice(0, 4000000);
    else why = r.ok ? `not a text page (${r.headers.get('content-type')})` : `page answered ${r.status}`;
  } catch (e) {
    why = `page did not load (${String(e.cause?.code ?? e.message).slice(0, 60)})`;
  }
  const made = (h, via) => ({ ok: true, url, html: h, lines: allLines(h), labels: pictureLabels(h), links: links(h, url), via });
  const plain = html ? made(html, 'fetch') : null;
  const thin = !plain || plain.lines.filter((l) => l.length >= 12).length < 15;
  if (thin && render) {
    const h = await scrapeHtml(url).catch(() => null);
    if (h) return made(h.slice(0, 4000000), 'rendered');
  }
  return plain ? { ...plain, thin } : { ok: false, why };
}
