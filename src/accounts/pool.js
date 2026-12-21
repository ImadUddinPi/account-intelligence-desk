// The research pool (docs/design/account-coverage.md §3.1): the ~200 events companies most worth researching for
// "need of an outbound agency" — organisers first, in NA/EU/AU, sensible size, no vertical over 30% of the pool.
// Pure: reads companies.db through company-store; no pages.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
export const config = () => JSON.parse(readFileSync(path.join(root, 'config', 'accounts.json'), 'utf8'));

const VERTICALS = {
  energy: /solar|storage|renewabl|energy|ev charg|hydrogen|wind|power|oil|gas|utilit/i,
  health: /health|pharma|medtech|medical|hospital|clinical|biotech|life science|dental|care\b/i,
  tech: /\bai\b|artificial intelligence|cloud|cyber|data|saas|software|digital|tech|blockchain|crypto|web3/i,
  finance: /fintech|banking|payments|insurance|insurtech|finance|investment|wealth|capital market/i,
  people: /\bhr\b|human resources|talent|recruit|workforce|future of work|learning|l&d/i,
  marketing: /marketing|advertising|martech|brand|media|content|influencer/i,
  infrastructure: /rail|highway|construction|infrastructure|transport|logistic|smart cit|property|real estate/i,
  food: /food|drink|beverage|hospitality|restaurant|wine|coffee/i,
  education: /education|edtech|school|universit|student/i,
  retail: /retail|ecommerce|e-commerce|consumer goods|fashion|beauty/i,
};
const GLOBAL = new Map(); // each vertical's pattern, compiled once with the g flag
export function verticalOf(c) {
  const t = `${c.name ?? ''} ${c.tagline ?? ''} ${c.description ?? ''} ${c.specialties ?? ''}`;
  let best = 'general';
  let n = 0;
  for (const [v, re] of Object.entries(VERTICALS)) {
    const k = (t.match(re.global ? re : (GLOBAL.get(re) ?? GLOBAL.set(re, new RegExp(re.source, 'gi')).get(re))) ?? []).length;
    if (k > n) [best, n] = [v, k];
  }
  return best;
}
const employees = (c) => c.employees_on_linkedin ?? Number((String(c.size ?? '').match(/([\d,]+)/) ?? [])[1]?.replace(/,/g, '') ?? NaN);

/** the pool, best first: [{ company, vertical, poolScore }] */
export async function build() {
  const cfg = config().pool;
  const [cs, rg] = await Promise.all([fresh('company-store.js'), fresh('regions.js')]);
  const all = (await cs.allCompanies()).filter((c) => ['target', 'secondary'].includes(c.tier) && cfg.types.includes(c.type) && /\/company\//.test(c.linkedin_url ?? ''));
  const cand = [];
  for (const c of all) {
    if (!rg.inTargetRegions(c, cfg.regions)) continue;
    const n = employees(c);
    if (Number.isFinite(n) && (n < cfg.employees[0] || n > cfg.employees[1])) continue;
    if (c.audience === 'B2C') continue;
    cand.push({ company: c, vertical: verticalOf(c), poolScore: c.score + (cfg.typeBonus?.[c.type] ?? 0) + (c.audience === 'B2B' ? 5 : 0) });
  }
  cand.sort((a, b) => b.poolScore - a.poolScore);
  // variety: no vertical above maxShare of the pool ('general' is exempt: it means "couldn't tell")
  const cap = Math.ceil(cfg.size * (cfg.maxShareOfOneVertical ?? 0.3));
  const per = {};
  const pool = [];
  for (const x of cand) {
    if (pool.length >= cfg.size) break;
    if (x.vertical !== 'general' && (per[x.vertical] ?? 0) >= cap) continue;
    per[x.vertical] = (per[x.vertical] ?? 0) + 1;
    pool.push(x);
  }
  return pool;
}
