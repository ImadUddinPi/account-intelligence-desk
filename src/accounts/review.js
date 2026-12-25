// Weekly review (docs/design/account-coverage.md §10, Phase F): what works, with honest sample sizes.
//   acceptance by role slot, tier, wave and experiment arm (Beta posterior with a 90% interval, prior 0.3 × 10);
//   days to acceptance; Focus ladder movement over the week (daily snapshots); the allocator's mix against plan.
// Nothing is "declared" below 30 decided invitations per group. No LinkedIn pages.
//   GET /accounts/review  (src/web.js)
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const DAY = 86400000;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const MIN_DECIDED = 30;

/** Beta posterior for yes/no with prior mean p0 and weight k: { mean, lo, hi } (normal approximation) */
export function beta(yes, no, p0 = 0.3, k = 10) {
  const a = yes + p0 * k;
  const b = no + (1 - p0) * k;
  const mean = a / (a + b);
  const sd = Math.sqrt((a * b) / ((a + b) ** 2 * (a + b + 1)));
  return { mean, lo: Math.max(0, mean - 1.645 * sd), hi: Math.min(1, mean + 1.645 * sd) };
}

export async function review() {
  const [ladder, as, al] = await Promise.all([fresh('accounts/ladder.js'), fresh('accounts/store.js'), fresh('accounts/allocator.js')]);
  const cfg = al.config();
  const r = await ladder.compute({ include: 'all' });
  const now = Date.now();
  const log = new Map(as.db.prepare('SELECT person_key, tier, wave, slot, arm, at FROM allocator_log ORDER BY at').all().map((x) => [x.person_key, x]));
  // every invitation at an account, old enough to judge (3+ days), with its groups
  const inv = [];
  for (const a of r.accounts)
    for (const p of a.people) {
      if (!p.invited_at || !['accepted', 'pending', 'unanswered', 'unknown', 'not_accepted'].includes(p.state)) continue;
      const l = log.get(p.person_key);
      inv.push({ slot: p.slot, tier: l?.tier ?? (a.tier === 'explore' ? 'explore' : `${a.tier} (before the allocator)`), wave: l?.wave ? `wave ${l.wave}` : 'before the allocator', arm: l?.arm ?? null, state: p.state, age: (now - new Date(p.invited_at).getTime()) / DAY, days: p.accepted_at ? (new Date(p.accepted_at) - new Date(p.invited_at)) / DAY : null, at: p.invited_at });
    }
  const judged = inv.filter((x) => x.age >= 3);
  const group = (key) => {
    const m = new Map();
    for (const x of judged) {
      const g = key(x);
      if (g == null) continue;
      if (!m.has(g)) m.set(g, { yes: 0, no: 0, open: 0 });
      const s = m.get(g);
      if (x.state === 'accepted') s.yes++;
      else if (x.state === 'pending' || x.state === 'unknown') s.open++;
      else s.no++;
    }
    return [...m].map(([g, s]) => ({ group: g, ...s, sent: s.yes + s.no + s.open, rate: s.yes + s.no + s.open ? s.yes / (s.yes + s.no + s.open) : null, post: beta(s.yes, s.no + s.open * 0.5, cfg.prior, cfg.priorWeight), decided: s.yes + s.no })).sort((a, b) => b.sent - a.sent);
  };
  const days = inv.map((x) => x.days).filter((d) => d != null).sort((a, b) => a - b);
  // Focus ladder: now vs 7 days ago
  const week = new Date(now - 7 * DAY).toLocaleDateString('sv-SE');
  const focusKeys = new Set(r.accounts.filter((a) => a.tier === 'focus').map((a) => a.company_key));
  const snapDay = as.db.prepare('SELECT max(day) d FROM account_snapshots WHERE day <= ?').get(week)?.d ?? null;
  const before = snapDay ? new Map(as.db.prepare('SELECT company_key, stage FROM account_snapshots WHERE day = ?').all(snapDay).map((x) => [x.company_key, x.stage])) : new Map();
  const nowStages = r.stages.map((_, i) => r.accounts.filter((a) => focusKeys.has(a.company_key) && a.stage === i).length);
  const thenStages = r.stages.map((_, i) => [...focusKeys].filter((k) => (before.get(k) ?? null) === i).length);
  const moved = r.accounts.filter((a) => focusKeys.has(a.company_key) && before.has(a.company_key) && before.get(a.company_key) !== a.stage).map((a) => ({ name: a.name, from: before.get(a.company_key), to: a.stage }));
  // the allocator's mix over the last 7 days against the plan
  const ps = await fresh('people-store.js');
  const mixMap = {};
  for (const q of ps.db.prepare("SELECT reason FROM connect_queue WHERE reason LIKE 'allocator: %' AND requested_at >= ?").all(new Date(now - 7 * DAY).toISOString())) {
    const t = q.reason.match(/^allocator: ([a-z]+)/)?.[1];
    if (t) mixMap[t] = (mixMap[t] ?? 0) + 1;
  }
  const mixRows = Object.entries(mixMap).map(([tier, n]) => ({ tier, n }));
  const mixTotal = mixRows.reduce((t, x) => t + x.n, 0);
  return {
    at: new Date().toISOString(), stages: r.stages, totals: { invited: inv.length, last7: inv.filter((x) => x.age < 7).length, judged: judged.length, accepted: inv.filter((x) => x.state === 'accepted').length, medianDays: days.length ? days[Math.floor(days.length / 2)] : null },
    bySlot: group((x) => x.slot), byTier: group((x) => x.tier), byWave: group((x) => x.wave), byArm: group((x) => x.arm),
    ladder: { now: nowStages, then: thenStages, since: snapDay, moved },
    mix: { total: mixTotal, rows: mixRows, plan: cfg.shares },
    pAccept: al.learnAccept(r.accounts, cfg),
  };
}

