# Deriving an account's ideal sponsor profile and tiering sourced candidates (rules, not judgement)

Built 2026-11-26. Code: `src/accounts/icp.js`; settings: `config/icp.json`; runner: `scripts/icp-tier.js`; output per account: `data/dossiers/<slug>.icp.json` (shown on the brief under "Sponsor gap"). Nothing is typed in per account: the profile is derived from what we hold, and any list of sourced candidates (sponsor gap now; lookalikes, rival exhibitors, speakers' employers, host-city lists next) can be run through the same rules.

## 1. Deriving the profile (`derive(key)`)
Text pool: the account's dossier, tagline and industry, its known sponsor and exhibitor names, signals and news titles, snapshots of its own pages, and what its site says is open for sponsors. From it:
| Part | How it is derived | Example (FOOD FORWARD) |
| --- | --- | --- |
| **Geography** | Country and city mentions, currencies of published prices, and headquarters, weighted; a country with 15% or more of the weight counts. 5 or more countries = "global" (geography then barely separates candidates) | Canada |
| **Sectors** | Keyword hits per sector in `config/icp.json`, as shares; sectors that describe the organiser's own world (events, public sector, education) are left out | agri-food, finance |
| **Capacity** | The lowest published sponsorship tier, converted to USD, mapped to a minimum company size by a band table (an assumption, tunable) | US$7,200 entry tier, about 40+ people |
| **Themes** | Theme words that recur in the text | innovation, AI |
Every derived part keeps its source, and a profile built on a default says so ("assumed default, no prices published").

## 2. Profiling a candidate (`profile(name, icp)`)
One sourced answer per candidate, asked for the ICP's own geography: headquarters, size, sector, presence in the target geography (Yes, No or UNKNOWN with evidence) and event activity. Answers are cached in `data/research/candidate-profiles.json`; sources are kept.

## 3. Scoring and tiers (`score(icp, profile)`)
Weighted parts, from `config/icp.json`: geography 0.30, sector 0.30, capacity 0.20, event activity 0.15, themes 0.05.
- **Geography** counts only if the evidence names the target country ("North America" or a neighbouring country is not enough). Token presence (one employee, exports, a distributor, plans, a partner) scores half and is flagged. Unknown is scored low and never turned into "no".
- **Sector** is the similarity between the account's sector profile and the candidate's own description.
- **Capacity** compares employees with the floor; unknown scores low-neutral.
- **Events:** already sponsors or exhibits in the region (hosting its own event does not count).
- **Tiers:** **A** (score 0.70 or more) needs real presence in the home market, sector fit, size and event activity; **B** (0.45 or more) is plausible with one gap to close; **C** is not now. For an account with a home market, **missing evidence of presence there puts the candidate in C however well it fits otherwise.** Each result lists its reasons and what is missing.

## 4. What the tiers mean for outbound
| Tier | Action |
| --- | --- |
| A | Goes on the account's sponsor outreach list; find the right person in the market (country head, partnerships, sustainability) |
| B | Close the named gap first (confirm a real operation; confirm size or events), then re-tier |
| C | Held; re-checked when the account, the candidate or the evidence changes. Some are international exhibitors rather than sponsors |

## 5. Check against a hand-made judgement (FOOD FORWARD, 34 candidates)
The earlier manual diligence put 5 in A (Tetra Pak, Bimbo, Louis Dreyfus, Novonesis, GEA). The rules put the same five in A plus Almond Board of California (a US marketing board with Canadian staff and event activity), 8 in B and 20 in C. The rules are stricter than the manual pass on presence evidence (Meelunie, Royal Avebe, Amano Enzyme, Profand and others: no named Canadian operation, so C until evidence appears), which is the intended behaviour.

## 6. Limits
- Candidate facts come from sourced search answers; each A should be confirmed on the company's own page before outreach.
- The sector similarity is keyword based; a candidate with an unusual description can score low and should be re-read by a person.
- Capacity bands and weights are assumptions you can change in `config/icp.json`.
