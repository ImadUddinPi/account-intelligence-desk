# Connect strategy: implementation spec

Status: **built 2026-11-19 (M1–M8).** Runs live; in-place sending to be confirmed on the first real use. The design and its reasons are in [`network-visibility.md`](network-visibility.md); this file says exactly what to build, where, and in what order.

Settled decisions (design §11), which this spec treats as fixed:

| # | Decision | Effect in code |
|---|---|---|
| D1 | Monthly allowance: people search 220 · cohort re-checks 50 · invitation profile visits 40 · reserve 30 | `config/visibility.json` → `quota.plan` |
| D2 | Invitations never carry a note | no note UI, no note columns; `connect-people.js` always "Send without a note" |
| D3 | No groups during the 30-day experiment; you join one by hand after day 28, re-check on day 42 | `experiment.groupsTest` dates; no group automation at all |
| D4 | North America, Europe, Australia only | `regions` filter (already in `src/regions.js`) applied to candidates, cohort and sends |
| D5 | No Premium | the quota ledger is the only protection; built first |

Standing rules that apply to every piece: the same pacing as the other searches (`open`/`clickTo`/`checkBlocked`, `human.js`, quiet windows, long breaks, cooldown, daily page budget, pause switch); nothing is sent unless you clicked for that person (Connect button or Approve); no withdrawing invitations automatically; never Follow, Message, react, comment or join anything.

---

## 0. The sending strategy in one page

1. **Who.** People you approve from a ranked shortlist. The shortlist favours people who connect you to *many* target event companies (bridges), then 2nd-degree people at target companies, inside NA/EU/AU, spread across companies, countries and archetypes.
2. **How many.** A daily target of **4–6 on weekdays, 0–2 at weekends**, randomised, never above the existing caps (`connectPerDay` 25, `connectPerWeek` 90). About 25–35 a week. That stays well under LinkedIn's ~100/week and leaves room for your own manual Connect clicks.
3. **Which path, cheapest first.**
   - **In place (free):** when the people search or a cohort re-check already has a company's People tab open and an approved person's card is on screen, click that card's own "Invite <name> to connect" button. No extra page view, so no quota.
   - **Profile visit:** otherwise open the profile and use the existing `sendOne` flow. Costs one view from the 40-a-month invitation share (D1) until we learn whether profile visits count (design §8.1).
4. **When.** Spread through the working day: between companies of people batches (`drainConnects`, max 2 at a time, 45–150 s apart) and two scheduled "connect-drip" slots a day in idle gaps. Never in quiet windows or cooldowns.
5. **Self-correcting.** Acceptance rate is measured per archetype. If the rolling acceptance of invitations that are ≥14 days old drops below 25%, the daily target halves automatically; below 15%, sending stops and the Network view asks you. Invitations pending over 21 days are flagged for you (never withdrawn by the tool).
6. **Measured.** Cohort of 25 companies re-read on days 0, 14, 28 (and 42 for groups) at a fixed depth; uplift = hidden cards that became named.

---

## 1. Build order and milestones

Each milestone is usable on its own and safe to stop after. "Done when" means checked in a real run on the live system, not a test suite.

