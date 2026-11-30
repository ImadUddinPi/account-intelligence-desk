// Writes the network-visibility brief's 7 deliverables to data/visibility/ from the databases (no LinkedIn access).
//   node scripts/visibility-report.js
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../src/settings.js';
import * as ns from '../src/network-score.js';
import * as ps from '../src/people-store.js';
import * as qt from '../src/quota.js';

const out = path.join(root, 'data', 'visibility');
mkdirSync(out, { recursive: true });
const today = new Date().toISOString().slice(0, 10);
const cell = (v) => (v == null || v === '' ? '' : `"${String(v).replace(/"/g, '""')}"`);
const csv = (cols, rows) => '﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n';
const pct = (x) => (x == null ? 'n/a' : `${Math.round(x * 100)}%`);
const v = qt.loadVisibility();
const [cands, k] = await Promise.all([ns.candidates({ limit: 200, includeBelow: false }), ns.kpis()]);

// 1. research (design §2, kept as the static source)
const design = readFileSync(path.join(root, 'docs', 'design', 'network-visibility.md'), 'utf8');
const sec2 = design.slice(design.indexOf('## 2. What we know'), design.indexOf('## 3. Design goals'));
writeFileSync(path.join(out, 'linkedin_visibility_research.md'), `# LinkedIn visibility research\n\nGenerated ${today} from docs/design/network-visibility.md §2 (facts checked 2026-11-19).\n\n${sec2}`);

// 2. strategy
const arch = Object.entries(k.acceptance.archetype).sort((a, b) => (b[1].rate ?? -1) - (a[1].rate ?? -1));
writeFileSync(path.join(out, 'network_expansion_strategy.md'), `# Network expansion strategy\n\nGenerated ${today}. [Observed] unless marked.\n
## Targets\nRegions: ${(v.regions ?? []).join(', ')} (no Asia). Invitations never carry a note.\n
## Scoring weights\n${Object.entries(v.weights ?? {}).map(([a, b]) => `- ${a}: ${b * 100}%`).join('\n')}\n
## Portfolio limits\n- at most ${v.portfolio?.maxPerCompany} per company · ${pct(v.portfolio?.maxCountryShare)} per country · ${pct(v.portfolio?.maxArchetypeShare)} per archetype\n
## Archetypes by measured acceptance (invitations ≥14 days old)\n${arch.length ? arch.map(([a, x]) => `- ${a}: ${x.accepted}/${x.n} (${pct(x.rate)})`).join('\n') : '- none measured yet [Hypothesis: association/community and event-tech sales bridge best into organisers]'}\n
## Sending plan\n- ${v.send?.weekdayTarget?.join('–')} approved invitations per weekday, ${v.send?.weekendTarget?.join('–')} at weekends; caps 25/day and 90/week\n- in place from an open People tab first (no allowance used), otherwise from the profile (invitation share ${v.quota?.plan?.invite}/month)\n- guard: ${k.guard.note}\n`);

// 3. shortlist
writeFileSync(path.join(out, 'candidate_shortlist.csv'), csv(['name', 'profile_url', 'company_name', 'country', 'region', 'archetype_label', 'degree', 'fit', 'score', 'R', 'B', 'A', 'D', 'L', 'confidence', 'reason', 'evidence'],
  cands.list.map((c) => ({ ...c, ...c.factors, evidence: Object.entries(c.evidence).map(([a, b]) => `${a}: ${b}`).join(' | ') }))));

// 4. baseline (cohort day 0 and day 1)
const base = ps.db.prepare(`SELECT r.day, r.company_key, o.* FROM cohort_reads r JOIN vis_obs o ON o.id = r.obs_id WHERE r.day IN (0, 1) ORDER BY r.day, r.company_key`).all();
writeFileSync(path.join(out, 'visibility_baseline.csv'), csv(['day', 'company_key', 'members', 'seen', 'hidden', 'deg1', 'deg2', 'deg3', 'deg3p', 'deg_unknown', 'depth', 'method', 'at'], base));

