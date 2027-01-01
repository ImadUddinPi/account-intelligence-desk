// One search in the open web for the enrichment: Serper (Google), Exa when that is used up or down. Counted with the search
// lanes' own monthly limits. Only names and web addresses of companies are ever sent, never a person's name.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import * as as from '../accounts/store.js';
import { exaPost, hasExa } from '../exa.js';

const json = (rel) => { try { return JSON.parse(readFileSync(path.join(root, rel), 'utf8')); } catch { return {}; } };
const month = () => new Date().toISOString().slice(0, 7);
as.db.exec('CREATE TABLE IF NOT EXISTS search_usage (month TEXT, provider TEXT, n INTEGER, PRIMARY KEY (month, provider))');
const used = (p) => as.db.prepare('SELECT n FROM search_usage WHERE month = ? AND provider = ?').get(month(), p)?.n ?? 0;
const count = (p) => as.db.prepare('INSERT INTO search_usage (month, provider, n) VALUES (?,?,1) ON CONFLICT(month, provider) DO UPDATE SET n = n + 1').run(month(), p);
/** searches left this month: { serper, exa } */
export function left() {
  const cfg = json('config/accounts.json').search ?? {};
  return { serper: json('data/secrets.json').serper ? Math.max(0, (cfg.monthlyCap ?? 1800) - used('serper')) : 0, exa: hasExa() ? Math.max(0, (cfg.exaMonthlyCap ?? 600) - used('exa')) : 0 };
}
let resting = 0; // Serper said no: not asked again for a while

/** [{ title, url, text }] */
export async function find(q, { n = 10 } = {}) {
  const l = left();
  if (l.serper > 0 && Date.now() > resting) {
    for (const wait of [0, 2500]) {
      if (wait) await new Promise((ok) => setTimeout(ok, wait));
      const r = await fetch('https://google.serper.dev/search', { method: 'POST', headers: { 'X-API-KEY': json('data/secrets.json').serper, 'content-type': 'application/json' }, body: JSON.stringify({ q, num: n, autocorrect: false }), signal: AbortSignal.timeout(20000) }).catch(() => null);
      if (r) count('serper');
      if (r?.ok) return ((await r.json()).organic ?? []).map((x) => ({ title: x.title ?? '', url: x.link, text: [x.title, x.snippet].filter(Boolean).join('. ') }));
      if (r?.status === 400) break; // this one question is not allowed: the next one may be
      if (r && [401, 402, 403].includes(r.status)) { resting = Date.now() + 30 * 60000; break; }
    }
  }
  if (l.exa > 0) {
    const r = await exaPost('search', { query: q, type: 'auto', numResults: n, contents: { text: { maxCharacters: 1200 } } }).catch(() => null);
    if (r) count('exa');
    if (r?.ok) return ((await r.json()).results ?? []).map((x) => ({ title: x.title ?? '', url: x.url, text: [x.title, x.text].filter(Boolean).join('. ') }));
  }
  return [];
}
