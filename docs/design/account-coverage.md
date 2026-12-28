# Account coverage: design

**Since 2026-12-28 who is invited follows `campaign-system.md`: one person at a time, the decision-maker first. The waves, the
champion-first gate and the coverage targets in this file no longer decide anything. Tiers, research and the need score still do.**

Status: **Phases A–F implemented 2026-11-22**. A: attribution, `data/accounts.db`, ladder on read, Accounts page, daily snapshot. B: research pool, LinkedIn and website research lanes, need score. C: `src/accounts/focus.js` (tiers, rank score with an empirical-Bayes prior for unresearched companies, a swap margin for provisional accounts, team decisions with reasons and rest periods, round-robin owners), the Approval queue and the account actions on the Accounts page, an hourly re-rank by the conductor. D: people batches take Focus accounts first (`people-store.js focusToVisit`), revisit ones missing a DM or CH with role words aimed at the empty slot (`config/people-searches.json` `focus`; at most 3 passes, 14 days apart; skipped when every member was already seen), keep up to 15 people at Focus accounts, refill Focus accounts for free from cards seen earlier (`fillFocusFromSeen`, hourly), and read Focus websites first. Clay enrichment stays at a budget of 0. E: `src/accounts/allocator.js` picks who gets the daily fill invitations (Focus 60 / Watch 25 / Explore 15 with fallback, waves, 1 per account per day, 2 open, Cold after 2 unanswered, an affiliation check so the first waves go to real insiders, expected value with a learned P(accept), `allocator_log`); the outreach desk applies the hand-off rules (one conversation per account, champion first, DM after a reply or 4 business days). F: `src/accounts/review.js` (weekly review page: acceptance by role, tier, wave and experiment arm with Beta estimates and a 30-decided threshold; ladder movement; mix against plan) and the champion-first vs decision-maker-first experiment by account hash. Also built: the account brief (`src/accounts/brief.js`: pitch angles from the facts, events, current buyers, the market map of shared sponsors, gaps) and the Needs attention filter. Later the same day: the Market page (`src/accounts/market.js`: selling windows and shared buyers across independent event families), the morning digest (`src/accounts/digest.js`, written daily by the conductor to `data/digests/`), website guessing in the website lane, and the website lane running through quiet windows (not LinkedIn).
Builds on: `account-assets-spec.md` (dossier and signals), `control-plane.md` (conductor, policy, allowance pacer),
`connect-strategy-spec.md` (network plan), `outreach-desk.md`.

## 0. What this solves

Invitations today are spread thinly. Of the invitations we can tie to a company, 23 of 30 companies got exactly one,
the most any company got was 3, and 4 people have accepted. Half of all invitations (38 of 76) aren't linked to any
company. Nothing shows "where we stand with company X".

For an agency with no customers yet, run by a team of 3, the unit of progress is **the account** (an events
company), not the person. This design makes the account the centre of the system:

- choose the accounts that most need an outbound agency;
- reach each account's buying group on purpose (several threads per account);
- measure each account's coverage on a ladder;
- spend the invitation quota where it moves accounts up that ladder.

### Decisions already taken by the user

- **Focus list of 50 accounts**, chosen by research over a larger pool for need of an outbound agency, not picked by
  hand.
- **Coverage definitions:** *covered* = 3 accepted including a decision-maker. *Partially covered* = a decision-maker
  connected, or some acceptances without a decision-maker. Neither stage is conclusive; replies and meetings are.
- **The number of people per company and the quota split** are to follow current best practice, adapted to a
  3-person startup reaching out for the first time.
- Design first. Implementation follows in phases (§12).

## 1. What current practice says, and what we take from it

