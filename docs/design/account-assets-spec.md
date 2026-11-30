# Account intelligence: specification

Status: approved for implementation · Builds on: `docs/design/account-assets.md` (what to collect and why)

## 1. Purpose

For every relevant events company, the system collects a **dossier** and works out a **priority score with the
reasons behind it**. Together they answer four questions:

1. **Pitch them at all?** Fit and need.
2. **Pitch what?** Seller side (sponsors and exhibitors), buyer side (delegates), both, or the supplier angle.
3. **To whom?** The best decision-maker and the warmest way in.
4. **When, and with what proof?** The next event, weeks left to sell, urgency signals, and a sample list of their
   own likely sponsors.

The dossier carries the facts needed to fill the offer:

> N qualified [sponsor] meetings for **[event] before [date]**. Here are **[named lookalike sponsors]**. First
> meetings in 3 weeks, done for you.

Writing the copy is out of scope for now. The dossier supplies the facts.

### Non-goals (this phase)

- Sending messages or emails, and any LinkedIn action except reading.
- Premium or Sales Navigator data.
- Finding email addresses. That is a later stage of the outreach desk and uses the same account key.
- An LLM writing copy.

## 2. Constraints, which are carried over and binding

- **Read-only on LinkedIn.** Never click Follow, Connect, Apply, Save, React, Comment or Join, and never send
  messages. Opening "… more" on a post, opening and closing a "More" menu, scrolling and hovering are allowed.
- **The same pacing as every LinkedIn task** (`src/human.js`, `src/net-browse.js`):
  - quiet windows;
  - the shared daily page budget (`dailyPageBudget`, counted in `company-store.countView`);
  - cooldown after a check page;
  - the monthly allowance shares (`src/quota.js`);
  - Hold, pauses and `config/work.json` "off".
- **Regions:** only NA, EU and AU (`src/regions.js`).
- **Website reads** use their own headless Edge, as `scripts/website-people.js` does. They cost nothing on LinkedIn.
  They are polite: they respect robots.txt, read at most 6 pages per site, and pause 1.5–4 s between pages.
- **One bridge job at a time.** Collection runs as bridge jobs and yields to invitations: it sends due ones between
  companies, as the company and people searches already do.
- **Configuration is re-read fresh and code is re-imported on every run, so no restart is needed.** Only the
  detached loops are restarted, and that is done by us.

## 3. Architecture

```
                 config/assets.json (collectors, TTLs, weights, lexicons, budgets)
                                │
  Accounts page ──► /api/assets/enqueue ──► asset_jobs (queue, data/assets.db)
  (one / batch)                               │
                     ┌────────────────────────┴──────────────────────────┐
                     ▼                                                   ▼
     src/tasks/collect-assets.js  (bridge, LinkedIn)       scripts/web-assets.js  (detached, headless Edge)
       collectors: li-posts · li-jobs · li-events             collectors: web-events · web-sponsors ·
                   dm-profile                                             web-prospectus
                     └────────────────────────┬──────────────────────────┘
                                              ▼
           account_assets · account_signals · account_events · account_orgs   (data/assets.db)
                                              │
       derived collectors (no pages): team · vertical · gap-list · followers-trend
                                              ▼
                src/assets/score.js (fit × need × timing × access, with evidence; computed on read)
                                              ▼
            /accounts (ranked list) · /accounts#<key> (dossier) · Operations (queue) · CSV export
```

### Code layout (new)

| Path | Role |
| --- | --- |
| `src/assets/store.js` | `data/assets.db`: schema, writes, reads, freshness |
| `src/assets/collectors/*.js` | one module per collector (contract in §5) |
| `src/assets/extract.js` | pure extractors: dates, events, urgency, prices, org mentions, job roles |
| `src/assets/score.js` | scoring and explanation, computed on read |
| `src/assets/vertical.js` | industry vertical of a company or event, for competitor sets |
| `src/tasks/collect-assets.js` | bridge task: drains LinkedIn collectors from the queue |
| `scripts/web-assets.js` | detached loop: drains web collectors from the queue |
| `src/accounts.html` | the Accounts page with list and dossier |
| `config/assets.json` | everything that can be tuned |

## 4. Data model (`data/assets.db`, SQLite WAL)

