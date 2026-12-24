// Deterministic classification of a company from what LinkedIn shows about it (name, tagline, industry,
// About text, specialties). Every label comes with the phrases that produced it (evidence), and nothing is
// presented as verified: confidence is low when only the search-result snippet is known.
// Re-run on every read, so editing the rules here re-classifies the whole store without re-scraping.

const R = (s) => new RegExp(`\\b(?:${s})`, 'gi');

// business type -> phrases that indicate it (strong = says what the company *is/does*)
export const TYPES = {
  organizer: {
    label: 'Direct event organizer',
    re: R("(?:conferences?|exhibitions?|events?|summits?|trade (?:shows?|fairs?)|festivals?|expos?)(?:,? (?:and|&) (?:conferences?|exhibitions?|events?|summits?|trade (?:shows?|fairs?)|festivals?|expos?))? organi[sz]\\w*|organi[sz]\\w*ers? of|we organi[sz]\\w*e|organi[sz]\\w*ing (?:conferences|exhibitions|events|summits|trade|festivals)|exhibition organi[sz]\\w*|trade (?:show|fair) organi[sz]\\w*|congress organi[sz]\\w*|professional conference organi[sz]\\w*|\\bPCO\\b|show organi[sz]\\w*|festival organi[sz]\\w*|producers? of (?:conferences|events|summits|festivals)|portfolio of (?:events|conferences|exhibitions|trade shows|festivals)|(?:annual|flagship) (?:conference|summit|exhibition|expo|festival)|leading (?:conference|exhibition|trade show|events?) (?:organi[sz]\\w*|company)|b2b events? (?:company|organi[sz]\\w*)|events? business|run(?:s|ning)? (?:conferences|exhibitions|summits|trade shows|festivals)|hosts? (?:the )?(?:annual|leading)"),
  },
  agency: {
    label: 'Event management agency',
    re: R("event management (?:company|agency|services|firm)|event planning|event planners?|events? agency|corporate event (?:management|planning|agency)|event management|conference management|meetings? and events|meetings?, incentives|incentive travel|full[- ]service events?|end[- ]to[- ]end event|turnkey event"),
  },
  experiential: {
    label: 'Experiential / brand activation agency',
    re: R("experiential|brand activation|activations?\\b|brand experiences?|live marketing|event marketing agency|immersive (?:experiences?|events?)|pop[- ]ups?|roadshows?|sampling campaigns?|guerrilla marketing|promotional events?|field marketing"),
  },
  production: {
    label: 'Event production company',
    re: R("event production|production company|technical production|audio[- ]?visual|\\bAV\\b|staging|stage design|lighting|sound (?:and|&) light|rigging|led (?:screens?|walls?)|set (?:design|build)|live production|show production|broadcast production"),
  },
  tech: {
    label: 'Event technology company',
    re: R("event (?:technology|tech|platform|software|app|management platform|management software)|registration (?:platform|software|system)|ticketing (?:platform|software|solution|system)|badge printing|lead retrieval|virtual events? platform|hybrid events? platform|attendee (?:engagement|app)|matchmaking platform|check[- ]in (?:app|solution)|event saas"),
  },
  services: {
    label: 'Event service provider',
    re: R("exhibition stands?|exhibition stand (?:design|builder|contractor)|stand build|booth (?:design|builders?|fabrication)|exhibit (?:design|builders?|house)|event staffing|event staff|brand ambassadors|hostess(?:es)?|event logistics|freight forwarding for (?:events|exhibitions)|event furniture|furniture hire|marquees?|tents? (?:hire|rental)|event (?:rentals?|hire)|venue sourcing|venue finding|event security|event catering|exhibition services|event signage|temporary structures"),
  },
};

const ADJACENT = {
  dmc: R('destination management|\\bDMCs?\\b|ground handling|incentive (?:trips|programs?|programmes?)'),
  mice: R('\\bMICE\\b'),
  media: R('media (?:company|group|brand)|publisher|publishing|magazine|b2b media|business media|news (?:site|brand)'),
  association: R('trade association|industry association|professional (?:body|association)|chamber of commerce|membership organi[sz]\\w*ation'),
  pr: R('public relations|\\bPR (?:agency|firm)|communications agency'),
  hospitality: R('hotels?|resorts?|hospitality group|conference centre|conference center|convention cent(?:re|er)|exhibition cent(?:re|er)|venue'),
  travel: R('travel management|corporate travel|tour operator|travel agency'),
  marketing: R('marketing agency|creative agency|advertising agency|digital agency|integrated agency'),
};