export async function html() {
  const v = await review();
  const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);
  const table = (title, rows, note = '') => `<section><h2>${title}</h2>${rows.length ? `<table><tr><th>Group</th><th class="n">Sent</th><th class="n">Accepted</th><th class="n">No</th><th class="n">Open</th><th class="n">Raw rate</th><th>Estimate (90% range)</th><th>Verdict</th></tr>${rows.map((g) => `<tr><td>${esc(g.group)}</td><td class="n">${g.sent}</td><td class="n">${g.yes}</td><td class="n">${g.no}</td><td class="n">${g.open}</td><td class="n">${pct(g.rate)}</td><td><span class="rng"><i style="left:${g.post.lo * 100}%;width:${Math.max(1, (g.post.hi - g.post.lo) * 100)}%"></i><b style="left:${g.post.mean * 100}%"></b></span> ${pct(g.post.mean)} <span class="mute">(${pct(g.post.lo)}–${pct(g.post.hi)})</span></td><td class="mute">${g.decided >= MIN_DECIDED ? 'enough data' : `too early (${g.decided}/${MIN_DECIDED} decided)`}</td></tr>`).join('')}</table>${note}` : '<p class="mute">No invitations in this view yet.</p>'}</section>`;
  const mixPlan = Object.entries(v.mix.plan);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Weekly review</title>