| Finding | Source | What we do |
| --- | --- | --- |
| Won deals have about 2× the buyer contacts of lost ones; 77% of deals are multi-threaded | [Gong Labs](https://www.gong.io/resources/labs/army-of-champions-is-must-now-theres-data-to-prove-it/), [Gong: 6-figure deals](https://www.gong.io/resources/labs/how-to-close-more-6-figure-deals-according-to-data/) | Never rely on one contact at a focus account |
| Aim for 3–4 contacts per account; 3–5 for mid-market | [ZoomInfo](https://pipeline.zoominfo.com/sales/multi-threaded-sales-approach), [Landbase 2026](https://www.landbase.com/blog/multi-threading-enterprise-deals-win-rate-2026) | Coverage target of 3, **scaled by company size** (events companies are mostly 10–200 people, with small buying groups) |
| Engaging 3+ departments is linked to a 44% win rate | [Outreach](https://outreach.io/resources/blog/multithreading-sales) | Threads in **different functions** (commercial, audience or marketing, leadership) |
| Multi-threaded deals that include an earlier champion win far more often | [UserGems](https://www.usergems.com/blog/how-much-is-multithreading-worth-to-your-pipeline-and-revenue) | A champion slot is part of coverage, and champions who move to another events company are tracked (§9) |
| ABM tiers: 1:1, 1:few and 1:many, with a **capacity cap** per tier. Route accounts by fit, intent and **trigger signals** | [Abmatic tiering](https://blog.abmatic.ai/what-is-account-tiering), [CXL: AI and ABM](https://cxl.com/blog/abm-ai/), [DemandScience](https://demandscience.com/resources/blog/abm-account-tiers/), [MarketScale: signal orchestration](https://www.marketscale.com/industries/marketing-tech/signal-orchestration-and-agentic-ai-are-rewriting-how-enterprise-abm-teams-pick-and-pursue-accounts.md) | Three tiers with hard caps: **Focus 50**, a **Watch** pool where signals move accounts up, and an **Explore** pool (§3) |
| Early stage: a founder-curated list of 20–50 named accounts and 10–20 real conversations before scaling. Outbound first creates **learning** | [Unify: early-stage outbound](https://www.unifygtm.com/explore/early-stage-startup-outbound-strategy), [Unify: founder-led sales](https://www.unifygtm.com/explore/how-to-do-founder-led-sales) | Focus 50 approved by the team. Every play is an experiment with a measured result (§10) |
| Average acceptance is about 28–37%. Sending more lowers acceptance. Mutual connections and profile trust raise it | [Expandi](https://expandi.io/blog/linkedin-acceptance-rate/), [PhantomBuster 2026](https://phantombuster.com/blog/sales-prospecting/linkedin-prospecting-industry-report-2026/), [Fortune](https://fortune.com/2025/06/15/should-you-accept-linkedin-requests-from-strangers-career-experts-advice/) | **Champion first, decision-maker second**, so the decision-maker's invitation shows a mutual connection at their own company. Pace each account, don't burst |
| A network of silent connections books nothing; replies after acceptance are what count | [PhantomBuster 2026](https://phantombuster.com/blog/sales-prospecting/linkedin-prospecting-industry-report-2026/) | The ladder continues past "connected" (Warm, Opportunity), and success is measured in conversations |

Vendor benchmarks are directional. Our own data replaces them as it accumulates (§10).

**Where we go further than common practice:**

1. **Agentic account research before selection.** Our own collectors (the account-assets spec) read each pool
   account's events, urgency posts, hiring and sponsors, and rank its *need for outbound*. That replaces bought
   intent data.
2. **A free sample in the opener.** The gap list ("sponsors of competing shows that aren't on yours") gives the first
   conversation something concrete the prospect can't easily get elsewhere.
3. **Cadence at the account level, not the person level.** Waves are timed to the account's acceptances, so the
   social proof builds up.
4. **A closed learning loop.** Acceptance and reply rates by role, wave and signal re-weight selection and the order
   of invitations every week.

## 2. Concepts

### 2.1 Account tiers (hard caps)

| Tier | Size | Purpose | Treatment |
| --- | --- | --- | --- |
| **Focus** | 50 (cap) | most in need of outbound, approved by the team | full buying-group mapping, multi-wave threading, dossier, owner assigned, priority for outreach |
| **Watch** | about 150 | next best by fit; waiting for a trigger | 1 thread (champion or decision-maker) when a fresh signal fires; promoted to Focus when a slot frees |
| **Explore** | the rest of target and secondary | network growth and learning | 1 invitation per company, as today's fill, at a small share |

Slots free up when a Focus account goes **Cold** (no answer after the full playbook), is **Disqualified** by the
team, or becomes an **Opportunity**. Opportunities leave the cap and are worked by hand.

### 2.2 Buying group of an events company, by size

Roles come from `people-classify.js` (fit and function):

| Slot | Who | Examples |
| --- | --- | --- |
| **DM**, decision-maker | owner, MD, CEO, CCO, or the head who owns the revenue line | Founder, Managing Director, Commercial Director, Event Director, Portfolio Director |
| **CH**, champion | runs the pipeline our service would fill | Head of Sponsorship, Sponsorship Sales Manager, Head of Partnerships, Marketing Manager, Delegate Acquisition Lead |
| **IN**, influencer | works in a function we'd touch | Sales Exec, Marketing Exec, RevOps, Conference Producer |
| **CO**, connector | anyone else at the company | builds mutual connections only; never counts towards coverage |

**How many threads to aim for (our judgement):**

| Size band | Coverage target | Covered when | Why |
| --- | --- | --- | --- |
| micro (≤10 people) | **2** | the owner or MD plus one more | The owner decides alone. A third person may not exist |
| small (11–50) | **3** | a DM plus 2 others, at least one of them a CH | Matches the user's definition, and fits the small buying group |
| mid (51–200) | **3–4** | a DM plus a CH plus 1–2 in another function | Several functions are involved (sponsorship and audience) |
| large (200+) | **4–5** | a DM in the relevant business unit plus CHs in sponsorship and marketing | Business-unit or portfolio decision-making |

**Explore and Watch accounts:** one thread is enough until a signal or promotion happens. That answers "is one
person per company enough?": **yes for the wide pool, no for the accounts we actually want to win.**

### 2.3 The coverage ladder (per account; computed, never typed by hand)

| Stage | Rule (`accepted` means connected, from the acceptance check or the Connections list) |
| --- | --- |
| 0 Unmapped | no people stored for the company |
| 1 Mapped | people stored, no invitation |
| 2 Touched | at least 1 invitation sent, none accepted |
| 3 Foot in the door | at least 1 accepted, but no DM and fewer than the target |
| 4 **Partially covered** | a DM accepted, **or** at least 2 accepted without a DM. Not conclusive |
| 5 **Covered** | accepted at or above the size-band target, **including a DM** |
| 6 Warm | a reply from anyone at the account (outreach desk: replied) |
| 7 Opportunity | a meeting booked or a proposal |
| Side states | **Cold** (the playbook ran out and nothing was accepted, so it rests 45 days) · **Paused** (by the team) · **Disqualified** (with a reason) · **Client** |

**Supporting numbers on each account:**

- `accepted / target`;
- slots filled (DM, CH, IN);
- invitations pending, unanswered and not accepted;
- acceptance rate at the account;
- the median days to acceptance;
- mutual connections;
- days since the last touch;
- the next action.

## 3. Choosing the Focus 50

The method is **research over a larger pool, then rank, then a human check**.

1. **Pool (about 200).**
   - Target and secondary accounts in NA, EU and AU.
   - Type: organiser first, then agencies with sales functions.
   - Size 5–500.
   - Ranked by the fit score, plus a variety rule: no more than 30% from one vertical.
2. **Research (no people tabs yet).** For each pool account, run the account-assets Tier-1 collectors:
   - `team` (free);
   - `li-posts` and `li-jobs` (about 2 pages);
   - `web-events`, `web-sponsors` and `web-prospectus` (no LinkedIn pages);
   - the About-page read first, where the website is missing.

   Cost: about 2–3 LinkedIn pages × 200 ≈ 500 pages, about 2–3 days within the page budget (with allowance
   catch-up).
3. **Need score ("most in need of an outbound agency").** The weights live in `config/accounts.json` and are re-tuned
   by §10.

   | Factor | Signals | Weight |
   | --- | --- | --- |
   | **Sales-capacity gap** | hiring for sponsorship, commercial or SDR roles; small sales team relative to number of events; no SDR or BDR titles | 0.25 |
   | **Unsold inventory** | urgency posts ("stands left", "early bird extended", "sponsorship opportunities available") in the last 60 days | 0.25 |
   | **Timing** | next event 12–40 weeks away; launch of a new event (no rebook base) | 0.20 |
   | **Value per deal** | prospectus prices (sponsor package or stand price), event size claims | 0.10 |
   | **Fit** | organiser, B2B, size band, region (from the classification) | 0.10 |
   | **Access** | existing 1st-degree contacts, mutuals, earlier acceptances | 0.10 |

4. **Shortlist.** The top 70 by need score go to an **approval queue** on the Accounts page. The team approves 50
   (accept, swap or reject with a reason), which takes about 30 minutes for 3 people.
   - Rejection reasons feed the weights.
   - Until a person approves, the system uses the top 50 provisionally, so nothing waits.
5. **Refresh.** Re-ranked weekly. New signals can promote a Watch account into a freed slot. Focus accounts are never
   swapped out silently: a person confirms.

## 4. The threading playbook (Focus accounts)

Cadence is per account. Every step goes through the control plane (an invite work item, the policy, spacing, and the
allowance pacer).

| Wave | When | Who | Why |
| --- | --- | --- | --- |
| **0. Map** | when the account enters Focus | complete the buying group (§6). Optionally a profile visit the day before each invitation (a read-only "soft touch"; the person sees the visit) | have the right names, and become a familiar face |
| **1. Champion** | day 0 | the best **CH**. In micro companies, the owner directly | managers accept more readily and own the pain we solve |
| **2. Decision-maker** | after wave 1 is accepted, **or** after 5 days | the best **DM**, whose invitation now shows a mutual connection at their own company | social proof within the account |
| **3. Second function** | after the DM is accepted, or after 10 days | a CH or IN in another function (sponsorship ↔ marketing or audience) | multi-function threading |
| **4. Fill to target** | while below the size-band target and slots remain | the next best by role value | reach *Covered* |

**Rules:**

- At most **1 invitation per account per day**, and at most **2 open pending per account**, so we never look like
  we're spamming one company.
- **Unanswered** means pending for 21 days or more. LinkedIn doesn't show declines, and we never withdraw
  automatically. Two unanswered and nothing accepted makes the account **Cold**: it rests 45 days, then retries with
  different roles.
- Someone accepted at another Focus account who **moves employer** follows as a known champion (§9).
- **Hand-off to the outreach desk:**
  - The first message goes to the champion once the account is at Foot in the door or above.
  - The decision-maker gets a message only after the champion replies, or after 4 business days with no reply.
  - **One active conversation per account** at a time.
  - The desk card shows the account's stage, its other threads and the offer facts from the dossier.

## 5. The invitation allocator (replaces today's random daily fill)

This is the daily fill, made deliberate. The weekly quota (about 90; 13/day plus catch-up from the allowance pacer)
is split by tier:

| Tier | Share of the week | About per day | Why |
| --- | --- | --- | --- |
| Focus 50 | **60%** | 8 | depth where we want to win. 50 accounts × about 3–4 threads ≈ 175 invitations, so Focus reaches coverage in about 3–4 weeks |
| Watch (signal-triggered) | **25%** | 3 | timely first threads where a fresh trigger fired (urgency post, hiring, event launch) |
| Explore | **15%** | 2 | network growth, new mutuals, and learning (control group for §10) |

**Choosing each invitation:**

- Each due slot asks the allocator for the best candidate in the current tier, by **expected coverage value**:
  `role value (DM 1.0, CH 0.8, IN 0.5, CO 0.2) × the ladder gap it closes × P(accept)`. P(accept) is learned per role
  and wave, with a prior of 0.3.
- **Tier rules are hard:**
  - one per account per day;
  - at most 2 open per account;
  - wave order (a DM only after wave 1 or day 5);
  - regions NA, EU and AU.
- **Nothing is wasted.** When a tier has no eligible candidate (for example, every Focus account is waiting for its
  wave timer), its slot passes to the next tier: Focus → Watch → Explore. The allowance pacer's target still holds.
- **Your own clicks and approved network invitations keep their priority**, as today.
- **Timing:** the same `not_before` spreading and adaptive gap as now. Only the selection changes.

## 6. Thicker people data, targeted where it matters

Today we have people for 104 of 800 companies, about 3.8 per company, cut to the best 5 by `prune`.

1. **Focus first.** People batches take Focus accounts before anything else. The monthly people share (260; 111
   used) easily covers 50 accounts × 2–3 views.
2. **Fill missing slots, not just "read the tab".** For a Focus account, the People-tab search uses role keywords
   aimed at the empty slots: no DM found means "founder / managing director / director"; no CH means "sponsorship /
   partnerships / marketing / delegate". It stops when the slots are filled.
3. **Keep more at Focus accounts.** `prune` keeps up to 15 relevant people at Focus accounts (and anyone with an
   invitation, as now). Other accounts keep 5.
4. **Website team pages** (`website-people.js`) run for Focus accounts first. It is free on LinkedIn and gives names
   and roles to match.
5. **Optional enrichment with Clay**, run by Claude in a session, never at runtime, with a credit budget you set.
   It covers the slots still empty at Focus accounts after steps 2–4.
6. **Employer changes.** When a person seen again on a People tab or the Connections list shows a new
   `current_role` or company, the old link is closed and the new one created. Champions who move are flagged (§9).

## 7. The Accounts view (one place for everything account-related)

There is one **Accounts** page, shared with the account-assets spec. Nothing account-related lives anywhere else.

- **List (default: Focus)**
  - Columns:
    - tier;
    - **ladder stage** (a coloured step bar);
    - slot chips: `DM ✓` `CH ⏳` `IN –`;
    - funnel numbers (people, invited, pending, accepted, unanswered);
    - need score with the top 3 signals;
    - next action (e.g. "wave 2: invite Jane Doe (Commercial Director) after 24 Nov");
    - owner (1 of the 3);
    - days since last touch.
  - Filters: tier, stage, owner, vertical, region, "needs attention" (stalled for more than 10 days, Cold soon, or a
    reply waiting).
- **Account page**
  - **relationship map**: a grid of people by slot × state (to invite, pending, accepted, unanswered, replied);
  - the playbook position and its timers;
  - a **timeline** of every touch (invitations, acceptances, messages, signals);
  - the dossier (offer facts, events, sponsors, gap list);
  - actions: approve or reject from Focus, pause, disqualify, assign an owner, note.
- **Approval queue** for the Focus shortlist (§3.4).
- **Coverage tile on the Operations page:**
  - Focus accounts by stage;
  - this week's movement (e.g. "+4 Partially covered, +1 Covered");
  - the weekly quota split, actual against plan.
- **Trends:** a daily `account_snapshots` row per Focus or Watch account (stage, accepted, pending). Ladder
  velocity and cohort charts build from these as the system grows.

## 8. Data model (`data/accounts.db`, shared with the account-assets tables)

```sql
CREATE TABLE accounts (                -- one row per company in a tier
  company_key TEXT PRIMARY KEY,
  tier TEXT NOT NULL,                  -- focus · watch · explore
  tier_since TEXT, approved_by TEXT, approved_at TEXT,
  status TEXT,                         -- active · paused · cold · disqualified · opportunity · client
  status_reason TEXT, cold_until TEXT,
  owner TEXT,                          -- one of the team of three
  size_band TEXT, target_threads INTEGER,
  need_score REAL, need_factors TEXT,  -- JSON with evidence
  note TEXT
);
CREATE TABLE account_events (          -- append-only: stage changes, waves, approvals, ownership, hand-offs
  id INTEGER PRIMARY KEY AUTOINCREMENT, company_key TEXT, at TEXT, kind TEXT, detail TEXT
);
CREATE TABLE account_snapshots (       -- daily, for trends
  day TEXT, company_key TEXT, tier TEXT, stage INTEGER, accepted INTEGER, pending INTEGER, unanswered INTEGER,
  slots TEXT, PRIMARY KEY (day, company_key)
);
CREATE TABLE allocator_log (           -- every invitation choice, for the learning loop
  at TEXT, person_key TEXT, company_key TEXT, tier TEXT, wave INTEGER, slot TEXT, expected_value REAL,
  p_accept REAL, reason TEXT
);
```

- **The ladder stage is computed on read** from `connect_queue` (through `control/invitations.js`), `people` and
  `people_links`, the outreach desk and `accounts`. `account_events` records when a stage changes, written when the
  daily snapshot detects it.
- `connect_queue` gets `wave` and `slot` columns, filled by the allocator.

## 9. Gaps and how they're solved

| Gap | Solution |
| --- | --- |
| Half the invitations have no company | Every new invitation gets `company_key` when it's queued. Backfill from `people_links`, then from the headline ("… at X") matched against the company names in `companies.db`. Invitations sent by hand to the GTM network are labelled `network:gtm`, outside the account view |
| People data is thin | §6: Focus-first, slot-targeted searches, larger keep limit at Focus accounts, website pages, optional Clay |
| Declines aren't visible | Pending for 21 days or more = **unanswered**. Left Sent and not in Connections = **not accepted** (the acceptance check already decides this from the profile). Never withdraw automatically |
| Looking spammy inside one company | at most 1 per account per day, at most 2 open, wave timers |
| People change jobs | detect on re-read; move the link; flag "champion moved". An accepted contact who moves to another target account starts that account at Foot in the door |
| A team of 3 messaging the same account twice | an owner per Focus account, one active conversation per account (outreach desk), the hand-off rules in §4 |
| Wasted quota when a tier is blocked | the allocator's tier fallback, plus the allowance pacer |
| No feedback on what works | the learning loop (§10) |

## 10. Learning loop (the part that keeps us ahead)

- **Weekly, on the Accounts page:**
  - acceptance rate by **slot × wave × tier × signal**;
  - days to acceptance;
  - ladder velocity (median days Touched → Partially covered → Covered);
  - reply rate by stage at the hand-off;
  - Focus accounts per stage, against the week before.
- **Re-weighting:**
  - P(accept) per slot and wave updates the allocator, as a Beta-binomial with the 0.3 prior;
  - need-score weights are nudged by which signals preceded acceptances and replies (simple logistic re-fit once there
    are 30 or more replies; until then the weights are set by hand);
  - team rejection reasons adjust the pool filters.
- **Built-in experiments:**
  - Explore (15%) acts as the control group for "random wide" against "deliberate deep";
  - inside Focus, CH-first against DM-first is alternated by account for the first 4 weeks, and the winner becomes
    the default;
  - each experiment's result shows with its sample size, and nothing is declared under 30 per arm.

## 11. Integration with the control plane

- The **allocator** replaces `nextInvite()`'s fill branch and `planFill()` picking. The selection order (your clicks,
  then the network plan, then the allocator) and the policy, spacing and allowance pacer are unchanged.
- **Research** (the assets collectors) runs as the conductor kind `assets`, budgeted by the policy and paced by the
  allowance pacer.
- **People batches** take Focus accounts first (`toVisit` ordering), and slot-targeted keywords are passed as args.
- **Daily snapshot and stage-change detection** run as a timetable entry (`config/plan.json`, `accounts-snapshot`,
  a derived job with no pages).

## 12. Phases and done-when

| Phase | Scope | Done when |
| --- | --- | --- |
| **A. Attribution and foundations** | company on every invitation, backfill; `accounts.db`; the ladder computed on read; the Accounts list (read-only) with stage, funnel and slots for every touched company | every invitation to an events company has a company; the Accounts page shows the 30 touched accounts with correct stages |
| **B. Research the pool** | pool of 200; account-assets Tier-1 collectors (team, li-posts, li-jobs, web-events, web-sponsors) as `assets` work; need score | the 200 accounts have need scores with evidence |
| **C. Focus 50** | approval queue, owners, tiers, provisional top 50 | 50 approved (or provisional) Focus accounts, Watch filled |
| **D. People for Focus** | Focus-first people batches, slot-targeted keywords, keep limit 15, website pages first | at least 80% of Focus accounts have a DM and a CH identified |
| **E. Allocator and playbook** | tier split, waves, per-account limits, fallback, `allocator_log`, outreach hand-off rules | the daily quota is fully used with the 60/25/15 split; no account gets more than 1 a day or more than 2 open |
| **F. Learning loop** | snapshots, weekly view, Beta-binomial P(accept), experiment flags | the weekly review shows real numbers; the allocator uses the learned P(accept) |

Phase A can start at once and costs no LinkedIn pages. Phase B reuses the account-assets spec's collectors, so the
two specs are built together from Phase B on.

## 13. Open items (decide when we get there; defaults in brackets)

- The names of the 3 owners [owner A, B, C, assigned round-robin until set].
- Whether to use a profile visit as a soft touch the day before an invitation [on for Focus waves 1–2; it is
  read-only].
- The Clay credit budget for filling slots [0 until set].
- The Cold rest period [45 days].
