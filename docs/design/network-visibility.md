# Network visibility: design (not implemented)

Source brief: `linkedin_network_visibility_agent.md` (the "LinkedIn Network Visibility Expansion" brief).
Status: **design only, 2026-11-19.** Nothing here is built yet. The implementation spec is [`connect-strategy-spec.md`](connect-strategy-spec.md). The parts already built and reused are named in each section.

Every statement carries one of the brief's labels: **[Fact]** (verified, with a source), **[Observed]** (from our own data), **[Estimate]** or **[Hypothesis]**.

---

## 1. What this is, in this system's terms

The brief asks for an agent that grows the user's network in the events industry, so that more employees of the target event companies appear by name instead of as "LinkedIn Member". It should measure whether that is working.

In this codebase it becomes **one more kind of work, "network"**, run by the same runner and the same bridge, with the same pacing. It consists of:

1. **Capture.** Extra fields recorded while the people search is already on a page. This costs no extra page views.
2. **Two small LinkedIn tasks.** One reads your own connections list. The other reads your Sent invitations page. Each takes 1–3 pages a day.
3. **A fixed cohort re-check.** The same 25 companies' People tabs are read again on day 14 and day 28 (about 50 pages a month).
4. **Local analysis.** Archetypes, bridge scores, KPIs and the brief's CSV and Markdown reports. This runs in Node on the data we have, with no LinkedIn cost.
5. **Approval and sending.** You approve candidates in a new **Network** view. Sending reuses the existing Connect queue (`connect_queue` and `src/tasks/connect-people.js`).

Nothing is sent without your click. That is the brief's Phase 6 rule, and it is already how the Connect button works.

## 2. What we know

### Platform facts (checked 2026-11-19)