| M | What | Files | Done when |
|---|---|---|---|
| M1 | Quota ledger and monthly plan | `src/quota.js` (new), `config/visibility.json` (new), hooks in `company-store.countView` call sites, `scripts/post-batches.js`, `search-people.js`, `connect-people.js` | The dashboard shows this month's use per share; the people search stops cleanly when its 220 (+ reserve) are used |
| M2 | Capture on the People tab | `search-people.js` (`readPeople`, `scan`, end of company), `people-store.js` (tables `vis_obs`, `vis_hidden`, `seen_cards`) | After one people batch, every company read has a `vis_obs` row with degree counts, and all visible cards are in `seen_cards` |
| M3 | Invitation tracking | `connect_queue` new columns, `src/tasks/invite-tracker.js` (new), schedule entry | Sent invitations on LinkedIn (including your manual ones and Muhammad Hanan) appear in the explorer with states |
| M4 | Own-connections inventory | `src/tasks/network-inventory.js` (new), table `my_connections`, schedule entry | Your connections list is stored; accepted invitations flip to `accepted` |
| M5 | Archetypes, candidates, scoring | `src/people-classify.js` (`archetypeOf`), `src/network-score.js` (new), `config/visibility.json` weights | `GET /api/network/candidates` returns a ranked, explained list, NA/EU/AU only |
| M6 | Network view, approval, smart sending | `src/people.html`, `src/web.js`, `connect-people.js` (in-place path, daily target, guard), schedule entry `connect-drip` | You approve 10 people; they go out over the next days, in place where possible |
| M7 | Cohort and re-checks | `src/tasks/visibility-recheck.js` (new), cohort in `config/visibility.json`, table `cohort_reads` | Day-0 snapshot exists for 25 companies; re-checks fire on day 14/28/42 |
| M8 | Reports | `scripts/visibility-report.js` (new) → `data/visibility/` | The brief's 7 files are written from the database on demand |

M1 first because it also protects the people search that is running today (D5).

---

## 2. M1: quota ledger

### `config/visibility.json` (new)

```json
{
  "about": "Network visibility experiment + connect strategy. See docs/design/connect-strategy-spec.md",
  "regions": ["NA", "EU", "AU"],
  "quota": {
    "monthTimeZone": "America/Los_Angeles",
    "plan": { "people": 220, "recheck": 50, "invite": 40, "reserve": 30 },
    "reserveOpensDay": 22,
    "_note": "commercial-use views per calendar month (resets midnight PST on the 1st). From reserveOpensDay the reserve is shared by any share that ran out, people search first."
  },
  "send": {
    "weekdayTarget": [4, 6],
    "weekendTarget": [0, 2],
    "perDrain": 2,
    "gapSeconds": [45, 150],
    "maxPerCompanyPerDay": 1,
    "inPlace": true,
    "guard": { "minAgeDays": 14, "minSample": 20, "halveBelow": 0.25, "stopBelow": 0.15 },
    "flagPendingAfterDays": 21
  },
  "weights": { "relevance": 0.30, "bridge": 0.25, "acceptance": 0.20, "diversity": 0.15, "longterm": 0.10 },
  "portfolio": { "maxPerCompany": 3, "maxCountryShare": 0.4, "maxArchetypeShare": 0.5 },
  "experiment": {
    "startedAt": null,
    "cohort": [],
    "cohortDepthRounds": 3,
    "recheckDays": [14, 28, 42],
    "groupsTest": { "joinedAt": null, "noInvitesUntilDay": 42 }
  }
}
```

### `src/quota.js` (new)

Separate database `data/quota.db` so a busy `people.db` never blocks it.

```sql
CREATE TABLE IF NOT EXISTS quota (
  at TEXT, month TEXT, share TEXT, page_class TEXT, counts INTEGER, ref TEXT
);
CREATE INDEX IF NOT EXISTS quota_month ON quota (month, share);
```

