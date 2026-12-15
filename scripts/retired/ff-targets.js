// FOOD FORWARD Summit: target research for its two sales streams, evidence from Exa answers (public pages only).
//   1. host cities: Canadian economic-development agencies and destination organisations that could answer the 2027
//      Host City RFP (expressions of interest close 15 January 2027, C$150K package).
//   2. partners and sponsors: companies seen sponsoring Canadian food-system events (rivals of FOOD FORWARD) plus anchors.
// Output data/research/food-forward/hosts.json and partners.json.
import { readFileSync, writeFileSync } from 'node:fs';
const key = JSON.parse(readFileSync('data/secrets.json', 'utf8')).exa;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ask(q) {
  for (let t = 0; t < 2; t++) {
    try {
      const r = await fetch('https://api.exa.ai/answer', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ query: q, text: false }), signal: AbortSignal.timeout(90000) });
      if (!r.ok) throw new Error('Exa ' + r.status);
      const j = await r.json();
      return { text: String(j.answer ?? '').replace(/\s*\[\d+\]/g, '').trim(), sources: (j.citations ?? []).slice(0, 3).map((c) => c.url) };
    } catch (e) {
      if (t) return { text: '', sources: [], error: e.message };
      await sleep(3000);
    }
  }
}
const HOSTS = [
  ['Edmonton Global', 'Edmonton, Alberta'], ['Calgary Economic Development', 'Calgary, Alberta'], ['Saskatoon Regional Economic Development Authority (SREDA)', 'Saskatoon, Saskatchewan'],
  ['Economic Development Regina', 'Regina, Saskatchewan'], ['Economic Development Winnipeg', 'Winnipeg, Manitoba'], ['Tourism Winnipeg', 'Winnipeg, Manitoba'],
  ['Halifax Partnership', 'Halifax, Nova Scotia'], ['Discover Halifax (Destination Halifax)', 'Halifax, Nova Scotia'], ['Greater Moncton Economic Development', 'Moncton, New Brunswick'],
  ['Invest PEI', 'Prince Edward Island'], ['Québec International', 'Québec City, Quebec'], ['Montréal International', 'Montréal, Quebec'],
  ['London Economic Development Corporation', 'London, Ontario'], ['Guelph Wellington Economic Development', 'Guelph, Ontario'], ['Invest Windsor Essex', 'Windsor-Essex, Ontario'],
  ['Niagara Economic Development', 'Niagara, Ontario'], ['Vancouver Economic Commission', 'Vancouver, British Columbia'], ['Tourism Kelowna and Kelowna Economic Development', 'Kelowna, British Columbia'],
  ['Sudbury and Northern Ontario economic development (Greater Sudbury Development Corporation)', 'Sudbury, Ontario'], ['Chatham-Kent Economic Development', 'Chatham-Kent, Ontario'],
];
const hosts = [];
for (const [org, place] of HOSTS) {
  const a = await ask(`${org} (${place}): (1) what is its agri-food, fisheries or food-processing focus and any events or summits it has hosted or funded; (2) who leads agri-food, sector development, events or business attraction there (names and titles, only if found on its own site or reputable pages); (3) does it have a convention or major event venue it works with? Answer in 4 to 6 short sentences.`);
  hosts.push({ org, place, ...a });
  console.log('host', org, a.text.length);
  await sleep(600);
}
writeFileSync('data/research/food-forward/hosts.json', JSON.stringify(hosts, null, 1));

const EVENTS = ['Arrell Food Summit (Guelph)', 'SIAL Canada (Toronto and Montréal)', 'Food Leadership Summit (Canada)', 'Canadian Food Innovation Network events', 'Food in Canada Food Trends or FoodTech events', 'Atlantic Canada ocean economy and aquaculture conferences (Ocean Supercluster, Aquaculture Canada)', 'Canadian Agri-Food Policy Institute conferences', 'Protein Industries Canada events', 'AgriFood Innovation and Canadian agri-tech conferences (Ag in Motion, Canadian Ag Summit, AgSmart)'];
const partners = [];
for (const e of EVENTS) {
  const a = await ask(`Which companies, banks, retailers, agencies and institutions sponsored or partnered with the most recent edition of ${e}? Name up to 20 organisations, by tier if known, comma separated, no other text.`);
  partners.push({ event: e, ...a });
  console.log('partners', e, a.text.length);
  await sleep(600);
}
writeFileSync('data/research/food-forward/partners.json', JSON.stringify(partners, null, 1));
console.log('done');