<style>
:root { --bg:#f4f5f7; --card:#fff; --ink:#18202c; --mute:#5d6878; --line:#e1e5eb; --accent:#0a66c2; --soft:#e8f1fb; --none:#e9ecf0; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg:#0f1217; --card:#181d25; --ink:#e7eaf0; --mute:#9aa5b5; --line:#29303b; --accent:#62acff; --soft:#17283d; --none:#232a35; } }
:root[data-theme="dark"] { --bg:#0f1217; --card:#181d25; --ink:#e7eaf0; --mute:#9aa5b5; --line:#29303b; --accent:#62acff; --soft:#17283d; --none:#232a35; }
* { box-sizing:border-box; } body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.5 "Segoe UI", system-ui, sans-serif; }
main { max-width:1100px; margin:0 auto; padding:16px 16px 60px; } h1 { font-size:20px; margin:0 0 4px; }
h2 { font-size:12px; text-transform:uppercase; letter-spacing:.06em; color:var(--mute); margin:0 0 10px; }
section { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px 16px; margin-top:14px; overflow-x:auto; }
a { color:var(--accent); text-decoration:none; } .mute { color:var(--mute); font-size:12px; }
table { width:100%; border-collapse:collapse; font-size:13px; } th { text-align:left; color:var(--mute); font-weight:600; font-size:12px; padding:5px 8px; white-space:nowrap; }
td { padding:6px 8px; border-top:1px solid var(--line); } .n { text-align:right; font-variant-numeric:tabular-nums; }
.kpis { display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:10px; margin-top:12px; }
.kpis div { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:10px 12px; color:var(--mute); font-size:12px; } .kpis b { display:block; font-size:22px; color:var(--ink); font-variant-numeric:tabular-nums; }
.rng { position:relative; display:inline-block; width:120px; height:8px; background:var(--none); border-radius:4px; vertical-align:middle; }
.rng i { position:absolute; top:0; height:8px; background:var(--accent); opacity:.35; border-radius:4px; } .rng b { position:absolute; top:-2px; width:2px; height:12px; background:var(--accent); }
.bars { display:grid; grid-template-columns:repeat(8, minmax(0, 1fr)); gap:6px; } .bars div { font-size:12px; color:var(--mute); } .bars b { display:block; font-size:18px; color:var(--ink); }
@media (max-width: 700px) { .bars { grid-template-columns:repeat(4, minmax(0, 1fr)); } }
</style></head><body><main>
<a href="/accounts">← Accounts</a>
<h1>Weekly review</h1><div class="mute">What works, with honest sample sizes. Estimates start from a prior of 30% and move with our own results; a group is judged only from ${MIN_DECIDED} decided invitations. Generated ${new Date(v.at).toLocaleString('en-GB')}.</div>
<div class="kpis">
  <div><b>${v.totals.invited}</b>invitations at accounts</div><div><b>${v.totals.last7}</b>sent in the last 7 days</div>
  <div><b>${v.totals.accepted}</b>accepted</div><div><b>${v.totals.medianDays != null ? v.totals.medianDays.toFixed(1) + ' d' : '—'}</b>median days to accept</div>
  <div><b>${pct(v.pAccept.DM.p)} / ${pct(v.pAccept.CH.p)}</b>P(accept) decision-maker / champion, used by the allocator</div>
</div>
<section><h2>Focus 50 on the ladder${v.ladder.since ? ` (now vs ${esc(v.ladder.since)})` : ' (now; a week-ago comparison appears once snapshots are 7 days old)'}</h2>
<div class="bars">${v.stages.map((s, i) => `<div><b>${v.ladder.now[i]}</b>${esc(s)}${v.ladder.since ? `<br><span>${v.ladder.now[i] - v.ladder.then[i] >= 0 ? '+' : ''}${v.ladder.now[i] - v.ladder.then[i]} this week</span>` : ''}</div>`).join('')}</div>
${v.ladder.moved.length ? `<p class="mute">${v.ladder.moved.map((m) => `${esc(m.name)}: ${esc(v.stages[m.from])} → ${esc(v.stages[m.to])}`).join(' · ')}</p>` : ''}</section>
${table('Acceptance by role', v.bySlot)}
${table('Acceptance by tier', v.byTier)}
${table('Acceptance by wave', v.byWave)}
${table('Experiment: champion first vs decision-maker first (Focus, opening invitation)', v.byArm, '<p class="mute">Each Focus account is fixed to one arm by a hash of its name. The winner becomes the default after the experiment ends (config/accounts.json allocator.experiments).</p>')}
<section><h2>The allocator's mix, last 7 days</h2>${v.mix.total ? `<table><tr><th>Tier</th><th class="n">Chosen</th><th class="n">Share</th><th class="n">Plan</th></tr>${mixPlan.map(([t, s]) => { const n = v.mix.rows.find((x) => x.tier === t)?.n ?? 0; return `<tr><td>${esc(t)}</td><td class="n">${n}</td><td class="n">${pct(n / v.mix.total)}</td><td class="n">${pct(s)}</td></tr>`; }).join('')}</table><p class="mute">Counted from the invitations the daily plan queued. A tier with nobody eligible passes its share on.</p>` : '<p class="mute">The allocator has made no choices yet.</p>'}</section>
</main><script src="/nav.js" defer></script></body></html>`;
}