Its own database file, so heavy writes never lock `people.db` or `companies.db`. It is joined on `company_key`.

```sql
-- one row per collected fact; the value is typed JSON; the newest row per (company, kind, key) is current
CREATE TABLE account_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_key TEXT NOT NULL,
  kind TEXT NOT NULL,          -- see the asset kinds below
  key TEXT,                    -- distinguishes several items of one kind (e.g. job id, event slug)
  value TEXT NOT NULL,         -- JSON
  source TEXT,                 -- 'li-posts' | 'web-sponsors' | ... (collector id)
  source_url TEXT,
  confidence REAL,             -- 0..1
  collected_at TEXT NOT NULL,
  UNIQUE (company_key, kind, key, collected_at)
);
CREATE INDEX aa_company ON account_assets (company_key, kind, collected_at);

-- dated, weighted evidence for scoring (append-only; superseded by newer evidence of the same type)
CREATE TABLE account_signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_key TEXT NOT NULL,
  type TEXT NOT NULL,          -- urgency.extended_deadline · hiring.sponsorship_sales · event.upcoming · ...
  at TEXT NOT NULL,            -- when it happened (post date, job date), not when we saw it
  seen_at TEXT NOT NULL,
  weight REAL NOT NULL,        -- from config/assets.json signal weights
  evidence TEXT,               -- the quote / title / URL that proves it
  source TEXT, source_url TEXT,
  UNIQUE (company_key, type, evidence)
);

-- the company's events (the thing being sold): one row per edition
CREATE TABLE account_events (
  company_key TEXT NOT NULL,
  event_slug TEXT NOT NULL,    -- normalised name + year
  name TEXT, edition TEXT, starts_on TEXT, ends_on TEXT, city TEXT, country TEXT, venue TEXT,
  url TEXT, linkedin_url TEXT, vertical TEXT, audience TEXT, attendees_claim INTEGER, exhibitors_claim INTEGER,
  source TEXT, confidence REAL, updated_at TEXT,
  PRIMARY KEY (company_key, event_slug)
);

-- other organisations around an account: their sponsors, exhibitors, partners, media partners
CREATE TABLE account_orgs (
  company_key TEXT NOT NULL,   -- the events company
  org_key TEXT NOT NULL,       -- LinkedIn company key when known, else 'web:<normalised name>'
  org_name TEXT,
  role TEXT,                   -- sponsor · exhibitor · partner · media_partner · client
  tier TEXT,                   -- headline / gold / silver ... when stated
  event_slug TEXT,
  source TEXT, source_url TEXT, seen_at TEXT,
  PRIMARY KEY (company_key, org_key, role, event_slug)
);

-- collection queue (one row per company × collector run)
CREATE TABLE asset_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_key TEXT NOT NULL,
  collector TEXT NOT NULL,
  lane TEXT NOT NULL,          -- 'linkedin' | 'web' | 'derived'
  priority INTEGER DEFAULT 50, -- lower = sooner; one-off "collect now" = 10
  state TEXT NOT NULL,         -- queued · running · done · skipped · failed
  requested_at TEXT, started_at TEXT, finished_at TEXT,
  requested_by TEXT,           -- 'dashboard' | 'batch:<filter>' | 'refresh'
  error TEXT, pages INTEGER DEFAULT 0, profile_views INTEGER DEFAULT 0
);
CREATE INDEX aj_state ON asset_jobs (state, lane, priority, requested_at);
```

### Asset kinds (values are JSON)

| kind | key | value |
| --- | --- | --- |
| `team` | – | `{ total, byFunction:{sponsorship,commercial,audience,marketing,revops,...}, sdr:n, salesShare, decisionMakers:[person_key] }` |
| `posts_summary` | – | `{ posts, last30, avgReactions, medianReactions, lastPostAt, cadencePerWeek, topics:[...] }` |
| `followers` | – | `{ followers, at }` (one row per snapshot; the trend comes from the history) |
| `job` | job id | `{ title, function, seniority, location, postedAt, url, tools:[...] }` |
| `prospectus` | url | `{ currency, packages:[{name, price, includes}], standPricePerSqm, url }` |
| `dm_profile` | person_key | `{ title, startedRoleAt, tenureMonths, previous, recentTopics:[...], mutuals:n, lastActiveAt }` |
| `outbound_maturity` | – | `{ level:'none'|'some'|'team', evidence:[...] }` |
| `vertical` | – | `{ vertical, confidence, from:[...] }` |
| `gap_list` | event_slug | `{ competitors:[company_key], candidates:[{org_key, org_name, seenAt:[event], tiers}], built_at }` |

