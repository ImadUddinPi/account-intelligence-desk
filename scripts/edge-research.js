// Research: which overlooked, public pieces of information about a target company decide a cold outreach, and where they
// come from. Exa answers with sources -> data/research/edge-research.json.
import { readFileSync, writeFileSync } from 'node:fs';
const key = JSON.parse(readFileSync('data/secrets.json', 'utf8')).exa;
const Q = [
  ['overlooked', 'What publicly available but commonly overlooked pieces of information about a target company most often change the outcome of a cold B2B outreach? Think beyond news and job titles: filings, contracts, regulatory records, changes over time, hiring text, reviews, partner pages. Rank the most decisive ones and say why.'],
  ['filings', 'How do top sales and research teams use company filings (Companies House accounts, charity registers, annual reports, grants databases, public tenders) to time and shape outreach? What exactly do they look for: turnover trend, late accounts, charges and loans, director changes, grant income?'],
  ['jobposts', 'What can the full text of a company\'s job postings reveal for outbound sales (tools used, processes, pains, growth plans, who the hiring manager is, urgency)? How do teams extract and use that?'],
  ['changes', 'How do teams track changes on a prospect\'s website over time (pricing pages, sponsor logos, speaker lists, team pages, sold-out notices) using the Wayback Machine or change-detection tools, and which changes are the strongest signals?'],
  ['techstack', 'What does a prospect\'s technology stack (ticketing, event app, CRM, email platform, analytics, advertising pixels, email authentication) reveal that helps outbound, and how is it detected from public pages?'],
  ['reviews', 'How do teams use reviews and sentiment (Glassdoor, Trustpilot, Google reviews, exhibitor and attendee reviews, social comments) to find a prospect\'s real pain, and how reliable is it?'],
  ['eventsignals', 'For selling to event and conference organisers specifically: which overlooked signals show they need sponsors or exhibitors now (sponsor logo churn from last year, empty sponsor tiers, ticket velocity, venue changes, date clashes with rival events, speaker withdrawals, lower exhibitor counts)? How can each be observed from public sources?'],
  ['people', 'Which overlooked facts about the individual buyer (not the company) most improve cold outreach response: tenure in role, previous employer and sponsors they worked with, talks and podcasts, mutual contacts, promotions, posts about a problem? Where is each found and which are ethical and not intrusive?'],
  ['advertising', 'How do teams use ad libraries (Meta Ad Library, LinkedIn Ad Library, Google Ads Transparency) and social posting cadence to judge whether a prospect is spending on demand generation and what they are pushing now?'],
  ['network', 'How do teams use second-order information: who the prospect\'s sponsors, partners, speakers and rival organisers are, who recently left or joined them, and which of those connect to us? How does warm-path mapping change reply rates?'],
  ['ethics', 'What are the legal and ethical limits for using public information in B2B outreach in the UK, EU, Canada and US (data protection, scraping terms, personal data of individuals, legitimate interest)? What should an agency avoid?'],
];
const out = {};
for (const [id, q] of Q) {
  const r = await fetch('https://api.exa.ai/answer', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ query: q, text: false }), signal: AbortSignal.timeout(90000) }).then((x) => x.json()).catch((e) => ({ answer: '', error: e.message }));
  out[id] = { q, answer: String(r.answer ?? '').replace(/\s*\[\d+\]/g, ''), sources: (r.citations ?? []).slice(0, 4).map((c) => ({ title: c.title, url: c.url })) };
  console.log(id, out[id].answer.length);
  await new Promise((r) => setTimeout(r, 600));
}
writeFileSync('data/research/edge-research.json', JSON.stringify(out, null, 1));
console.log('done');
