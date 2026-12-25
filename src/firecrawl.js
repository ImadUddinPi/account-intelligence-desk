// Firecrawl: renders a page the plain fetch could not read (JavaScript-only sites, bot walls) and returns its HTML.
// A fallback only: the callers try an ordinary fetch first and ask here when that gave nothing usable, so credits
// go to the pages that need them. Key in data/secrets.json ({firecrawl}); the monthly cap is
// config/accounts.json search.firecrawlMonthlyCap (default 300) and usage is counted with the other search lanes.
// Only public company and event pages are sent. After a 401/402 the lane rests for 30 minutes. A 429
// (too many at once) is tried once more after the wait it asks for, and only then rests.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from './settings.js';
import * as as from './accounts/store.js';

const json = (rel) => {
  try {
    return JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
  } catch {
    return {};
  }
};
const month = () => new Date().toISOString().slice(0, 7);
let restUntil = 0;

export const used = () => as.db.prepare('SELECT n FROM search_usage WHERE month = ? AND provider = ?').get(month(), 'firecrawl')?.n ?? 0;

/** the page's rendered HTML, or null (no key, cap reached, resting, or the page could not be read) */
export async function scrapeHtml(url, again = true) {
  const key = json('data/secrets.json').firecrawl;
  const cap = json('config/accounts.json').search?.firecrawlMonthlyCap ?? 300;
  if (!key || Date.now() < restUntil || used() >= cap) return null;
  as.db.prepare(`INSERT INTO search_usage (month, provider, n) VALUES (?,?,1) ON CONFLICT(month, provider) DO UPDATE SET n = n + 1`).run(month(), 'firecrawl');
  try {
    const r = await fetch('https://api.firecrawl.dev/v2/scrape', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ url, formats: ['rawHtml'], onlyMainContent: false, timeout: 30000 }),
      signal: AbortSignal.timeout(45000),
    });
    if (r.status === 429 && again) {
      await new Promise((ok) => setTimeout(ok, Math.min(20, Number(r.headers.get('retry-after')) || 8) * 1000));
      return scrapeHtml(url, false);
    }
    if ([401, 402, 429].includes(r.status)) restUntil = Date.now() + 30 * 60000;
    if (!r.ok) return null;
    const j = await r.json();
    return j.success ? (j.data?.rawHtml ?? j.data?.html ?? null) : null;
  } catch {
    return null;
  }
}