## 5. Collector contract

Each collector is a module in `src/assets/collectors/` that exports:

```js
export default {
  id: 'li-posts',
  lane: 'linkedin',                  // linkedin | web | derived
  ttlDays: 7,                        // stale after this many days → eligible for refresh
  cost: { pages: 2, profileViews: 0 },   // expected; used for estimates and budget checks
  needs: ['linkedin_url'],           // fields that must exist on the company, else 'skipped'
  appliesTo: (company) => true,      // e.g. dm-profile only for top accounts
  async collect(ctx, company) {      // ctx: { page?, h, log, b (net-browse browser), cfg, extract, store }
    return { assets: [], signals: [], events: [], orgs: [], pages: 2, profileViews: 0 };
  },
};
```

The orchestrator owns everything a collector shouldn't:

- queue state;
- budget, pause, quiet and cooldown checks before each company;
- `countView` and quota records through `b.open`;
- writing the results in one transaction;
- error capture, where a failure in one collector never stops the batch;
- draining due invitations between companies.

### 5.1 Collectors

| id | lane | TTL | LinkedIn cost | Reads | Produces |
| --- | --- | --- | --- | --- | --- |
| `team` | derived | 1 d | 0 | `people.db` with `people-classify` | `team`, `outbound_maturity` (partial), signal `team.thin_sales` |
| `li-posts` | linkedin | 7 d | 1 page + 3–8 scrolls | `/company/<slug>/posts/?feedView=all` | `posts_summary`, `followers`, events (from text), orgs (company mentions), urgency signals, `event.upcoming` |
| `li-jobs` | linkedin | 7 d | 1 page (+1 if "See all jobs") | `/company/<slug>/jobs/` | `job` rows, signals `hiring.*`, tools seen in job titles and snippets |
| `li-events` | linkedin | 30 d | 0–2 pages | the About page's "affiliated pages" / showcase links, `/company/<slug>/events/` when present | events and their LinkedIn URLs, `attendees_claim` |
| `web-events` | web | 30 d | 0 | the website's events, calendar and home page | events with dates, city, venue, attendee and exhibitor claims |
| `web-sponsors` | web | 30 d | 0 | `/sponsors`, `/exhibitors`, `/partners`, `/exhibitor-list` and the like, including logo walls (alt text, link host) | orgs (sponsor, exhibitor, partner) with tier headings |
| `web-prospectus` | web | 30 d | 0 | links matching `prospectus`, `sponsorship`, `exhibit`, `media pack`, `rate card` (HTML or PDF) | `prospectus`, signal `pricing.known` |
| `dm-profile` | linkedin | 45 d | 1–2 profile views (`recheck` share) | the best decision-maker's profile and activity | `dm_profile`, signals `dm.new_in_role`, `dm.active_poster` |
| `vertical` | derived | 7 d | 0 | the company's description, specialties, event names and post topics | `vertical` |
| `gap-list` | derived | 7 d | 0 | `account_orgs` of competitors in the same vertical and region | `gap_list` for each upcoming event |
| `followers-trend` | derived | 7 d | 0 | the `followers` history | signal `audience.declining` or `audience.growing` |

**Order inside one company:**
1. `team` (free)
2. `li-posts`
3. `li-jobs`
4. `li-events`, only if `li-posts` found affiliated or event pages
5. the web lane in parallel
6. the derived collectors
7. `dm-profile`, only when the score after steps 1–6 puts the company in the top `dmProfileTopN` (default 40)

### 5.2 Page reading notes

These will be confirmed by probes in Phase 0.

- **Posts tab.**
  - Uses the same card model as `search-posts.js`: `div[role="listitem"]` with an `update-card-focus` component key.
  - Reads text (expanding "… more" only when the visible text has a trigger word), age, reactions, comments and
    mentioned company links (`a[href*="/company/"]` inside the text).
  - Stops after `postsMax` (25) or when posts are older than `postsMaxAgeDays` (120).
