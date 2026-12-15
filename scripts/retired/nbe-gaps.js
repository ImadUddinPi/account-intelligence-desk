// Targeted sourced questions about National Business Expo that the site did not answer (Exa /answer, public names only).
// Output data/research/nbe-gaps.json.
import { readFileSync, writeFileSync } from 'node:fs';
const key = JSON.parse(readFileSync('data/secrets.json', 'utf8')).exa;
const Q = [
  ['entity', 'Is there a Texas business entity registration (LLC or corporation, with formation date, registered agent or address) for "National Business Expo" or "Houston Business Expo", the Houston, Texas B2B expo organiser founded by Freddy Goerges? Give the exact legal name, state record, and date. Say plainly if no record can be found.'],
  ['eventbrite', 'On Eventbrite, what does the organiser page "National Business Expo" (Houston, Texas) show: number of followers, number of past events, and attendance or ticket counts for the Houston, Austin, Dallas, San Antonio and Bryan College Station business expos in 2025 and 2026? Quote the numbers and the page.'],
  ['press', 'What independent press, chamber of commerce or local business media coverage exists of the National Business Expo / Houston Business Expo in Texas (2020 to 2026): names of outlets, dates, and what they report about attendance, exhibitors and sponsors?'],
  ['asociety', 'What is "A Society", the event sponsorship and live events agency led by Sean Star: its services, notable clients, events and how it relates to National Business Expo in Texas? Give sources and dates.'],
  ['exhibitors2026', 'Which companies exhibited or sponsored at the 2026 Austin Business Expo, Dallas Business Expo, Houston Business Expo, San Antonio Business Expo and Bryan College Station Business Expo run by National Business Expo? List names with the page that shows each.'],
  ['reviews', 'What do exhibitors and attendees say in reviews (Google, Facebook, Reddit, Alignable, Trustpilot, Yelp) about National Business Expo / Houston Business Expo: recurring praise and recurring complaints, with dates and sources?'],
];
const out = {};
for (const [k, q] of Q) {
  try {
    const r = await fetch('https://api.exa.ai/answer', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ query: q, text: false }), signal: AbortSignal.timeout(90000) });
    const j = await r.json();
    out[k] = { q, answer: j.answer ?? '', citations: (j.citations ?? []).slice(0, 6).map((c) => ({ title: c.title, url: c.url, date: c.publishedDate ?? null })) };
    console.log(k, (j.answer ?? '').length, 'chars');
  } catch (e) { out[k] = { q, error: e.message }; console.log(k, 'error', e.message); }
}
writeFileSync('data/research/nbe-gaps.json', JSON.stringify({ at: new Date().toISOString(), out }, null, 1));