| Export | Behaviour |
|---|---|
| `monthKey(d = new Date())` | `YYYY-MM` in `America/Los_Angeles` (LinkedIn resets at midnight PST on the 1st) |
| `record(share, pageClass, ref)` | Inserts one row; `counts` = `COUNTS[pageClass]` |
| `used(month = monthKey())` | `{people, recheck, invite, reserve, other, total}` counting only `counts = 1` rows; use beyond a share's plan is booked to `reserve` |
| `allowed(share)` | `true` if the share has room, or the reserve has room and today ≥ `reserveOpensDay` (people search first: other shares may use the reserve only when `people` isn't at its limit) |
| `why(share)` | Human-readable reason when not allowed, e.g. `"people share used 220/220 this month; reserve opens on the 22nd"` |

Page classes and whether they count (design F3; unknowns counted conservatively):

| `page_class` | Counts | Where it's recorded |
|---|---|---|
| `people_tab` | 1 | `search-people.js` opening a company's People tab; `visibility-recheck.js` |
| `people_search` | 1 | keyword employee search in `search-people.js`; company search result pages are **not** people searches → `company_search` |
| `profile` | 1 (until §8.1 says otherwise) | `connect-people.sendOne` |
| `company_search`, `company_page`, `content_search`, `own_connections`, `invitations`, `in_place` | 0 | logged for visibility only |

Hooks (one line each, next to the existing `cs.countView()` calls): `search-people.open`/`clickTo` pass a class; `connect-people.sendOne` records `('invite','profile', person_key)`; the in-place path records `('invite','in_place', person_key)` with 0.

Gate checks:

- `scripts/post-batches.js` `peoplePending()`: return 0 when `!quota.allowed('people')` and log `why` once per hour.
- `search-people.js`: before opening each company, `if (!quota.allowed('people')) stop batch` (same exit as the daily page budget).
- `connect-people.connectBlocked()`: for the profile path, `!quota.allowed('invite')` → `"invitation visits used for this month"`; the in-place path is never quota-blocked.
- `visibility-recheck.js`: `allowed('recheck')` before each company.
- The existing `people-limit.json` stop stays as the last line of defence.

Dashboard: `GET /api/network/quota` → `{month, plan, used, allowed: {people, recheck, invite}}`; a small "This month" line on the people page header.

---

## 3. M2: capture on the People tab (no extra pages)

### `readPeople()` changes (`src/tasks/search-people.js`)

Return two extra fields, computed in the same `page.evaluate`:

- `degrees: {'1st': n, '2nd': n, '3rd': n, '3rd+': n, unknown: n}` over the visible cards in `out`.
- `hiddenCards: [{headline}]`: for each "LinkedIn Member" card, the first non-junk line after it (the title line), if any.

`saveAll()` already merges per scroll round; extend it to merge `degrees` (by slug, so a card is counted once) and `hiddenCards` (dedupe by headline + order).

### New tables (`src/people-store.js`)

```sql
-- one row per People-tab read (people search or re-check)
CREATE TABLE IF NOT EXISTS vis_obs (
  id INTEGER PRIMARY KEY, company_key TEXT, at TEXT,
  run_kind TEXT,            -- 'people-search' | 'recheck'
  method TEXT,              -- 'people-tab' (re-checks never use keyword search)
  depth INTEGER,            -- scroll rounds actually done
  members INTEGER, seen INTEGER, hidden INTEGER,
  deg1 INTEGER, deg2 INTEGER, deg3 INTEGER, deg3p INTEGER, deg_unknown INTEGER,
  cohort INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS vis_hidden (obs_id INTEGER, headline TEXT);
-- every visible card, not only the 5 saved per company (bridge evidence)
CREATE TABLE IF NOT EXISTS seen_cards (
  person_key TEXT, company_key TEXT, name TEXT, headline TEXT, location TEXT,
  degree TEXT, mutual TEXT, member_id TEXT, first_seen TEXT, last_seen TEXT,
  PRIMARY KEY (person_key, company_key)
);
```

Exports: `logVisObs(companyKey, obs) → id`, `saveSeen(cards, companyKey)` (upsert), `mutualNames()` → `Map<name, Set<company_key>>` parsed from `mutual` with the same regex as `vis-stats.mjs` (`"X is a mutual connection"`, `"X, Y and 3 other mutual connections"`).

In `search-people.js`, at the end of each company (where `logRun` is called): `logVisObs` with `run_kind: 'people-search'`, then `saveSeen(r.cands.map(x => x.p))`. No change to which 5 people are saved.

Size: roughly 25 rows per company read, ~3–5k rows a month. Fine for SQLite.

---

## 4. M3: invitation tracking

### `connect_queue` grows (no new table)

```sql
ALTER TABLE connect_queue ADD COLUMN source TEXT;      -- 'button' | 'network' | 'manual' (found on Sent page) 
ALTER TABLE connect_queue ADD COLUMN path TEXT;        -- 'profile' | 'in_place'
ALTER TABLE connect_queue ADD COLUMN archetype TEXT;   -- frozen at approval, for per-archetype KPIs
ALTER TABLE connect_queue ADD COLUMN score REAL;       -- frozen at approval
ALTER TABLE connect_queue ADD COLUMN reason TEXT;      -- one line shown to you; never sent
ALTER TABLE connect_queue ADD COLUMN cohort INTEGER DEFAULT 0;
ALTER TABLE connect_queue ADD COLUMN last_on_sent TEXT;
ALTER TABLE connect_queue ADD COLUMN accepted_at TEXT;
ALTER TABLE connect_queue ADD COLUMN closed_at TEXT;   -- left Sent without becoming a connection
```

States add `accepted` and `closed` to `queued · sending · sent · pending · connected · failed`. Existing rows get `source = 'button'`. `queueConnect(key, meta = {})` takes `{source, archetype, score, reason}`.

### `src/tasks/invite-tracker.js` (new)

- Opens `https://www.linkedin.com/mynetwork/invitation-manager/sent/` via the usual `open()` (feed first 30% of the time), scrolls with `humanScroll` until the list stops growing or 3 rounds.
- Reads each row: profile slug, name, headline, "Sent N days ago".
- For each: if in `connect_queue` → set `last_on_sent = now`, state `sent` if it was `pending`. If unknown and the person is not in `people`, insert a minimal `people` row and a `connect_queue` row with `source = 'manual'`, state `sent`.
- Rows in state `sent`/`pending` with `last_on_sent` older than this read and not on the page → `left_sent`; resolved by M4 (accepted) or after 3 days → `closed`.
- Records quota `('other','invitations')` (doesn't count).
- Schedule entry `invite-tracker` daily at 10:20, jitter 40, days 0–6.

---

## 5. M4: own-connections inventory

### `src/tasks/network-inventory.js` (new)

- Opens `https://www.linkedin.com/mynetwork/invite-connect/connections/` (default sort "Recently added").
- Scrolls until it meets 5 already-known connections in a row, or `maxRounds` (3 a day; the first full inventory is spread over several days by keeping a `cursor` in `data/network-inventory.json`).
- Stores to:

```sql
CREATE TABLE IF NOT EXISTS my_connections (
  slug TEXT PRIMARY KEY, name TEXT, headline TEXT, first_seen TEXT, last_seen TEXT, connected_on TEXT
);
```

- For each connection found: `people.degree = '1st'` if the person exists; a `connect_queue` row in `sent`/`pending`/`left_sent` → `accepted`, `accepted_at = connected_on ?? now`.
- Records quota `('other','own_connections')` (doesn't count; F3).
- Schedule entry `network-inventory` daily at 16:05, jitter 45.

Archetype of a connection is computed on read (`archetypeOf(headline)`), never stored.

---

## 6. M5: archetypes, candidates and scoring

### `archetypeOf(headline, company)` in `src/people-classify.js`

Ordered rules, first match wins; returns `{key, label}`:

| key | Matches (headline, case-insensitive) or company type |
|---|---|
| `events_recruiter` | recruit, talent (acquisition/partner), headhunt, executive search **and** event/exhibition/hospitality in headline or company |
| `association` | association, society, federation, chamber, council, community lead/manager/builder; or company type association/non-profit |
| `event_tech_sales` | sales/BD/account/partnership role **and** company category E (infrastructure & services) or event tech/ticketing/registration/app/platform terms |
| `sponsorship_bd` | sponsorship, exhibition sales, partnerships, commercial **at an event organiser** (categories A/B) |
| `gtm_agency` | GTM, RevOps, demand gen, growth, outbound, lead gen, agency founder/owner outside events |
| `target_employee` | anyone else whose company is tier target/secondary |
| `other` | everything else |

### `src/network-score.js` (new)

`candidates({limit, includeApproved})` builds the pool, scores and diversifies. Pure Node over `people.db`, `companies.db`, `my_connections`; no LinkedIn access.

**Pool:**
- `people` (saved) ∪ `seen_cards` (all visible cards), keyed by `person_key`, with every company they were seen at.
- Excluded: degree `1st`; any `connect_queue` row not `failed`; status `skip`/`not now`; website-only people (no `in/` key); hidden "LinkedIn Member" cards (no key anyway); **region**: `regionOf(person.location) ?? companyRegion(company)` is `OTHER` (D4); during the groups test window (`groupsTest.joinedAt` → day 42) the whole list is returned with `sendPaused: true`.

**Factors, each 0–5** (evidence string kept for each):

| Factor | Formula |
|---|---|
| Relevance R | company tier target 3 / secondary 2 / other 0; +1 if `fit` Decision-maker or Champion; +1 if the region is known and in the targets; archetypes `association`/`event_tech_sales`/`events_recruiter` get a floor of 2. Cap 5 |
| Bridge B | `n` = distinct target/secondary companies they were seen at: 1→1, 2→3, ≥3→4. Archetype prior: events_recruiter 3, association 3, event_tech_sales 3, sponsorship_bd 2, gtm_agency 2, target_employee 1, other 0. `B = max(nScore, prior)`, +1 if their name appears as a mutual connection on cards at ≥2 target companies (`mutualNames()`). Cap 5 |
| Acceptance A | degree 2nd → 4, 3rd → 2, 3rd+/unknown → 1; +1 if the card has a mutual line. Once an archetype has ≥10 invitations aged ≥14 days: `A = 0.5·A + 0.5·(5 × measured acceptance rate)` |
| Diversity D | `k` = your 1st-degree connections at the same company + invitations sent/pending/queued there. k=0 → 5, 1 → 3, 2 → 1, ≥3 → 0 |
| Long-term L | Decision-maker 5, Champion 4, Influencer 2, Low priority 1; +1 if the company score ≥ 70. Cap 5 |

`score = 20 × (wR·R + wB·B + wA·A + wD·D + wL·L)` → 0–100, weights from `config/visibility.json`.

`confidence`: high when headline, location and degree are all known and the evidence includes ≥2 companies or a mutual; low when two of the three are missing; otherwise medium.

**Diversify (portfolio):** greedy over the score-sorted pool: skip a person if accepting them would exceed `maxPerCompany` (counting already queued/pending at that company), `maxCountryShare` of the list so far (from 10 picks on), or `maxArchetypeShare`. Skipped people stay in the list below the line with the reason.

**Reason line** (shown to you, never sent): built from the strongest factor, e.g. "Seen at 3 target organisers (X, Y, Z); 2nd degree via A".

---

## 7. M6: Network view, approval and smart sending

### API (`src/web.js`)

| Endpoint | Does |
|---|---|
| `GET /api/network/candidates?limit=60` | `{list: [{person_key, name, headline, company, country, region, archetype, degree, score, factors: {R,B,A,D,L}, evidence, confidence, reason, belowLine, whyBelow}], sendPaused}` |
| `POST /api/network/approve {keys: []}` | `queueConnect(key, {source:'network', archetype, score, reason})` for each; does **not** start a job (sending follows the daily plan) |
| `POST /api/network/skip {key}` | `setStatus(key, 'skip')` |
| `GET /api/network/kpis` | §9 numbers |
| `GET /api/network/quota` | §2 |
| `GET /api/network/cohort` / `POST /api/network/cohort/freeze` | §8 |

The existing `POST /api/people/connect` (single Connect click) stays exactly as it is: sends right away, `source = 'button'`, counts toward the caps and the daily target.

### Network view (`src/people.html`)

A third tab next to "By company" / "All people":

- **Plan strip:** "Today 3/5 sent · week 21/90 · this month: invitation visits 18/40 · acceptance 38% (n=42)". Guard state in red if halved/stopped.
- **Candidates table:** checkbox, name (link), company (hover popover as elsewhere), country, archetype chip, degree, score with a factor bar (R/B/A/D/L, tooltip shows evidence), confidence, reason. Below-the-line rows greyed with "why".
- Buttons: **Approve selected**, **Skip**. No note field anywhere (D2).
- **Experiment panel:** cohort day 0/14/28/42 hidden counts and uplift, acceptance by archetype, pending >21 days list (for you to decide; no withdraw button).

### Sending changes (`src/tasks/connect-people.js`)

1. **Daily target.** New `todayTarget()`: a random integer from `weekdayTarget` / `weekendTarget`, fixed per day (seeded by date, like the quiet-window jitter), stored in `data/connect-plan.json`. `connectBlocked` adds: `sent today (source network) ≥ todayTarget` → "today's plan done". **Button clicks (`source = 'button'`) ignore the daily target** but still respect the day/week caps.
2. **Order.** `connectQueued(limit)` sorts `button` first (you're waiting), then `network` by score; and skips anyone whose company already got an invitation today (`maxPerCompanyPerDay`).
3. **Acceptance guard.** `guardState()` over `network` invitations aged ≥ `minAgeDays`: if n ≥ `minSample` and rate < `halveBelow` → target halved; < `stopBelow` → network sends stop with the reason shown in the view. Button clicks are not stopped by the guard.
4. **In-place path.** New export `sendInPlace(page, h, log, companyKey)`: called by `search-people.js` and `visibility-recheck.js` after a company's cards are read and before leaving the page. For each approved, queued person of that company (max 1 per company per day) whose card is on the page, find the card's button with aria-label `Invite <full name> to connect` **inside the employee grid** (`!closest('aside')`, card contains the person's `/in/<slug>` link), `humanClick` it, wait, confirm the card's button now reads "Pending". If a dialog appears instead, use the same "Send without a note" handling as `sendOne`. Record `path = 'in_place'`, quota class `in_place` (0). On any doubt (button not found, name mismatch) leave the person queued for the profile path.
5. **Groups-test window.** While `groupsTest.joinedAt` is set and today < day `noInvitesUntilDay`, network sends are paused (button clicks still work, but are logged as confounders in the experiment).

### Scheduling

- `drainConnects` between companies in `search-people.js`: unchanged trigger, but `max = send.perDrain`, and it calls `sendInPlace` first.
- New schedule entry `connect-drip`: task `src/tasks/connect-people.js`, args `{max: 2}`, times `11:40` and `15:50`, jitter 35, all days. Fires only when the bridge is idle (existing scheduler behaviour). Does nothing if the plan for today is done.

---

## 8. M7: cohort and re-checks

### Freezing the cohort (`POST /api/network/cohort/freeze`)

From companies with a `vis_obs` row and `hidden ≥ 3`, region NA/EU/AU, tier target/secondary: pick 25 stratified by size band (micro/small/mid/large, proportional, at least 3 each where available), at most 40% from one country, at most 50% from one category. Writes `experiment.cohort` (company keys) and `experiment.startedAt` to `config/visibility.json`. The **day-0 read** is the first re-check run (fixed method), not the earlier people-search read, so all four reads are comparable.

Approved candidates at cohort companies get `cohort = 1` on their `connect_queue` row.

### `src/tasks/visibility-recheck.js` (new)

- Args `{day: 0|14|28|42, max: 5}`. Picks up to `max` cohort companies not yet read for that day (`cohort_reads`).
- For each: `allowed('recheck')`; open the company page, then the People tab through `clickTo` (like the people search does); `cohortDepthRounds` scroll rounds exactly, no keyword search, no "show more" beyond that; `readPeople`; `logVisObs({run_kind:'recheck', cohort:1, depth})`; `saveSeen`; then `sendInPlace` for approved people there.
- 3–6 minute gaps between companies; stops on quiet window, cooldown, pause, budget.

```sql
CREATE TABLE IF NOT EXISTS cohort_reads (company_key TEXT, day INTEGER, obs_id INTEGER, at TEXT, PRIMARY KEY (company_key, day));
```

- Schedule: entry `visibility-recheck` with times `10:50`, `14:40`, `17:30`, jitter 25; the task itself returns at once unless a re-check day is due (`startedAt + day` ≤ today and not complete). 25 companies at 5 per run ≈ 2 days per re-check.
- Day 0 also runs a **second** day-0 read 2–3 days later on the same cohort to measure run-to-run noise (design §7). Stored as `day = 1`.

---

## 9. KPIs (computed on read, `src/network-score.js` → `kpis()`)

| KPI | Definition here |
|---|---|
| Acceptance rate | `accepted / (sent + pending + accepted + closed)` for invitations aged ≥14 days; by week sent, archetype, source, path |
| Visibility uplift | cohort: Σ max(0, hidden_day0 − hidden_dayN) / Σ hidden_day0, with the day-0/day-1 difference shown as the noise band |
| Unhidden per accepted | (hidden_day0 − hidden_dayN) / accepted connections in the same window |
| Coverage | named / (named + hidden) by country, size band, category, from latest `vis_obs` per company |
| Concentration | share of accepted connections in the top company / country / archetype |
| Negative signals | pending > 21 days, `closed` count, weekly-limit hits, cooldowns in the window, guard state |

Every KPI is labelled [Observed]; uplift and per-accepted are shown with the attribution caveat (design §7) and the dates of confounders (group joined, button sends during the groups window).

---

## 10. M8: reports

`node scripts/visibility-report.js` → `data/visibility/` (no LinkedIn access):

| File | Content |
|---|---|
| `linkedin_visibility_research.md` | Copied from design §2 with the check date |
| `network_expansion_strategy.md` | Current weights, archetype ranking from KPIs, portfolio limits, the plan for the next 2 weeks |
| `candidate_shortlist.csv` | `name, profile_url, company, country, archetype, degree, score, R, B, A, D, L, confidence, evidence, reason` |
| `visibility_baseline.csv` | cohort day 0 and day 1: `company, country, size_band, members, seen, hidden, deg1, deg2, deg3, deg3p, depth, read_at` |
| `experiment_tracker.csv` | every `connect_queue` row with archetype, source, path, sent/accepted/closed dates and the company's hidden count before/after |
| `outreach_drafts.md` | the reason line per approved person (for you; nothing is sent with it, D2) |
| `executive_summary.md` | KPIs, top 10 next actions, open questions |

---

## 11. Settings, UI and docs touched (summary)

- New: `config/visibility.json`, `src/quota.js`, `src/network-score.js`, `src/tasks/invite-tracker.js`, `src/tasks/network-inventory.js`, `src/tasks/visibility-recheck.js`, `scripts/visibility-report.js`.
- Changed: `src/people-store.js` (tables, `queueConnect` meta, states), `src/people-classify.js` (`archetypeOf`), `src/tasks/search-people.js` (capture, quota, `sendInPlace`), `src/tasks/connect-people.js` (target, order, guard, in-place, quota), `scripts/post-batches.js` (quota gate; restart needed once), `src/web.js`, `src/people.html`, `config/schedule.json` (4 entries), `README.md`.
- Runner restart: only after M1 (post-batches.js is not hot-reloaded). Everything else hot-loads.

## 12. Open items the build will settle (not blockers)

1. Whether profile visits count toward the limit (design §8.1). If LinkedIn's limit page appears while the ledger shows the people share far from 220, assume they do and keep `profile: 1`; if a month passes with the ledger's total > 300 and no limit page, set `profile: 0` and raise `send.weekdayTarget`.
2. The exact DOM of People-tab card Connect buttons for the in-place path. Verified with a dry run (`connect-people.js {dryInPlace: companyKey}`) on one company before it is switched on.
3. The Sent page's row structure in the 2026 layout; the 2026-11-18 scratch read (`sent-invites.mjs`) is the starting point.