const B2B = R("b2b|business[- ]to[- ]business|conferences?|congress(?:es)?|trade (?:shows?|fairs?)|exhibitions?|summits?|corporate|executives?|c-suite|professionals|industry events?|hosted buyers?|delegates|sponsors|exhibitors|associations?|networking events?|seminars?|workshops?|product launches|investor|partner events|awards (?:ceremon|dinner)|enterprise");
const B2C = R("b2c|consumers?|festivals?|concerts?|music|fans?|families|family[- ]friendly|ticket(?:ed|s)? (?:events?|holders)|general public|public events?|food (?:festival|show)|lifestyle|comic[- ]?con|gaming|esports|sports? events?|marathons?|live entertainment|nightlife|parties|weddings?|community events?|cultural events?|shows for the public|visitors");

export const SPECIALIZATIONS = {
  Conferences: R('conferences?|summits?|congress(?:es)?|symposi(?:um|a)|forums?'),
  'Trade shows & exhibitions': R('trade (?:shows?|fairs?)|exhibitions?|expos?\\b|exhibitors'),
  'Corporate events': R('corporate events?|company events?|offsites?|kick[- ]?offs?|team building|gala dinners?|corporate hospitality'),
  'Festivals & concerts': R('festivals?|concerts?|music events?|live music|tours?\\b'),
  'Brand activations': R('activations?|experiential|pop[- ]ups?|roadshows?|sampling|brand experiences?'),
  'Awards': R('awards? (?:ceremon|show|dinner|program)|awards\\b'),
  'Sports events': R('sports? events?|marathons?|tournaments?|races?\\b|esports'),
  'Virtual & hybrid': R('virtual events?|hybrid events?|webinars?|live ?stream'),
  'Incentives & MICE': R('\\bMICE\\b|incentives?|destination management|\\bDMC'),
  'Product launches': R('product launch(?:es)?|launch events?'),
  'Exhibition stands & booths': R('exhibition stands?|booths?|stand build|exhibit design'),
  'AV & production': R('audio[- ]?visual|\\bAV\\b|staging|lighting|production'),
  'Event tech & ticketing': R('ticketing|registration|event (?:app|platform|software|technology)|badges?|lead retrieval'),
  'Weddings & private': R('weddings?|private (?:parties|events)|birthdays?'),
};

// downgrade/exclude rules: [name, regex that triggers, regex that cancels (genuine event business), penalty]
const NEGATIVES = [
  ['wedding-only', R('weddings?|bridal|nikah|mehndi'), R('corporate|conference|exhibition|trade show|brand activation|festival|b2b'), 35],
  ['hotel/venue only', R('hotels?|resorts?|banquet|venue hire|rooms|accommodation'), R('event management|event planning|organi[sz]\\w*e|production|conference organi|exhibition organi|festival'), 25],
  ['restaurant/catering', R('restaurants?|cafe|bistro|catering'), R('event (?:management|planning|production)|festival|conference'), 25],
  ['recruitment', R('recruit(?:ment|ing)|staffing agency|talent acquisition|headhunt'), R('event staff|brand ambassadors|promotional staff|hostess'), 35],
  ['generic digital marketing', R('\\bSEO\\b|social media marketing|web design|website development|digital marketing|performance marketing|PPC|content marketing'), R('events?\\b|experiential|activation|exhibition|conference'), 30],
  ['generic software', R('software development|saas|it services|custom software|app development|cloud'), R('event|ticketing|registration|conference|exhibition'), 30],
  ['education/training only', R('university|school|college|training courses?|e-?learning'), R('conference organi|exhibition|event management|summits?'), 20],
];

const uniq = (a) => [...new Set(a.map((s) => s.toLowerCase().replace(/\s+/g, ' ').trim()))];
const hits = (re, text) => uniq(text.match(re) ?? []);

/** the tier a score falls in; minScore is the caller's cut-off between 'secondary' and 'review' */
export const tierOf = (score, minScore = 45) => (score >= Math.max(70, minScore) ? 'target' : score >= minScore ? 'secondary' : score >= 25 ? 'review' : 'excluded');

/**
 * c: { name, tagline, industry, description, specialties, size, enriched_at }
 * returns { type, type_label, audience, specializations, score, confidence, tier, evidence, negatives, adjacent }
 */
