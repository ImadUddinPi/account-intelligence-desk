# Account assets: what to collect per events company, and why

Goal: for each events company, collect the information that decides **whether to pitch, what to pitch, to whom, and
when**, and that makes the offer concrete enough to be hard to refuse.

## The offer these assets have to feed

The offer is built on the value equation, value = (dream outcome × likelihood) ÷ (time delay × effort). Each asset
below exists to fill one of those terms with the prospect's own facts:

| Term | What the prospect needs to see | Assets that supply it |
| --- | --- | --- |
| Dream outcome | "X qualified sponsor / exhibitor meetings (or delegates) for **your event, before its date**" | Event portfolio and dates, package prices (what one deal is worth) |
| Likelihood | "Here are 25 named companies that sponsor competing shows but not yours" (a free sample) | Their sponsor and exhibitor list, competitor events' sponsor lists, an industry map |
| Time delay | "First meetings within 2–3 weeks, while you still have N weeks to sell" | Next event date, deadline and "stands left" posts |
| Effort | "Done for you, using your existing prospectus and team" | Team composition (who would hand over), outbound maturity (tools and SDRs) |
| Why now | The trigger behind the message | Hiring for sales roles, extended deadlines, new event launches, a new leader in the role |

## What to collect, ranked by value per LinkedIn page view

Cost is LinkedIn pages per company. The daily page budget is shared (about 260). Company pages don't use the monthly
commercial-use allowance. Profile visits do.

### Tier 1: collect for every target or secondary company (about 2–3 LinkedIn pages, plus their website)

1. **Event portfolio and dates.** Event and brand names, city, next date, edition number and how often it runs.
   - Sources: the About page (already read), the company's **Posts** tab, LinkedIn **Events** and affiliated
     showcase pages (event brands often have their own page), and the website's events page.
   - Decides: timing (the best window is 3–9 months before the show), the angle, and the first line ("SolarX London,
     12 Mar: 16 weeks to sell").
2. **Urgency signals in their own posts.** Phrases such as "sponsorship opportunities still available", "only N stands
   left", "early bird extended", "registration extended", "last chance to exhibit" and "call for speakers", against
   "sold out" or "record attendance".
   - Source: the company **Posts** tab (1 page plus scrolls). Reuses the post reader we already have.
   - Decides: need and urgency. An extended deadline means unsold inventory, which is the hottest signal.
3. **Their sponsors and exhibitors.** Companies tagged or thanked in their posts, plus the website's
   `/sponsors`, `/exhibitors` and `/partners` pages.
   - Sources: the same Posts pass (company mentions are links) and a website crawl, which uses no LinkedIn pages.
   - Decides: likelihood. It's the raw material for the "lookalike sponsors you don't have" sample, and it shows who
     their customer is.
4. **Hiring for commercial roles.** Open roles for sponsorship sales, delegate sales, BDM, SDR, marketing executive or
   head of sales.
   - Source: the company **Jobs** tab (1 page). Descriptions also name their tools (HubSpot, Salesforce, Clay).
   - Decides: why now and the effort angle. Hiring for sales means they're short of sales capacity, so we're faster
     than a hire.
5. **Team composition.** Headcount by function (sponsorship sales, audience, marketing, RevOps), the share of the
   company in sales, and whether any SDR or BDR roles exist.
   - Source: already collected from the People tab (`people.db`). Needs **no new pages**, only a summary per company.
   - Decides: the angle. With no SDRs we offer to do it for them; with SDRs we offer to add to the team. A tiny sales
     team relative to the number of events means capacity is the gap.

### Tier 2: collect for the top accounts only, at outreach time

6. **Package prices from the sponsorship prospectus.** Package names, tiers and prices, and stand prices per m².
   - Source: a PDF or page on their website, so no LinkedIn pages.
   - Decides: what one deal is worth, so the offer's return can be put in their numbers ("2 Gold packages pay for the
     campaign").
7. **The decision-maker's profile.** Time in role (new in the last 90 days is a trigger), previous employer, recent
   posts and topics, and mutual connections.
   - Source: 1 profile visit, plus their activity page (+1). Both count against the monthly allowance, so only for the
     1–2 best contacts at a top account.
   - Decides: who to write to, the hook, and whether there's a warm route in.
8. **Audience strength.** Follower counts of the company and event pages, average reactions on posts, and how often
   they post.
   - Source: the same Posts pass (free), plus a follower snapshot each month to track growth (LinkedIn growth
     insights need Premium).
   - Decides: whether the delegate side is weak, which makes the buyer-side angle stronger.

### Tier 3: collect for each industry vertical, not for each company

9. **Competitor event map.** For each industry (solar, fintech, health, HR…), the organisers and events competing for
   the same sponsors, and **their** sponsor lists.
   - Source: the same Posts and website pass, run on the competing organisers, which are already in
     `companies.db`.
   - Decides: the gap list. Sponsors of competing shows that aren't sponsoring the prospect's show are the
     irresistible sample.

## Not worth collecting now

- **LinkedIn growth insights or Sales Navigator signals:** they need Premium, which we've ruled out.
- **Every employee's profile:** too expensive in profile visits, and the title line already gives role and fit.
- **Personal data beyond the professional role:** not needed for the offer.

## Account score built from these assets

Priority = **fit × need × timing × access**, each 0–1, with the evidence kept for each part:

- **Fit:** the company type, size band and region, which we already have.
- **Need:** urgency posts, hiring for sales, a thin sales team, weak engagement.
- **Timing:** the next event 3–9 months away, a deadline posted recently, or a new leader.
- **Access:** an accepted invitation, a 1st-degree contact, mutual connections, a decision-maker identified.

## How collection would run (dashboard)

- **Per company:** a "Collect assets" button on the company's dossier.
- **In bulk:** "Collect for the top N by score", or by tier or region.
- **Engine:** both go through the same bridge queue, with the same pacing, quiet windows, budget, cooldown and holds.
- **Freshness:** each asset type has a lifetime, and only stale assets are fetched again.

| Asset | Lifetime |
| --- | --- |
| Posts and urgency signals | 7 days |
| Jobs | 7 days |
| Events and dates | 30 days |
| Website sponsors and prospectus | 30 days |
| Decision-maker profile | 45 days |
| Follower snapshot | 30 days |

- **Storage:** one `account_assets` table (company, asset type, value as JSON, source URL, collected date, how
  sure we are), plus an `account_signals` timeline (signal, date, evidence, weight). The dossier page shows the
  assets, the signal timeline, the score breakdown and a draft one-line offer built from them.
- **Order of work:**
  1. Team composition (free).
  2. One Posts and Jobs pass (2 pages per company).
  3. A website crawl for events, sponsors and the prospectus.
  4. The score and the dossier.
  5. Decision-maker profiles for the top accounts only.
  6. The vertical-level gap lists.
