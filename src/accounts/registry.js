// E2: company registers. UK first, through the official Companies House API (free; key in data/secrets.json as
// "companies_house"). For each registered company number listed for an account in config/registry.json:
//   profile, officers (with appointed / resigned dates), persons with significant control, charges, accounts dates.
// Facts: registry.uk = [{ number, name, status, incorporated, accounts: { last_made_up_to, next_due, overdue }, officers, pscs, charges }]
// Signals (dated, with evidence): registry.officer_change (appointed or resigned in the last 120 days),
// registry.new_owner (new significant-control entry in the last 120 days), registry.accounts_overdue, registry.charge_added.
// Candidates: find(name) searches the register by name for a person to confirm; nothing is chosen automatically.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';

const base = 'https://api.company-information.service.gov.uk';
const keyOf = () => {
  try {
    return JSON.parse(readFileSync(path.join(root, 'data', 'secrets.json'), 'utf8')).companies_house ?? null;
  } catch {
    return null;
  }
};
export const configured = () => !!keyOf();
export const config = () => {
  try {
    return JSON.parse(readFileSync(path.join(root, 'config', 'registry.json'), 'utf8'));
  } catch {
    return { accounts: {} };
  }
};
async function get(p) {
  const k = keyOf();
  if (!k) throw new Error('no Companies House key');
  const r = await fetch(base + p, { headers: { Authorization: 'Basic ' + Buffer.from(k + ':').toString('base64') }, signal: AbortSignal.timeout(20000) });
  if (r.status === 404) return null;
  if (r.status === 429) throw new Error('Companies House rate limit');
  if (!r.ok) throw new Error('Companies House ' + r.status);
  return r.json();
}
const day = (d) => (d ? String(d).slice(0, 10) : null);
const recent = (d, days = 120) => d && Date.now() - new Date(d).getTime() < days * 86400000;

/** candidates for a name, to be confirmed by a person (never auto-picked) */
export async function find(name) {
  const j = await get('/search/companies?q=' + encodeURIComponent(name) + '&items_per_page=8');
  return (j?.items ?? []).map((c) => ({ number: c.company_number, title: c.title, status: c.company_status, created: c.date_of_creation, address: c.address_snippet }));
}

export async function read(number) {
  const [p, o, s, c] = await Promise.all([get(`/company/${number}`), get(`/company/${number}/officers?items_per_page=50`), get(`/company/${number}/persons-with-significant-control?items_per_page=50`).catch(() => null), get(`/company/${number}/charges`).catch(() => null)]);
  if (!p) return null;
  const out = {
    number,
    name: p.company_name,
    status: p.company_status,
    type: p.type,
    incorporated: p.date_of_creation,
    accounts: { last_made_up_to: p.accounts?.last_accounts?.made_up_to ?? null, last_type: p.accounts?.last_accounts?.type ?? null, next_due: p.accounts?.next_due ?? null, overdue: !!p.accounts?.overdue },
    confirmation_overdue: !!p.confirmation_statement?.overdue,
    officers: (o?.items ?? []).map((x) => ({ name: x.name, role: x.officer_role, appointed: day(x.appointed_on), resigned: day(x.resigned_on) })),
    pscs: (s?.items ?? []).map((x) => ({ name: x.name, kind: String(x.kind ?? '').replace('-person-with-significant-control', ''), notified: day(x.notified_on), ceased: day(x.ceased_on), control: (x.natures_of_control ?? []).slice(0, 3) })),
    charges: { total: c?.total_count ?? 0, outstanding: (c?.items ?? []).filter((x) => x.status === 'outstanding').length, latest: day((c?.items ?? [])[0]?.created_on) },
    at: new Date().toISOString(),
  };
  return out;
}

/** dated signals from one read (against what was stored before, when known) */
export function signals(r, prev = null) {
  const out = [];
  const ev = (s) => `${r.name}: ${s} (Companies House ${r.number})`;
  for (const x of r.officers) {
    if (x.resigned && recent(x.resigned)) out.push({ type: 'registry.officer_change', at: new Date(x.resigned).toISOString(), evidence: ev(`${x.name} (${x.role}) resigned ${x.resigned}`) });
    else if (x.appointed && recent(x.appointed)) out.push({ type: 'registry.officer_change', at: new Date(x.appointed).toISOString(), evidence: ev(`${x.name} appointed ${x.role} on ${x.appointed}`) });
  }
  for (const x of r.pscs) if (x.notified && recent(x.notified) && !x.ceased) out.push({ type: 'registry.new_owner', at: new Date(x.notified).toISOString(), evidence: ev(`new person with significant control: ${x.name} (${x.kind}) from ${x.notified}`) });
  if (r.accounts.overdue) out.push({ type: 'registry.accounts_overdue', at: new Date().toISOString(), evidence: ev(`accounts overdue (last made up to ${r.accounts.last_made_up_to ?? 'n/a'})`) });
  if (r.charges.latest && recent(r.charges.latest, 180)) out.push({ type: 'registry.charge_added', at: new Date(r.charges.latest).toISOString(), evidence: ev(`new charge registered ${r.charges.latest}`) });
  return out;
}
