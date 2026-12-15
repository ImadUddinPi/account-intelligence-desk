// Sharper generic fallback wordings (used when an account has no written copy). Connection already accepted:
// no thanks, no "I work with"; an observation, one easy question; step 2 gives something; step 3 closes cleanly.
import { readFileSync, writeFileSync } from 'node:fs';
const f = new URL('../../config/outreach.json', import.meta.url);
const c = JSON.parse(readFileSync(f, 'utf8'));
const T = {
  seller: {
    1: ['{first}, quick one on {company}: when a sponsor signs, is it usually a rebook or a new name? I build the new-name side for organisers. Is that a gap for you?', '{first}, which is harder to fill at {company} right now: sponsor packages or exhibitor space?'],
    2: ['{first}, a pattern worth testing at {company}: {insight}. Want the list-building steps in three lines?'],
    3: ['{first}, closing the loop so I am not a pest. If new sponsor pipeline is not a priority this season, ignore this. If it is, reply "sponsors" and I will send the breakdown.'],
  },
  buyer: {
    1: ['{first}, where do the best delegates at {company} come from today: campaigns, partners, or direct outreach?', '{first}, is audience growth at {company} marketing-led, or does someone also reach out to buyers one by one?'],
    2: ['{first}, a pattern worth testing at {company}: {insight}. Want a one-page breakdown of how I would run it?'],
    3: ['{first}, last note. If delegate acquisition is sorted this year, ignore this. If it is not, reply "delegates" and I will send what is working for other event teams.'],
  },
  both: {
    1: ['{first}, I build outbound for both sides of an event. Which is the bigger push at {company} right now: sponsors or audience?', '{first}, if you could fix one thing at {company} this year, new sponsors or more of the right delegates?'],
    2: ['{first}, a pattern across organisers: {insight}. Worth 15 minutes to see if it holds for {company}?'],
    3: ['{first}, last note. If outbound is not on the agenda at {company} this season, ignore this. If it is, reply "setup" and I will show you how I would run it.'],
  },
  systems: {
    1: ['{first}, I build the data and outbound layer for event companies (CRM, enrichment, sequencing). What does {company} run for sponsor and delegate prospecting today?'],
    2: ['{first}, one gap I keep seeing: {insight}. Is that wired into the CRM at {company}, or still manual?'],
    3: ['{first}, last note. If the prospecting stack at {company} is in good shape, great. If it ever needs a hand, reply and I will take a look.'],
  },
  supplier: {
    1: ['{first}, where do most new client projects at {company} come from: referrals and repeat clients, or do you go out and find them?', '{first}, is new business at {company} mostly word of mouth, or does someone prospect actively?'],
    2: ['{first}, the best leads for event suppliers are brands that just announced an event or a launch, and almost nobody reaches them in time. Want me to show how I would find them for {company}?'],
    3: ['{first}, last note. If the pipeline at {company} is full for the season, great. If you want more new clients from outbound later, reply and I will send how I would do it.'],
  },
  supplier_route: {
    1: ['{first}, I have one specific idea for whoever brings in new clients at {company}. Who would that be?'],
    2: ['{first}, is there someone at {company} I should send this to? A name is plenty.'],
    3: ['{first}, last note. Good luck with the season at {company}.'],
  },
  route: {
    1: ['{first}, I have one specific idea for whoever brings in new sponsors at {company}. Who would that be?', '{first}, is sponsor and delegate pipeline something your commercial team at {company} runs in-house?'],
    2: ['{first}, is there someone at {company} I should send this to? A name is plenty.'],
    3: ['{first}, last note. Good luck with the next event at {company}.'],
  },
};
for (const [g, steps] of Object.entries(T)) for (const [s, list] of Object.entries(steps)) { c.templates[g] ??= {}; c.templates[g][s] = list; }
writeFileSync(f, JSON.stringify(c, null, 2) + '\n');
const max = Math.max(...Object.values(T).flatMap((x) => Object.values(x).flat().map((t) => t.length)));
console.log('written; longest template', max, 'chars (with placeholders)');
