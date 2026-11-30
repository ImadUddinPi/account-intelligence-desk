// The edge lane (docs/research/overlooked-intel.md): collectors that read an account's public footprint outside LinkedIn.
// Called by the conductor every few minutes; each round handles the next few accounts whose data is due:
//   tech      technology and email set-up        (30 days)   src/accounts/techstack.js
//   changes   page snapshots and diffs           (7 days approved Focus, 30 days others)   src/accounts/pagechange.js
//   registry  UK company records                 (7 days; needs the Companies House key)   src/accounts/registry.js
// Approved Focus first, then provisional Focus by rank, then Watch. Nothing here opens a LinkedIn page; Hold applies.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import * as as from './store.js';
import * as rs from './research.js';
import { db as cdb } from '../company-store.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function run({ say = () => {}, max = 4, only = null } = {}) {
  const [te, pc, rg] = await Promise.all([fresh('accounts/techstack.js'), fresh('accounts/pagechange.js'), fresh('accounts/registry.js')]);
  // `only`: company keys to read now whatever their tier or freshness (a deliberate deep look at one account)
  const rows = only ? only.map((k) => ({ company_key: k, tier: 'focus', decision: 'approved' })) : as.db.prepare(`SELECT company_key, tier, decision, rank FROM accounts WHERE tier IN ('focus','watch') AND status = 'active' ORDER BY CASE WHEN decision = 'approved' THEN 0 WHEN tier = 'focus' THEN 1 ELSE 2 END, coalesce(rank, 9999)`).all();
  const regCfg = rg.config();
  let done = 0;
  for (const a of rows) {
    if (done >= max) break;
    const c = cdb.prepare('SELECT name, website FROM companies WHERE company_key = ?').get(a.company_key);
    if (!c?.name) continue;
    const approved = a.decision === 'approved';
    const parts = [];
    // technology and email set-up
    if (c.website && (only || !rs.fresh(a.company_key, 'tech', 30))) {
      try {
        const d = await te.detect(c.website);
        if (d) {
          rs.save(a.company_key, 'tech', { facts: te.facts(d) });
          rs.recordRun(a.company_key, 'tech', { ok: true, summary: (d.stack ?? []).slice(0, 8).join(', ') });
          parts.push(`tech ${d.stack?.length ?? 0} tools`);
        } else rs.recordRun(a.company_key, 'tech', { ok: false, error: 'nothing readable' });
      } catch (e) {
        rs.recordRun(a.company_key, 'tech', { ok: false, error: e.message.slice(0, 120) });
      }
    }
    // page changes
    if (c.website && (only || !rs.fresh(a.company_key, 'changes', approved ? 7 : 30))) {
      try {
        const r = await pc.check(a.company_key, c.website);
        const sigs = r.changes.map((x) => ({ type: x.type, evidence: x.evidence, url: x.url, at: new Date().toISOString(), weight: 0 }));
        rs.save(a.company_key, 'changes', { signals: sigs });
        rs.recordRun(a.company_key, 'changes', { ok: true, pages: r.pages, summary: r.baseline ? 'baseline stored' : `${r.changes.length} changes` });
        parts.push(r.baseline ? `baseline ${r.pages} pages` : `${r.changes.length} changes`);
      } catch (e) {
        rs.recordRun(a.company_key, 'changes', { ok: false, error: e.message.slice(0, 120) });
      }
    }
    // UK registry (only for accounts with a number listed, and only when the key is present)
    const nums = regCfg.uk?.[a.company_key] ?? [];
    if (nums.length && rg.configured() && !rs.fresh(a.company_key, 'registry', 7)) {
      try {
        const reads = [];
        const sigs = [];
        for (const n of nums) {
          const r = await rg.read(n.number);
          if (!r) {
            reads.push({ number: n.number, error: 'not found' });
            continue;
          }
          if (n.expect && !r.name.toUpperCase().includes(n.expect)) r.warning = `name on the register (${r.name}) does not match what we expected (${n.expect}); not used until confirmed`;
          reads.push(r);
          if (!r.warning) sigs.push(...rg.signals(r));
          await sleep(500);
        }
        rs.save(a.company_key, 'registry', { facts: { 'registry.uk': reads }, signals: sigs });
        rs.recordRun(a.company_key, 'registry', { ok: true, summary: `${reads.length} companies, ${sigs.length} signals` });
        parts.push(`registry ${reads.length}`);
      } catch (e) {
        rs.recordRun(a.company_key, 'registry', { ok: false, error: e.message.slice(0, 120) });
      }
    }
    if (parts.length) {
      say(`edge: ${a.decision === 'approved' ? 'approved' : a.tier} #${a.rank ?? '-'} ${c.name}: ${parts.join(', ')}`);
      done++;
      await sleep(800);
    }
  }
  return { done };
}
