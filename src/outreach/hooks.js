// The best opening observations we hold for an account, strongest first, and which approved copy has gone out of date
// (docs/outreach/copy-engine-plan.md 4.1, 4.2). Reads the research store and the copy files; writes nothing and never
// rewrites copy. A hook is a pointer for the writer: it becomes a claim, checked at its page, when a message uses it.
import path from 'node:path';
import { readdirSync } from 'node:fs';
import { root } from '../settings.js';
const v = new URL(import.meta.url).search;
const { db } = await import('../accounts/store.js' + v);
const { db: companies } = await import('../company-store.js' + v);
const { readCopy, slugOf } = await import('./copyfile.js' + v);
const { verdict } = await import('./verdict.js' + v);

const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
/** kind -> strength. An opener written from the account's own page, with no hook behind it, counts as PAGE. */
// launch is low although a real first edition is a strong opening: most "inaugural" lines are about something else
export const STRENGTH = { sponsor_change: 5, hiring: 4, launch: 2, pricing: 3, inventory: 3, owner: 3, date: 1, person_post: 4, person_job: 3 };
const PAGE = 2;

const SHORT = /^(buff\.ly|bit\.ly|linktr\.ee|lnkd\.in|t\.co|tinyurl\.com)$/; // a shortener stored as the website is not their site
const hostOf = (u) => { try { const h = new URL(/^https?:/.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, ''); return SHORT.test(h) ? null : h; } catch { return null; } };
const cut = (s, n = 160) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const namesIn = (s) => s.replace(/^(?:added on|removed from) \S+:\s*/i, '').split(',').map((x) => x.replace(/Exhibitor profile image for /i, '').trim()).filter((x) => x.length > 1);
const postedDays = (s) => { const m = s.match(/posted (\d+) (hour|day|week|month)s? ago/i); return m ? Number(m[1]) * { hour: 0, day: 1, week: 7, month: 30 }[m[2].toLowerCase()] : 0; };

/** one stored signal -> a hook, or null when it is too old, too vague or not from their own pages */
function fromSignal(s, own) {
  const at = String(s.at ?? s.seen_at).slice(0, 10);
  const age = (Date.now() - new Date(at)) / DAY;
  const ev = String(s.evidence ?? '').replace(/\s+/g, ' ').trim();
  const theirs = s.url && own && (hostOf(s.url) === own || hostOf(s.url)?.endsWith('.' + own));
  const hook = (kind, says, days, extra = {}) => (age > days ? null : { kind, strength: STRENGTH[kind], says, source: s.url ?? s.source, evidence: cut(ev, 300), at, expires_on: iso(new Date(at).getTime() + days * DAY), ...extra });
  switch (s.type) {
    case 'change.sponsor_added':
    case 'change.sponsor_removed': {
      // only a page that lists companies: a home page also "adds" speakers and headings
      if (!/exhibit|sponsor|partner/i.test(new URL(s.url ?? 'http://x/').pathname)) return null;
      const n = namesIn(ev);
      return n.length ? hook('sponsor_change', `${n.slice(0, 3).join(', ')}${n.length > 3 ? ` and ${n.length - 3} more` : ''} ${s.type.endsWith('added') ? 'appeared on' : 'left'} their ${new URL(s.url).pathname} page`, 45) : null;
    }
    case 'hiring.sponsorship':
    case 'hiring.commercial': {
      const old = postedDays(ev);
      return age + old > 30 ? null : hook('hiring', `They are advertising for: ${ev.replace(/\s*·\s*posted.*$/i, '')}`, 30 - old, { check: 'Find the advert on their own site before using it.' });
    }
    case 'event.launch':
      return theirs || s.source === 'li-posts' ? hook('launch', `Possible first edition or new show: ${cut(ev)}`, 90, { check: 'Read the page: the word may be about something else.' }) : null;
    case 'change.pricing':
      return theirs ? hook('pricing', `Their prices or packages page changed: ${cut(ev)}`, 45) : null;
    case 'urgency.inventory_left':
    case 'urgency.extended_deadline':
    case 'momentum.sold_out':
      return theirs || s.source === 'li-posts' ? hook('inventory', cut(ev), 14) : null;
    case 'registry.new_owner':
    case 'registry.officer_change':
      return hook('owner', cut(ev), 120, { roles: ['dm'] });
    default:
      return null;
  }
}

/** up to `max` hooks for one account, strongest first, newest first within a strength, one per kind */
export function hooksFor(companyKey, { max = 3 } = {}) {
  const own = hostOf(companies.prepare('SELECT website FROM companies WHERE company_key = ?').get(companyKey)?.website ?? '') ;
  const all = db.prepare('SELECT * FROM signals WHERE company_key = ? ORDER BY at DESC').all(companyKey).map((s) => fromSignal(s, own)).filter(Boolean);
  const ev = readCopy(companyKey)?.event;
  if (ev?.starts_on > iso(Date.now())) all.push({ kind: 'date', strength: STRENGTH.date, says: `${ev.name} starts on ${ev.starts_on}`, source: 'the copy file', evidence: ev.starts_on, at: null, expires_on: ev.starts_on });
  const seen = new Set();
  return all.sort((a, b) => b.strength - a.strength || String(b.at).localeCompare(String(a.at))).filter((h) => !seen.has(h.kind) && seen.add(h.kind)).slice(0, max);
}

/** what one person did lately, for a message written to them: { kind, strength, says, source, evidence, at }, or null */
export async function personHook(personKey) {
  const s = (await import('../accounts/personsignals.js' + v)).freshest().get(personKey);
  if (!s) return null;
  const kind = s.type === 'person.new_job' ? 'person_job' : 'person_post';
  return { kind, strength: STRENGTH[kind], says: s.text, source: s.url, evidence: s.text, at: String(s.at).slice(0, 10) };
}

/** approved copy that should be looked at again: [{ key, name, why }] */
export function toRefresh() {
  const out = [];
  for (const f of readdirSync(path.join(root, 'data', 'copy')).filter((x) => x.endsWith('.json'))) {
    const copy = readCopy(f.slice(0, -5));
    if (copy?.version !== 3 || copy.hold || !copy.approved?.ids?.length) continue;
    const { expired, moment } = verdict(copy);
    const why = [];
    if (moment?.passed) why.push('the show has passed: write for the next edition');
    if (expired.length) why.push(`a fact needs checking again (${expired.map((id) => copy.claims.find((c) => c.id === id)?.says).slice(0, 2).join('; ')}): node scripts/verify-copy.js ${slugOf(copy.company_key)}`);
    const openers = Object.values(copy.messages ?? {}).flat().map((m) => STRENGTH[m.opens_with] ?? PAGE);
    const best = hooksFor(copy.company_key, { max: 1 })[0];
    if (best?.at > String(copy.written_at).slice(0, 10) && best.strength > Math.max(PAGE, ...openers)) why.push(`something newer to open with: ${best.says}`);
    if (why.length) out.push({ key: copy.company_key, name: copy.name, why: why.join(' · ') });
  }
  return out;
}
