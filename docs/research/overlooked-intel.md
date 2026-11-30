# The overlooked-information edge: what it is, what it found on our top 10, and how to bring it into the system

Written 2026-11-25. Evidence: 11 sourced research questions (`data/research/edge-research.json`) and a pilot on the 10 approved accounts (`data/research/edge-pilot.json`). Pilot facts were read by a search tool from public-record mirrors and are marked "confirm at the register" in the dossiers; they are leads to verify, not proof.

## 1. What counts as "overlooked but decisive"
The research is consistent: the facts that move a cold outreach are the ones a company is **legally or financially accountable for**, or that **show change over time**, because they describe what the company actually does, not what it says. Ranked for our market:

1. **Who really controls the company and what changed:** directors, persons with significant control, partners, appointments and resignations. Tells us who decides, and a change is a timing trigger.
2. **Financial health:** filed accounts (turnover, profit, net assets), late filings, charges (loans). Tells us whether there is budget and what pressure they are under.
3. **Change on their own site over time:** sponsor logos added or dropped, empty tiers, new pricing or "contact us" in place of prices, speaker withdrawals, exhibitor counts year on year. The strongest event-specific demand signal there is.
4. **Full text of job adverts** for sales and partnership roles: the tools named, the process they are fixing, the urgency, who the hiring manager is. Better than the job title we store now.
5. **Technology and marketing set-up:** the event app, CRM and email platform, advertising pixels, email authentication. Shows how mature they are and where we fit.
6. **Reviews and sentiment** from exhibitors and attendees, counted by distinct reviewers across at least three sources before it counts as a pain.
7. **Second-order connections:** who their sponsors, partners, speakers and rivals are, who recently joined or left, and which of those connect to us. Warm paths reply at 20–40% against 1–3% cold.
8. **Person-level facts:** tenure, previous employer, talks and podcasts, a recent post about a problem; used only when professional, recent and verified.