| # | Statement | Label |
|---|---|---|
| F1 | 1st degree means direct connections, 2nd their connections, 3rd the next ring out. Fellow members of a group also count as part of your network. Anyone else is "out of network", where "some fields of profiles out of your network have limited visibility". LinkedIn names that category **"LinkedIn Member (Out of Network)"**. Source: [Your network and degrees of connection](https://www.linkedin.com/help/linkedin/answer/a545636/your-network-and-degrees-of-connection). | [Fact] |
| F2 | In Recruiter Lite, an out-of-network member shows "an empty profile photo and LinkedIn Member in place of the member's name". The headline and location stay visible; positions and education do not. Source: [Recruiter Lite profile visibility](https://www.linkedin.com/help/recruiter/answer/a414468). This documents Recruiter Lite, not the free People tab. | [Fact] for Recruiter Lite; [Hypothesis] that the free product behaves the same |
| F3 | **Commercial use limit.** These count towards it: profile searches, browsing "People Also Viewed", and "viewing member profiles on the **People tab of LinkedIn Pages**". These do not: name searches in the top search box, browsing your own 1st-degree Connections page, and Jobs searches. It resets at midnight PST on the 1st of each month and can't be lifted on request; Premium Business, Sales Navigator and Recruiter Lite raise it. LinkedIn publishes no number. Source: [Commercial use limit](https://www.linkedin.com/help/linkedin/answer/a564226). | [Fact] |
| F4 | Free-account monthly search allowance of about 250–350. Sources: [PhantomBuster](https://phantombuster.com/blog/social-selling/linkedin-commercial-use-limit/), [linkedapi](https://linkedapi.io/guides/understanding-linkedin-limits). Not from LinkedIn. | [Estimate] |
| F5 | Weekly invitation cap of about 100 on a rolling 7 days; about 5 invitations with a note per month on a free account. Sources: [Botdog](https://botdog.co/blog-posts/how-many-linkedin-invites), [Salesforge](https://www.salesforge.ai/blog/linkedin-connection-request-limit), [lemlist](https://help.lemlist.com/en/articles/8514157). Vendors disagree: notes are quoted at 3, 5 or 10 a month. Not from LinkedIn. | [Estimate] |
| F6 | Groups come in three kinds. Public and listed groups appear in search; unlisted groups don't. Fellow members count towards your network (F1). Source: [LinkedIn public groups](https://www.linkedin.com/help/linkedin/answer/a787436). Whether joining a group unhides People-tab cards today is unverified. | [Fact] that groups count; [Hypothesis] that they unhide cards |

**Consequence for the people search now running:** F3 means every People-tab visit it makes probably uses the monthly allowance. The existing `people-limit.json` stop handles LinkedIn's limit page. Ahead of that, the design adds a **quota ledger** (§5.3) so we plan the allowance rather than discover it.

### Our own data (people.db, 2026-11-19 09:15)

| Measure | Value | Label |
|---|---|---|
| Companies whose People tab was read | 62 | [Observed] |
| Member cards seen / hidden as "LinkedIn Member" | 670 / 183 (**27% hidden**) | [Observed] |
| Hidden share by company size (members on LinkedIn) | ≤10: 24% · 11–50: **45%** · 51–200: 11% · 200+: 17% | [Observed] (small samples: 10, 6, 1 and 1 companies) |
| Degree of the 205 people saved | 2nd: **8** · 3rd/3rd+: 176 · unknown: 21 | [Observed] |
| Saved people with a mutual connection | 5, each through a different person | [Observed] |
| Worst company | The Event Planner Expo: 20 of 23 members hidden | [Observed] |

How to read this: **your network barely reaches the events industry yet.** Almost everyone saved is 3rd-degree, and the few mutual connections are one-offs with no hub among them. That fits F1: people past 3rd degree show as "LinkedIn Member". The cheapest lever is a modest number of well-chosen events-industry 1st-degree connections, which turn whole companies' 3rd-degree members into 2nd-degree and out-of-network members into 3rd-degree. **[Hypothesis]**, to be measured (§7).

Caveats on these figures:
- "Visible" is capped by how far the search scrolls (`scanUpTo` 24), so the hidden share depends on scan depth. The cohort re-check uses a fixed depth for that reason.
- Members who are hidden by their own privacy settings will never unhide, whatever we do. The diagnosis in §4.4 separates them.

## 3. Design goals

1. **Not a bottleneck.** The people search keeps priority. The network work fits into the runner's gaps and quotas and never holds the browser for long.
2. **Zero-cost first.** Anything that can be learned from pages we already open is captured there. New pages are only for things nothing else shows: your connections, Sent invitations and cohort re-checks.
3. **Same pacing.** Every new task uses `open`, `clickTo` and `checkBlocked`, `human.js`, quiet windows, cooldowns, the page budget and the pause switch, as the existing searches do.
4. **Nothing sent without approval.** Candidates are proposed; you click; the existing Connect queue sends.
5. **Honest measurement.** Fixed cohort, fixed method, every figure labelled, attribution caveats shown next to the numbers.

## 4. Components

### 4.1 Capture on the existing People-tab read (no extra pages)

`readPeople()` in `src/tasks/search-people.js` already walks every card. The extension:

- Counts visible cards **by degree** (1st, 2nd, 3rd, 3rd+).
- Keeps the **headline of hidden cards**. A "LinkedIn Member" card still shows a title line (F2, [Hypothesis] for the People tab). This lets us see *which roles* are hidden, for example "Head of Sponsorship" being hidden at a target.
- Keeps the **mutual-connection name** for every visible card, not only for the five people saved per company. This becomes the "existing bridges" signal.

All of this goes into a new table (§6), `vis_obs`, one row per company read, with the method and scan depth. That gives a baseline for each company the first time we read it.

### 4.2 Your own network inventory (task `network-inventory`)

- Reads My Network → Connections, sorted by "Recently added", until it reaches already-known connections. Usually one screen a day; the first run takes a few dozen scrolls, spread over days.
- F3: browsing your own Connections page **does not count** towards the commercial use limit.
- Stores name, slug, headline and when the connection was first seen. With that, connections are classified by archetype (§4.5) and by events relevance, and cluster redundancy can be measured.
- About 1–3 page views a day; runs once a day in a gap.

### 4.3 Invitation tracking (task `invite-tracker`, extends the Connect queue)

- Reads Sent invitations (`/mynetwork/invitation-manager/sent/`) once a day. One page.
  - The fix-check on 2026-11-18 already read it successfully.
- It records invitations sent outside the tool too, such as the ones you send by hand.
- An invitation that disappears from Sent:
  - **accepted**, if that person now appears in the connections inventory;
  - **withdrawn or expired**, if not.
- `connect_queue` grows into `invitations`, adding cohort, archetype, reason, `accepted_at` and the source (button, manual or imported).

### 4.4 Cohort re-check (task `visibility-recheck`)

- **Cohort:** 25 companies with hidden members, chosen from `vis_obs`. They are spread across company size, country and event type, so no single cluster dominates.
  - The cohort is fixed at day 0 and kept in `config/visibility.json`.
- **Method:** the People tab only, with no keyword search, scrolled to a fixed depth (for example 3 rounds), using the same reader. That makes day 0, day 14 and day 28 comparable.
- **Cost:** 25 People-tab views per re-check. Two re-checks a month is about 50 views of the monthly allowance (F3).
- **Diagnosis of a hidden card** (the brief's checklist), each answer labelled:
  - The headline is visible but the name is hidden: **out of network** (F1 and F2).
  - It stays hidden after a 1st-degree connection at the same company was accepted: **privacy or platform** (a [Hypothesis] class).
  - It appears in some reads and not others: **ranking noise** (a confounder; logged, not counted as uplift).

### 4.5 Bridge candidates (local; no LinkedIn cost)

Candidates come from data we already hold:

| Source | Archetype signal | Cost |
|---|---|---|
| `people.db`: people seen at target companies (not only the 5 saved) | Employees of target companies; 2nd-degree first | none |
| Mutual-connection names (§4.1) recurring across target companies | Existing bridges: whose network already overlaps | none |
| `posts.db`: authors of events-industry posts from the posts search | Organisers, community builders, event-tech salespeople | none |
| `companies.db`: association, community, venue and event-tech companies | Hubs: association staff, event-tech BD/sales | People-tab read, through the normal people search |
| Headline patterns | Recruiters (events/exhibitions), agency and GTM consultants, sponsorship salespeople | none |

`src/people-classify.js` gets an `archetypeOf(headline, company)` next to `classifyPerson`. The archetypes are: target employee, events recruiter, sponsorship/BD salesperson, association or community organiser, event-tech vendor, GTM/agency operator, and other. Like the existing classification, it is **computed when data is read**, so changing a rule re-scores everyone.

### 4.6 Scoring (the brief's Phase 4)

`config/visibility.json` holds the weights; the score is computed when data is read.

| Factor (0–5) | Weight | How it is computed here |
|---|---|---|
| Target relevance | 30% | Company tier and score, role fit (the existing `fit` field), country in the target regions |
| Cross-company bridge | 25% | Number of distinct target companies in their history, how often their name appears in mutual lines, archetype prior |
| Acceptance likelihood | 20% | 2nd degree is better than 3rd; shared events or GTM context; archetype prior; later the **measured** acceptance rate per archetype |
| Marginal diversity | 15% | Number of your current connections in the same company, country and archetype cluster (from §4.2); fewer is better |
| Long-term value | 10% | Is a decision-maker or champion, or the company is a likely client |

- Every factor shows its evidence and a confidence level in the UI.
- Follower counts and "500+ connections" are **not** used, as the brief says.
- **Portfolio limits** per weekly plan: at most 3 per company, at most 40% from one country, at most 50% from one archetype.

### 4.7 Network view (UI) and approval

A third view on http://127.0.0.1:9340/people, alongside "By company" and "All people":

- **Candidates:** ranked by score, with the score broken down by factor, evidence, archetype, and a suggested reason to connect.
  - **Approve** puts them in the Connect queue. Invitations never carry a note (decision 2, §11).
- **Experiment panel:** cohort visibility on day 0, 14 and 28, acceptance rate by archetype, invitations this week compared with the cap, and the commercial-use allowance used this month.

Sending stays on the existing path: the queue, then `connect-people.js`, which always clicks "Send without a note".

### 4.8 Reports (the brief's deliverables)

`scripts/visibility-report.js` writes `data/visibility/` from the database whenever you ask, with no LinkedIn access:

| Brief deliverable | Generated from |
|---|---|
| `linkedin_visibility_research.md` | §2 of this document, kept as a static file and re-checked each month |
| `network_expansion_strategy.md` | Current weights, archetype results and the active plan |
| `candidate_shortlist.csv` | §4.5–4.6 |
| `visibility_baseline.csv` | `vis_obs` for the cohort on day 0 |
| `experiment_tracker.csv` | `invitations` together with `vis_obs` |
| `outreach_drafts.md` | The one-line reason to connect per approved person (for your context only; no notes are sent) |
| `executive_summary.md` | KPIs and decisions waiting on you |

## 5. Fitting into the runner without slowing it down

### 5.1 Where it runs

- **Network tasks:** the runner already takes turns between kinds of work using `workMix` in `config/pacing.json`, today `people, companies, people, posts`. Network work is **not** added to that rotation. Its tasks are tiny and run on a schedule: the bridge scheduler, the same mechanism as `weekday-sweep`.

  | Task | When | Pages |
  |---|---|---|
  | `invite-tracker` | daily, around 10:30 (with jitter) | 1 |
  | `network-inventory` | daily, around 16:00 | 1–3 |
  | `visibility-recheck` | day 14 and day 28, in 5-company pieces between people batches | 25 per re-check |

- The scheduler only fires when the bridge is idle. The people runner's 8–18 minute rests are the natural gaps, so a network task never pre-empts a people batch.
- **Invitation sending** stays where it is now: right away when the browser is idle, otherwise between companies of a people batch. That costs one profile view per invitation.

### 5.2 Scarce resources and who gets them

| Resource | Limit | People search | Network work |
|---|---|---|---|
| Browser (one bridge) | one job at a time | batches of 5–8 companies | tasks of 1 to 5 pages; never more than 5 minutes |
| Daily page budget | 260 (shared counter) | most of it | about 5 a day, about 30 on a re-check day |
| **Monthly commercial-use allowance** (F3) | unknown; ~250–350 estimated (F4) | People-tab views and keyword searches | 50 a month for re-checks; invitation profile views (if they count, see §8) |
| Weekly invitations | cap 90 (config), LinkedIn ~100 | — | all of it, only for people you approved |
| Notes on invitations | about 5 a month (F5) | — | not used (decision 2) |

### 5.3 Quota ledger (new, shared by both)

`src/quota.js` keeps one row per page view in `data/quota.db`: kind, the page class that counts towards the commercial limit (People tab, search, profile, own Connections, which doesn't count), and the month.

- `peoplePending()` in the runner and the network tasks check a **monthly plan** in `config/visibility.json`, for example: people search 220, cohort re-checks 50, invitation visits 40, reserve 30.
- When a share is used up, that kind of work waits for the 1st of the month. The rest of the system keeps going.
- This turns LinkedIn's hard stop (`people-limit.json`) into a planned allocation, and it also protects the current people search.

## 6. Data model (people.db)

```sql
-- per People-tab read (capture and re-check)
vis_obs (company_key, at, method, depth, members, seen, hidden, deg1, deg2, deg3, cohort INTEGER, run_kind)
vis_hidden (company_key, at, headline)               -- headlines of hidden cards
mutuals (name, slug, company_key, person_key, at)    -- who links you to whom
-- your network
my_connections (slug PRIMARY KEY, name, headline, first_seen, last_seen, archetype)
-- invitations (connect_queue grows into this)
invitations (person_key, source, cohort, archetype, reason,
             requested_at, sent_at, accepted_at, closed_at, state, error)
-- monthly allowance
quota (at, kind, page_class, counts_commercial INTEGER, month)
```

The archetype, score and fit are computed when data is read, as `classifyPerson` already is, so they are not stored.

## 7. The 30-day experiment, on this system's calendar

| Week | System work | What you do |
|---|---|---|
| 1 | Turn on capture (§4.1), `network-inventory` and `invite-tracker`. Fix the 25-company cohort and record day 0 from the next normal reads. | Nothing, apart from checking the cohort list. |
| 2 | Shortlist of about 40 candidates, mostly cross-company bridges: event recruiters, association staff, event-tech sales, plus 2nd-degree employees of the cohort companies. | Approve about 20–30, all without notes. They go out at most 5 a day. |
| 3 | Re-check on day 14. Archetypes ranked by acceptance and uplift. Expand to under-covered countries and segments within North America, Europe and Australia. | Approve the next 20–30. |
| 4 | Re-check on day 28. KPIs, weights recalibrated from measured acceptance per archetype, next plan. | Review the summary. |
| 5–6 | Groups test: no new invitations sent; re-check on day 42. | Join one events-industry group by hand right after day 28. |

**KPIs**, computed when data is read, with the brief's definitions:
- Acceptance rate by cohort, week and archetype.
- Visibility uplift in the cohort: previously hidden cards now named, divided by hidden cards on day 0.
- Cards unhidden per accepted connection.
- Coverage by country, size and company type.
- Concentration of new connections.
- Negative signals: pending older than 14 days, the weekly-limit page, checks or cooldowns.

The **smallest credible test** (the brief's question 7):
- 25 companies, about 50 accepted connections, one re-check. If the uplift isn't clearly above the run-to-run noise measured between two day-0 reads, the strategy changes. **[Estimate]** of what is enough; the noise read fixes it.
- Attribution: uplift is shown next to the dates of other events (groups joined, privacy noise), never as causal.

## 8. Unknowns the system will measure, not assume

1. Does opening a profile by URL (the invitation path) count towards the commercial limit? Compare the quota ledger against LinkedIn's limit page if it appears. [Hypothesis: yes]
2. Do hidden cards on the free People tab show the headline? Checked in the first capture run. [Hypothesis: yes, per F2]
3. Does group membership unhide People-tab cards? Day 28–42 test. [Hypothesis: little effect]
4. Which archetype gives the most unhidden cards per acceptance? [Hypothesis: association and community staff, and event-tech salespeople, are the strongest bridges into event organisers; recruiters are broad but less events-specific]

## 9. Initial answers to the brief's core questions

1. **What makes someone "LinkedIn Member"?** Being outside 1st, 2nd and 3rd degree and outside shared groups (F1, F2). Privacy settings are a second, unfixable cause. Account and search limits restrict *how many* results you get, not names.
2. **Is a wider 2nd/3rd-degree reach enough?** For out-of-network members, yes in principle (F1). We measure how much is privacy rather than distance (§4.4).
3. **Best archetypes:** not known yet; the experiment will rank them (§8.4).
4. **Bridges without private connection lists:** mutual-connection lines, people seen at several target companies, events-industry post authors, and association and event-tech staff. All of these are observable (§4.5).
5. **Breadth or depth:** the portfolio limits in §4.6, while the 25-company cohort keeps depth measurable.
6. **Groups:** they count as network (F1); whether they unhide cards is tested on its own after day 28 (§11, decision 3).
7. **Smallest experiment:** §7.
8. **After 30 days:** recalibrate the weights from measured acceptance and uplift, rotate a new cohort and repeat.

## 10. Build order (later)

1. Capture in `readPeople`, plus `vis_obs`, `vis_hidden` and `mutuals`. Small; no new pages.
2. `src/quota.js` and the monthly plan. Protects the people search too, so build it early.
3. `invite-tracker` and the `invitations` migration (extends `connect_queue`).
4. `network-inventory`.
5. `archetypeOf`, scoring and the Network view with Approve.
6. The `visibility-recheck` task and cohort configuration.
7. `scripts/visibility-report.js` for the brief's deliverables.

## 11. Decisions (settled 2026-11-19)

1. **Monthly allowance split:** as proposed. People search 220, cohort re-checks 50, invitation visits 40, reserve 30 (§5.3). These are the defaults in `config/visibility.json`.
2. **Notes: never.** Every invitation goes out without a note. No note drafts, no "Approve with note", no monthly note budget (§4.7, §5.2).
3. **Groups: not in the first 30 days.** Joining groups during the connection experiment would blur what caused any uplift. After the day-28 re-check, you join **one** events-industry group by hand (North America, Europe or Australia focus), the system logs the date, and a re-check on day 42 with no new invitations accepted in between measures the group effect alone.
4. **Regions: North America, Europe and Australia only. No Asia.** The 25-company cohort is chosen only from companies in those regions. Candidates must be located there, the shortlist excludes anyone in Asia, and "country in the target regions" in the relevance factor (§4.6) means these three. Within them the portfolio limits still apply (at most 40% from one country).
5. **Premium: no.** The free account's limit is a fixed constraint, so the quota ledger (§5.3) is the only protection and is built early (§10, step 2).