// 5. experiment tracker
const inv = ps.db.prepare(`SELECT q.*, p.name, p.profile_url FROM connect_queue q LEFT JOIN people p USING (person_key) ORDER BY q.requested_at`).all();
const hid = (ck, day) => ps.db.prepare('SELECT o.hidden FROM cohort_reads r JOIN vis_obs o ON o.id = r.obs_id WHERE r.company_key = ? AND r.day = ?').get(ck, day)?.hidden ?? null;
const lastDay = Math.max(-1, ...Object.keys(k.uplift).map(Number));
writeFileSync(path.join(out, 'experiment_tracker.csv'), csv(['name', 'profile_url', 'source', 'path', 'archetype', 'score', 'state', 'requested_at', 'done_at', 'accepted_at', 'closed_at', 'company_key', 'cohort', 'hidden_day0', 'hidden_latest', 'reason', 'error'],
  inv.map((r) => ({ ...r, hidden_day0: r.company_key ? hid(r.company_key, 0) : null, hidden_latest: r.company_key && lastDay > 0 ? hid(r.company_key, lastDay) : null }))));

// 6. outreach "drafts": no notes are sent (decision 2); the reason line per approved person, for you
const appr = inv.filter((r) => r.source === 'network');
writeFileSync(path.join(out, 'outreach_drafts.md'), `# Outreach notes (not sent)\n\nInvitations go out without a note. These are the reasons each person was approved, for your follow-up after they accept.\n\n${appr.map((r) => `- **${r.name ?? r.person_key}** (${r.state}): ${r.reason ?? ''}`).join('\n') || '_none approved yet_'}\n`);

// 7. executive summary
const q = qt.summary();
writeFileSync(path.join(out, 'executive_summary.md'), `# Executive summary — ${today}\n
## Where it stands [Observed]\n- Experiment: ${k.experiment.startedAt ? `day ${k.experiment.day}, cohort ${k.experiment.cohort} companies` : 'not started (fix the cohort in the Network view)'}\n- Invitations: ${Object.entries(k.invitations).map(([a, b]) => `${a} ${b}`).join(', ') || 'none'}\n- Acceptance (≥14 days old): ${k.acceptance.all.accepted}/${k.acceptance.all.n} (${pct(k.acceptance.all.rate)})\n- Uplift: ${Object.entries(k.uplift).map(([d, u]) => `day ${d}: ${u.unhidden}/${u.hiddenDay0} (${pct(u.rate)})`).join(' · ') || 'no re-check yet'}${k.noise ? ` (noise band, day 0 vs day 1: ${pct(k.noise.rate)})` : ''}\n- Monthly allowance ${q.month}: people ${q.used.people}/${q.plan.people}, invites ${q.used.invite}/${q.plan.invite}, re-checks ${q.used.recheck}/${q.plan.recheck}, reserve ${q.used.reserve}/${q.plan.reserve}\n- Candidates available: ${cands.total}\n
## Negative signals\n- pending > ${v.send?.flagPendingAfterDays} days: ${k.negative.oldPending.length}\n- not accepted (left Sent): ${k.negative.closed}\n- weekly invitation limit hit: ${k.negative.limitHit ? 'yes' : 'no'}\n- guard: ${k.guard.note}\n
## Next actions\n1. Approve the top candidates in the Network view (they go out ${v.send?.weekdayTarget?.join('–')} a weekday).\n2. ${k.experiment.startedAt ? 'Let the re-checks run on their days.' : 'Start the experiment (fix the cohort) once ≥15 companies qualify.'}\n3. Review people pending over ${v.send?.flagPendingAfterDays} days.\n4. After day 28: join one events-industry group by hand and press "I joined one events group today".\n
Attribution: uplift is observational; privacy changes, groups or LinkedIn ranking can also change what is visible.\n`);

console.log(`wrote 7 files to ${out}: ${cands.list.length} candidates, ${inv.length} invitations, ${base.length} baseline rows`);