## 2. What the pilot found on our top 10 (real examples)
| Account | Overlooked fact | Why it matters |
| --- | --- | --- |
| E-commerce Berlin Expo | 2025 revenue PLN 15.1m and net profit PLN 3.05m (about 20% margin); a co-founder withdrew as partner in June 2025 and a family foundation joined | It is far from a small struggling show: profitable, self-funded, with budget. Our "three co-founders" description was out of date |
| B2B Growth Expo | The registered sole director and controlling person is Sanjeev Mishra; the site names other people as CEO and director. Uses Swapcard and runs Meta advertising; net assets £260,841 | The real decision-maker may not be the person we are targeting; knowing they advertise tells us they already pay for demand |
| Smart Retail Tech Expo | Two new directors were appointed the day before the Finelight Group deal was announced | New decision-makers (the new owner's people) in post this month |
| Responsible Packaging Expo | Two Fortem directors left in February 2026, one of them the founder of the company that runs Smart Retail Tech; net assets only £40k | Leadership has changed; the portfolio may be moving. Find out who runs it before approaching |
| FOOD FORWARD Summit | Corporation incorporated November 2024; board of three named people | The decision body is the board (including the CEO). We had written "registered charity" without a source for this entity; it is a federal not-for-profit, and charity status is not established (playbook section 8) |
| Mind Body Spirit Festival | Micro-entity (no turnover filed); email authentication in monitor-only mode | Small and independent; sensible emails from us will not be filtered |
| Humanoids Summit | Uses Whova; one possible registry match, probably the wrong ALM Ventures | Needs a more careful match before we use anything |
| Others | Private Healthcare Conference and Conference Partners International: no usable accounts figures found (micro or not published) | Absence is itself informative: small and private |

Page-change history (Wayback) mostly timed out in the pilot and is not yet proven.

## 3. Where each type comes from, and what it costs us
| Information | Source | Cost / effort | Reliability | Fits our system as |
| --- | --- | --- | --- | --- |
| Directors, PSC, accounts, charges | Companies House (free official API, needs a free key), Irish CRO, Corporations Canada, Polish KRS, US state registers | Medium: one adapter per country; the UK adapter covers 4 of our 10 | High when read from the register itself; the search-tool reading we used is medium | A monthly "registry" collector writing signals and facts per account |
| Page changes | Our own weekly snapshots of sponsor, exhibitor, team and price pages (we already fetch them) plus the Wayback index for history | Medium: store a text hash and a short diff per page | High (we see the page ourselves) | A "changes" signal type: logo added or removed, tier changed, exhibitor count moved |
| Job advert text | LinkedIn jobs tab (we already open it) and company career pages | Small to medium: keep the description, extract tools, verbs, urgency | Medium to high | Fields on the job record; a "hiring signal" with evidence |
| Technology and email set-up | Public home page and DNS (no login, no LinkedIn) | Small: a detector script, already prototyped | High | Facts on the account (event app, ads, CRM, DMARC) |
| Advertising | Meta and LinkedIn ad libraries | Small to medium | Medium (run dates, not spend) | A "paying for demand" flag |
| Reviews | 10times, Google, Trustpilot, Glassdoor, exhibitor comments | Medium; low volume for small events | Low to medium | A themes list with counts, shown only when at least three sources agree |
| Second-order links | Our sponsor, speaker and rival lists plus the people we are connected to | Small (largely built: sponsor gap, orgs table) | Medium | A "warm path" line on the brief |
| Person facts | Our fact sheets, plus talks and podcasts | Built; extend | Medium | Person sheet and the "first conversation" brief |

## 4. How it would live in the system
- **One place to read it:** an **Edge card** at the top of each account's brief with at most five dated, sourced facts ("what a competitor would not know"), each with a confidence mark (confirmed at source, read by search tool, unverified) and a "verify" link.
- **Better ranking:** timing triggers (director change, new owner, sponsor churn, new advert for a sales role) feed the Focus fast lane we already built; decision-maker identification feeds who we invite first.
- **Honesty rule from the research:** no source, no claim. Every fact keeps its source and date, and nothing is quoted to a prospect unless it is marked confirmed.
- **Limits to keep:** business and role facts about companies and their officers, not private lives; respect site terms and robots rules; honour any request to stop contact. (One line, not a workstream.)

## 5. Options for what to build (pick any)
| | Option | Effort | What we get | Suggested order |
| --- | --- | --- | --- | --- |
| E1 | **Technology and email detector** for all Focus and Watch accounts | small (about half a day) | Event app, ads, CRM, DMARC facts for 200 accounts at no LinkedIn cost | 1 |
| E2 | **Registry collector, UK first** (Companies House API) | medium | Officers, controlling person, accounts, charges, with change alerts; covers B2B Growth Expo, Fortem, Mind Body Spirit, Private Healthcare, Business Show Media | 2 |
| E3 | **Page-change tracker** on sponsor, exhibitor, team and price pages | medium | Sponsor churn and new-tier signals, the strongest event-specific trigger | 3 |
| E4 | **Job advert text capture** for sales and partnership roles | small to medium | Tools, process and urgency, plus the hiring manager | 4 |
| E5 | **Edge card on the brief** that gathers the above into five facts per account | small once E1–E4 exist | The decisive page the team reads before contact | with E2 |
| E6 | Other registers (Ireland, Canada, Poland, US) | medium each | Covers the rest of the top 10 | later |
| E7 | Ad-library and review collectors | small to medium each | Nice to have | later |

## 6. Decisions for you
- Which of E1 to E7 to start (my order: E1, E2 with E5, then E3, E4).
- A free Companies House API key is needed for E2: the team registers it at developer.company-information.service.gov.uk and I add it to `data/secrets.json`.
- Whether the Edge card replaces the long dossier as the first thing the team reads (suggested: yes, with the dossier one click away).

## 7. Build log
- **E1 (done 2026-11-25):** `src/accounts/techstack.js`. Technology, event platform, advertising pixels and email set-up from the home page and DNS; facts on each account. Shown on the Edge card.
- **E3 (done):** `src/accounts/pagechange.js`. Weekly text snapshots of up to 8 key pages (sponsors, exhibitors, partners, team, pricing, schedule); a change needs two looks, so the first pass stores a baseline. Added or removed sponsor names and changed lines become dated signals.
- **E4 (built, untested live):** `src/accounts/jobtext.js` and a step in the LinkedIn research lane: for team-approved Focus accounts only, read the advert text of up to two commercial roles (one page view each). It runs when such a role is open; today few of the approved accounts have one.
- **E2 (built, waiting for a key):** `src/accounts/registry.js` and `config/registry.json`. Reads the official Companies House API (officers, controlling persons, accounts, charges). It needs a free key from developer.company-information.service.gov.uk, saved in `data/secrets.json` as `companies_house`. Numbers for four accounts are listed; the first read checks the registered name before the number is trusted. Name searches only propose candidates.
- **E5 (done):** the **Edge card** on each account's brief, with how each line was read.
- **Lane:** `src/accounts/edgelane.js`, run by the conductor every 6 minutes, 4 accounts a round, approved Focus first.