- **Jobs tab.** Reads the visible job cards: title, location, age. It never opens Apply.
- **About.** If `website` is missing, the orchestrator first queues the existing About-page read from
  `search-companies.js` (`toEnrich`) for that company, since the web lane needs the website.

## 6. Extractors (`src/assets/extract.js`, pure, data-driven)

All word lists, weights and patterns live in `config/assets.json`. The code only applies them.

- **Dates**
  - Absolute forms: "12–14 March 2027", "March 12, 2027", "12/03/2027" (EU first, then US when the day is over 12),
    "Q2 2027", and a year alone with a month.
  - Relative forms: "next month", "in 3 weeks", anchored to the post date.
  - Output: `{start, end, precision:'day'|'month'|'quarter'|'year'}`.
- **Event names**
  - Title-case n-grams that end in event words (Summit, Expo, Conference, Congress, Forum, Show, Festival, Awards,
    Week, Live), optionally with a year or edition ("10th").
  - Joined to dates and cities found in the same sentence or the next one.
  - Normalised as `event_slug = slug(name without year) + '-' + year`.
- **Urgency phrases.** Each type has its own weight:

  | type | example phrases | weight |
  | --- | --- | --- |
  | `urgency.extended_deadline` | "deadline extended", "early bird extended", "registration extended" | high |
  | `urgency.inventory_left` | "only N stands left", "few sponsorship opportunities remain", "last chance to exhibit" | high |
  | `urgency.selling` | "sponsorship opportunities available", "book your stand", "become a sponsor" | medium |
  | `urgency.call_for_speakers` | "call for speakers", "call for papers" | low (they're programming) |
  | `momentum.sold_out` | "sold out", "fully booked", "waiting list" (dampens need, raises fit) | − / + |
  | `momentum.record` | "record attendance", "biggest ever", "N% growth" | + fit |
  | `event.launch` | "launching", "inaugural", "new event", "first edition" | high (no rebook base) |

- **Organisation mentions.** Company links inside the post text, plus "thank you to our sponsors …" lists split on
  commas, "&" and "and". Phrases near the mention set the role: sponsor, exhibitor or partner.
- **Job roles.** Titles go through `people-classify.classifyPerson`, which gives function and seniority. The
  functions that matter here (sponsorship, commercial, audience, marketing, revops), plus SDR, BDR and "business
  development representative", become `hiring.<function>`.
- **Prices**
  - Currency and amount pairs (£, €, $, AUD, CAD, "GBP 12,500", "12.5k").
  - A package name taken from the nearest heading or table row header.
  - Stand prices recognised from "per m²", "per sqm" or "per square metre".
- **Outbound maturity**
  - `team` if the company has any SDR or BDR title, or a sales team of 3 or more with "new business" in the titles.
  - `some` if job ads mention outbound tools (Apollo, Outreach, Salesloft, Clay, Lemlist, Instantly, HubSpot
    Sequences).
  - Otherwise `none`.

## 7. Scoring (`src/assets/score.js`, computed on read; weights in config)

```
priority = 100 × fit^wf × need^wn × timing^wt × access^wa        (each factor 0.05..1; defaults wf=1, wn=1.2, wt=1, wa=0.6)
```

- **Fit.** Starts from the company's classification score (0–100 → 0–1), then:
  - organiser ×1.0, agency, production or tech ×0.8, adjacent ×0.4;
  - in region;
  - size band small or mid ×1.0, micro ×0.7, large ×0.8;
  - B2B ×1.0, B2C ×0.6;
  - `momentum.record` ×1.05.
- **Need.** 0.3 plus the sum of need signals, each `weight × decay(age, halfLife)`, capped at 1:
  - urgency signals, `event.launch`, `hiring.*`, `team.thin_sales`;
  - `outbound_maturity:none` +0.1;
  - `audience.declining` +0.1;
  - `momentum.sold_out` −0.2.
- **Timing**
  - The next event's weeks to go: 12–40 → 1.0, 6–12 → 0.7, 40–52 → 0.6, under 6 → 0.3, unknown → 0.5.
  - Plus `dm.new_in_role` (+0.15) and fresh urgency within 14 days (+0.15).
- **Access**
  - 0.4 to start;
  - +0.3 for an accepted invitation or a 1st-degree contact at the company;
  - +0.1 per mutual (up to +0.2);
  - +0.1 for a decision-maker identified;
  - +0.1 for a pending invitation.
- **Output:** `{ priority, factors:{fit,need,timing,access}, reasons:[{factor, text, evidence, url}], angle,
  nextEvent, weeksToGo }`.
  - `angle` is `seller`, `buyer`, `both` or `supplier`. It comes from the urgency types (stands or sponsorship mean
    seller, registration or delegates mean buyer) together with the team gaps.

The score is read live, so changing weights or word lists re-ranks every account at once. A small
`score_cache (company_key, priority, computed_at)` table is refreshed when the list endpoint runs, so sorting stays
fast.

## 8. Orchestration

- **Enqueue**
  - `POST /api/assets/enqueue` with `{ company_keys?: [...], filter?: {...}, collectors?: [...], refresh?: bool,
    priority? }`.
  - For each company it expands to the collectors whose `appliesTo` passes and whose `needs` are met.
  - It skips anything still fresh (younger than its TTL) unless `refresh` is set.
  - It de-duplicates against queued or running jobs, and returns a **cost estimate**
    (`{ linkedinPages, profileViews, webPages, companies, etaHours }`) before anything runs. A `dryRun: true` flag
    gives the estimate only.
- **LinkedIn lane** (`src/tasks/collect-assets.js`, a bridge job)
  - Takes `perRun` companies (default 6) by priority. All of one company's LinkedIn collectors run before the next
    company starts.
  - Between companies:
    - checks pause kind `assets`, Hold, quiet windows, budget and cooldown;
    - sends one due invitation (`sendDue`);
    - pauses for 20–60 s, sometimes with a feed glance, as `search-companies.js` does.
  - Stops cleanly. The rest stays queued.
- **Runner.** `scripts/post-batches.js` gets a fourth kind, `assets`, which runs when `asset_jobs` has queued
  LinkedIn jobs. It takes turns with companies and people, and the queue can be given a higher priority. The runner
  is a detached script, so we restart it ourselves.
- **Web lane** (`scripts/web-assets.js`, detached, own lock and log)
  - Runs continuously while web jobs are queued, holding 2 sites open at a time with at most 6 pages per site.
  - Respects robots.txt and pause kind `assets`.
  - Reads PDFs as text (Edge's PDF viewer text, or a small text extraction on the downloaded bytes in its own
    profile and folder, never the user's Edge).
- **Derived lane.** Runs inline: after any collector writes, and on read when stale.
- **Refresh.** A daily derived job re-queues stale assets for the top `refreshTopN` accounts (default 100) only.
- **Budget split.** The LinkedIn page budget is shared, so `assets` may use at most `assetsShareOfBudget` (default 40%)
  of the day's pages. Profile views come from the `recheck` share, capped at `dmProfilesPerDay` (default 6).

### Capacity

| Collection | Pages per company | Companies per day |
| --- | --- | --- |
| Tier 1, LinkedIn | about 2.5 | at a 40% share of a 260-page budget (about 100 pages), **about 40 a day** |
| Web | 0 LinkedIn pages | about 300 a day |

The 800 target and secondary accounts take about 3 weeks on LinkedIn. The top 200 take 5 days.

## 9. API (in `src/web.js`, hot-reloaded)

| Method | Path | Returns |
| --- | --- | --- |
| GET | `/accounts` | the page |
| GET | `/api/accounts?tier=&type=&region=&vertical=&minScore=&has=&sort=&limit=` | ranked list: `{company, priority, factors, angle, nextEvent, weeksToGo, topSignals[3], freshness{collector:age}}` |
| GET | `/api/accounts/:key` | full dossier: company, people (top 5), team, events, signals timeline, orgs, jobs, prospectus, dm profile, gap list, score breakdown, collector freshness and last errors |
| POST | `/api/assets/enqueue` | as in §8, with the estimate |
| POST | `/api/assets/cancel` | `{ ids? , company_key?, all? }` |
| GET | `/api/assets/queue` | counts by lane and state, running job, today's pages and profile views used, ETA |
| GET | `/api/accounts.csv` | the ranked list with key facts, for Clay or a sequencer |

## 10. Pages

### 10.1 Accounts (`/accounts`, a new nav item between Outreach and People)

- **Toolbar**
  - filters: tier, company type, region, vertical, angle, "has upcoming event", "has urgency", "not collected";
  - search;
  - sort by priority, weeks to go or freshness.
- **Ranked list** of dense rows, one per company:
  - priority with a 4-segment factor bar (fit, need, timing, access);
  - name and type;
  - next event and weeks to go;
  - the top 3 signal chips (e.g. "early bird extended · 9 d", "hiring sponsorship sales", "new event");
  - people on the desk and their acceptance state;
  - freshness dots.
- **Batch bar**
  - "Collect for selected or top N or this filter";
  - a collector picker;
  - a live estimate (LinkedIn pages, profile views, ETA) before confirming.
- **Queue strip** with running, queued, today's pages against the cap, and Pause or Resume for assets.

### 10.2 Dossier (`/accounts#company/<slug>`, a full-width panel)

- **Header:** name, type, size, HQ, website, LinkedIn, priority and the reasons behind it, the angle, and "Collect
  now", which queues at priority 10.
- **Offer facts card**, with copy deferred:
  - next event, date and weeks to go;
  - package prices (what one deal is worth);
  - their sponsors (count, with tier mix);
  - **gap-list sample** (the top 10 lookalike sponsors and where else they sponsor);
  - the urgency quote and date;
  - the hiring role;
  - outbound maturity.
- **Events** timeline (past and upcoming editions).
- **Signals** timeline, with dated evidence and links.
- **People:** the top decision-makers with fit, invitation and acceptance state, outreach stage, and a link to the
  outreach desk.
- **Collected data:** each collector's last run, status, how old it is, and its error if any, with a re-run button.

### 10.3 Operations page

An **Accounts collection** tile shows queue counts, the running company, pages used against the cap, and the ETA.

## 11. Configuration (`config/assets.json`, read fresh)

```json
{
  "collectors": { "li-posts": { "enabled": true, "ttlDays": 7, "postsMax": 25, "postsMaxAgeDays": 120 },
                  "li-jobs": { "enabled": true, "ttlDays": 7 }, "li-events": { "enabled": true, "ttlDays": 30 },
                  "web-events": { "enabled": true, "ttlDays": 30 }, "web-sponsors": { "enabled": true, "ttlDays": 30 },
                  "web-prospectus": { "enabled": true, "ttlDays": 30 }, "dm-profile": { "enabled": true, "ttlDays": 45 } },
  "budget": { "assetsShareOfBudget": 0.4, "perRun": 6, "dmProfilesPerDay": 6, "dmProfileTopN": 40, "refreshTopN": 100,
              "web": { "concurrency": 2, "pagesPerSite": 6, "delayMs": [1500, 4000] } },
  "score": { "exponents": { "fit": 1, "need": 1.2, "timing": 1, "access": 0.6 }, "halfLifeDays": { "urgency": 21, "hiring": 30, "event.launch": 60 } },
  "signals": { "urgency.extended_deadline": { "weight": 0.35, "phrases": ["deadline extended", "early bird extended", "registration extended", "extended until"] },
               "urgency.inventory_left": { "weight": 0.35, "phrases": ["stands left", "stands remaining", "few sponsorship", "last chance to exhibit", "limited stands"] },
               "urgency.selling": { "weight": 0.15, "phrases": ["sponsorship opportunities", "book your stand", "become a sponsor", "exhibit with us"] },
               "event.launch": { "weight": 0.3, "phrases": ["inaugural", "first edition", "launching", "new event"] },
               "momentum.sold_out": { "weight": -0.2, "phrases": ["sold out", "fully booked", "waiting list"] },
               "hiring.sponsorship": { "weight": 0.3 }, "hiring.commercial": { "weight": 0.25 }, "hiring.audience": { "weight": 0.2 },
               "hiring.marketing": { "weight": 0.15 }, "hiring.sdr": { "weight": 0.2 }, "team.thin_sales": { "weight": 0.15 } },
  "verticals": { "energy": ["solar", "storage", "renewable", "energy", "ev charging", "hydrogen"], "fintech": ["fintech", "banking", "payments", "insurtech"],
                 "health": ["health", "pharma", "medtech", "hospital", "clinical"], "tech": ["ai", "cloud", "cyber", "data", "saas"],
                 "hr": ["hr", "talent", "recruit", "workforce"], "marketing": ["marketing", "advertising", "martech"], "infrastructure": ["rail", "highways", "construction", "infrastructure", "transport"] },
  "website": { "sponsorPaths": ["sponsors", "exhibitors", "exhibitor-list", "partners", "our-sponsors", "past-exhibitors"],
               "prospectusWords": ["prospectus", "sponsorship", "exhibit", "media pack", "rate card", "brochure"] }
}
```

## 12. Integration with existing modules

| Module | Integration |
| --- | --- |
| Company search (`search-companies.js`) | The About-page read is a prerequisite: accounts without a website are queued for enrichment first, ranked by priority |
| People (`people-store`, `people-classify`) | Source for `team`. The top 5 people per company are shown on the dossier |
| Connect strategy and daily fill | The fill's random picks favour people at accounts with the highest priority (an optional `fill.preferScore`). The Network tab shows the account's priority |
| Acceptance check | Gives the `access` factor (accepted, pending) |
| Outreach desk | Desk cards show the account's priority, angle and next event. The templates can use `{event}` and `{weeks}` when copy work starts |
| Operations | Queue tile, pause kind `assets`, Hold, and Stop current job |
| Clay (MCP, used in this assistant session only) | Optional, run by Claude in session on request. Fills missing websites or headcount for accounts that are high-priority but not enriched, within an agreed credit budget. Results are written back through `company-store.saveAbout`. Not part of the runtime |

## 13. Rollout phases and definition of done

| Phase | Scope | Done when |
| --- | --- | --- |
| **0. Probes** | `scripts/dev/19-company-posts-probe.js`, `20-company-jobs-probe.js`, `21-affiliated-events-probe.js` on 3 known organisers. They record the selectors and a sample of what they read | The selectors are confirmed and noted in `src/selectors.js` |
| **1. Store and team** | `src/assets/store.js`, the `team` and `vertical` collectors, `score.js` (fit and access only), and a basic `/accounts` list | Every target and secondary account has a team summary and an initial score, with no LinkedIn pages used |
| **2. LinkedIn lane** | `li-posts`, `li-jobs`, `collect-assets.js`, the queue, enqueue with an estimate, and the runner kind `assets` | 20 top accounts collected, with signals visible, pacing and budget respected, and due invitations still going out |
| **3. Web lane** | `web-events`, `web-sponsors`, `web-prospectus`, `scripts/web-assets.js`, and About reads prioritised for accounts with no website | Of the accounts that have a website, at least 60% have at least one event with a date, and sponsor lists are filled where they are published |
| **4. Dossier and scoring** | The full need and timing factors, the dossier page, the Operations tile, CSV export | The dossier shows the offer facts card, and the reasons behind each score are readable |
| **5. Decision-makers and gaps** | `dm-profile` for the top N, `gap-list` per vertical, `li-events`, `followers-trend` | The top 40 accounts have a decision-maker summary, and upcoming events have a gap-list sample |

Each phase is shippable on its own and immediately useful. Phase 1 needs no LinkedIn pages at all.

## 14. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| The LinkedIn layout changes | Selectors are kept in `src/selectors.js`. A collector that reads 0 items on a page known to have content is marked `failed: layout` and stops its lane for the day |
| Check page or limit | Existing cooldown. The assets lane stops with the other tasks |
| Wrong extractions (dates, sponsors) | Each item keeps its source URL and the matched text, with a confidence value. The dossier shows the evidence. Word lists live in config and can be tuned without code |
| Website blocks or heavy sites | Read only 6 pages per site, respect robots.txt, give up after timeouts. The web lane is separate from LinkedIn |
| Assets crowding out people and company searches | A budget share for assets, and turns in the runner |
| Old data driving decisions | TTLs, freshness dots, and refreshes only for the top accounts |

## 15. Decisions taken (so implementation doesn't stall)

- A separate `assets.db` is used, joined by `company_key`.
- The score is computed live, with a cache only for sorting.
- No LLM is used at runtime in this phase. Extraction is rule-based and tuned through config. An optional LLM
  extractor can be added later behind `extract.js`, using the same input and output.
- Profile views are only for the top `dmProfileTopN`, from the `recheck` share.
- Implementation order follows §13. Phase 0 and Phase 1 start first, and only Phase 0 opens LinkedIn pages (3
  companies).
