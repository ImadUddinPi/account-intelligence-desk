// One-off research: what top-performing outbound / ABM agencies use, by question. Evidence to data/research/gap-research.json.
import { readFileSync, writeFileSync } from 'node:fs';
const key = JSON.parse(readFileSync('data/secrets.json', 'utf8')).exa;
const Q = [
  ['top-agency', 'What do the top-performing outbound and account-based marketing agencies do differently from average agencies in 2026? Cover research depth, signals, multi-channel sequencing, personalisation, and measurement.'],
  ['signals', 'Which buying signals do the best B2B outbound teams monitor in 2026 (job changes, hiring, funding, tech installs, content engagement, event activity, intent data), which ones convert best, and what tools collect them?'],
  ['sponsorship-sales', 'How do the best teams sell event sponsorship and exhibition space: which outreach tactics, timing, proof, packaging and follow-up work, and what do sponsors say makes them buy or ignore?'],
  ['sponsor-intel', 'Where do top event sales teams and agencies find sponsor and exhibitor prospects: competitor exhibitor lists, sponsor churn, lookalike sponsors, industry directories, spend and budget signals?'],
  ['linkedin', 'What are realistic LinkedIn connection request acceptance rates in 2026 with and without notes, and what raises them (mutual connections, profile quality, relevance, engagement before connecting, timing)?'],
  ['multichannel', 'What multi-channel outbound sequences (email, LinkedIn, phone, video, direct mail) do top B2B agencies use in 2026, and what reply and meeting-booked rates do they achieve for cold outreach to mid-market companies?'],
  ['personalisation', 'How do top outbound teams research accounts so deeply that prospects are surprised how well the sender knows them? Describe the research methods, the types of facts that land, and how they scale it with AI.'],
  ['frontier', 'What frontier or experimental B2B outbound and marketing tactics are working in 2026: AI SDR agents, signal-triggered plays, intent from website visitors, podcast and community-led outreach, give-first assets, original research and benchmarks, video prospecting?'],
  ['event-industry', 'What data sources and intelligence do people selling to the trade show and conference industry use: event databases, UFI and AEO data, exhibitor lists, event tech stacks, calendars, awards, and trade media?'],
  ['offer', 'What offers, guarantees and risk reversals do top outbound agencies use to win meetings with sceptical buyers: pay per meeting, free audits, done-for-you lists, pilots, case studies? What works for a brand-new agency with no case studies?'],
  ['measurement', 'How do top outbound agencies measure and improve: signal-to-reply analysis, experiment design, sample sizes, attribution, weekly reviews, and what leading indicators matter before revenue?'],
  ['champion', 'How do top account-based teams build champions inside target accounts and use mutual connections and warm introductions before approaching decision-makers? What is the evidence on multi-threading and sequencing by seniority?'],
  ['organiser-pains', 'What are the biggest commercial pains of independent event and conference organisers in 2026: sponsor acquisition, rising costs, shorter sales cycles, ROI proof, attendee quality, AI and technology change? What are they hungry to buy?'],
];
const out = {};
for (const [id, q] of Q) {
  for (let t = 0; t < 2; t++) {
    try {
      const r = await fetch('https://api.exa.ai/answer', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ query: q, text: false }), signal: AbortSignal.timeout(90000) });
      const j = await r.json();
      out[id] = { q, answer: j.answer, citations: (j.citations ?? []).map((c) => ({ title: c.title, url: c.url, date: c.publishedDate })) };
      console.log(id, (j.answer ?? '').length);
      break;
    } catch (e) { if (t) console.log(id, 'FAILED', e.message); }
  }
  await new Promise((r) => setTimeout(r, 700));
}
writeFileSync('data/research/gap-research.json', JSON.stringify(out, null, 1));
console.log('done');
