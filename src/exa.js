// Exa requests with key failover. Keys live in data/secrets.json: `exa` (primary) and `exa_backup` (array).
// A key that answers 401, 402 or 429 (rejected, out of credit, rate limited) is set aside for 30 minutes and the
// next key is tried, so one exhausted key does not stop the search lane. Same count and error text as before.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from './settings.js';

const benched = new Map(); // key -> time it may be used again
const keys = () => {
  try {
    const s = JSON.parse(readFileSync(path.join(root, 'data', 'secrets.json'), 'utf8'));
    return [s.exa, ...[].concat(s.exa_backup ?? [])].filter(Boolean);
  } catch {
    return [];
  }
};
export const hasExa = () => keys().length > 0;

/** POST to https://api.exa.ai/<endpoint> ('search' or 'answer'); resolves to the Response of the first usable key */
export async function exaPost(endpoint, body, { timeout = 30000 } = {}) {
  const all = keys();
  const ready = all.filter((k) => (benched.get(k) ?? 0) <= Date.now());
  let last = null;
  for (const key of ready.length ? ready : all) {
    last = await fetch(`https://api.exa.ai/${endpoint}`, {
      method: 'POST',
      headers: { 'x-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    if (![401, 402, 429].includes(last.status)) return last;
    benched.set(key, Date.now() + 30 * 60000);
  }
  return last;
}