export function classify(c, opts = {}) {
  const industry = (c.industry ?? '').trim();
  const text = [c.name, c.tagline, industry, c.description, c.specialties].filter(Boolean).join(' \n ');
  const nameText = `${c.name ?? ''} ${c.tagline ?? ''}`;
  const evidence = [];
  const typeHits = {};
  for (const [k, t] of Object.entries(TYPES)) {
    const h = hits(t.re, text);
    if (h.length) typeHits[k] = h;
  }
  const adjacent = Object.entries(ADJACENT).filter(([, re]) => hits(re, text).length).map(([k]) => k);
  const eventsIndustry = /events services/i.test(industry);

  // primary type: most distinct phrases wins; organizer beats agency on ties (it is the stronger claim)
  const order = ['organizer', 'agency', 'experiential', 'production', 'tech', 'services'];
  let type = order.filter((k) => typeHits[k]).sort((a, b) => typeHits[b].length - typeHits[a].length || order.indexOf(a) - order.indexOf(b))[0];
  // the page *is* a product -> technology, even when its text talks a lot about the organizers it serves
  if (typeHits.tech && /platform|software|\bapp\b|saas/i.test(nameText)) type = 'tech';
  // a page named like an event ("Hatch Conference", "Arab Conference at Harvard", "Design Week 2026") is an event brand,
  // i.e. run by its organizer
  const eventBrand = /\b(conference|summit|expo|festival|congress|forum|awards|week|fair|show|con)\b(\s+(at|in|of)\s+\S+.*)?\s*(\d{4})?$/i.test((c.name ?? '').trim()) &&
    !/(agency|management|services|company|group|ltd|limited|inc|llc|rentals?|venues?|centre|center|alerts?|series)\b/i.test(c.name ?? '');
  if (eventBrand && (!type || type === 'agency' || (type === 'experiential' && typeHits.experiential.length <= 1))) { // one stray "immersive experience" in an expo's own blurb does not make it an agency
    type = 'organizer';
    typeHits.organizer = [...(typeHits.organizer ?? []), 'event brand page'];
  }
  for (const [k, h] of Object.entries(typeHits)) evidence.push(`${TYPES[k].label}: “${h.slice(0, 4).join('”, “')}”`);
  if (eventsIndustry) evidence.push(`LinkedIn industry: ${industry}`);

  const eventWords = hits(R('events?|conferences?|exhibitions?|expos?\\b|summits?|festivals?|trade shows?|congress|conventions?|activations?|experiential'), text);
  if (!type && (eventsIndustry || eventWords.length >= 2)) type = 'agency'; // event business, flavour unclear
  if (!type && adjacent.length) type = 'adjacent';
  if (type && type !== 'adjacent' && !eventsIndustry && adjacent.length && Object.keys(typeHits).length === 0) type = 'adjacent';

  // score
  let score = 0;
  if (eventsIndustry) score += 30;
  const strong = Object.values(typeHits).reduce((n, h) => n + h.length, 0);
  score += Math.min(strong * 12, 45);
  score += Math.min(eventWords.length * 4, 16);
  if (/events?|conference|expo|summit|festival|exhibition|experiential|activation|congress|production/i.test(nameText)) score += 10;
  if (typeHits.organizer) score += 8;
  const negatives = [];
  for (const [name, re, cancel, pen] of NEGATIVES) {
    if (hits(re, text).length && !hits(cancel, text).length) {
      negatives.push(name);
      score -= pen;
    }
  }
  if (type === 'adjacent') {
    const strongAdj = adjacent.filter((a) => a === 'dmc' || a === 'mice').length;
    score = Math.min(score + Math.min(strongAdj * 25, 45) + (adjacent.length - strongAdj) * 8, 60);
  }
  if (!type) score = Math.min(score, 15);
  score = Math.max(0, Math.min(100, Math.round(score)));
  if (score < 20 && negatives.length) type = 'unrelated';
  if (!type) type = 'unrelated';

  // audience
  const b2b = hits(B2B, text).length;
  const b2c = hits(B2C, text).length;
  let audience = 'Unknown';
  if (b2b && b2c) audience = b2b >= 2 * b2c ? 'B2B' : b2c >= 2 * b2b ? 'B2C' : 'Both';
  else if (b2b) audience = 'B2B';
  else if (b2c) audience = 'B2C';
  if (audience !== 'Unknown') evidence.push(`Audience ${audience}: ${b2b} B2B cue(s), ${b2c} B2C cue(s)`);

  const specializations = Object.entries(SPECIALIZATIONS).filter(([, re]) => hits(re, text).length).map(([k]) => k);
  if (negatives.length) evidence.push(`Downgraded: ${negatives.join(', ')}`);
  if (adjacent.length) evidence.push(`Adjacent signals: ${adjacent.join(', ')}`);

  const enriched = !!c.enriched_at && !!c.description;
  const confidence = !enriched ? 'low' : strong >= 2 && score >= 60 ? 'high' : 'medium';
  const min = opts.minScore ?? 45;
  const tier = tierOf(score, min);
  return {
    type,
    type_label: TYPES[type]?.label ?? (type === 'adjacent' ? 'Adjacent industry participant' : 'Unrelated company'),
    audience,
    specializations,
    score,
    confidence,
    tier,
    evidence,
    negatives,
    adjacent,
  };
}
