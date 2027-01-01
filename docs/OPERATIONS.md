# Operations reference (the original README)

Drives LinkedIn Jobs search in your own, already-open Edge (stable, Default profile) on demand: keywords, location,
every filter, results list, pagination and the detail pane. It runs only when you start it (a command now; a button
or schedule later) and paces itself with random and occasionally awkward delays.

> On Linux the browser, the website reader and the other tools are assigned first: [LINUX.md](LINUX.md). Where this page says Edge, it is the browser of that login.

## One-time per Edge session

1. In Edge open `edge://inspect/#remote-debugging` and tick **Allow remote debugging for this browser instance**.
2. `npm start` starts the system; it attaches once and stays attached. Click **Allow** in Edge when it asks.

Edge asks for approval on every new connection, which is why everything goes through one long-lived connection process per login (`src/broker.js`). An added login's browser has a folder of its own and does not ask.

Downloads: by default, Playwright redirects every download of the attached Edge into `%TEMP%\playwright-artifacts-*` under random names, and deletes them when it disconnects. To prevent that, `src/browser.js` hands downloads back to Edge's own setting (normally `Downloads`) on every attach. `POST /api/ops/downloads-default` does the same on the live connection, and the fill loop repeats it every 20 minutes.

## Commands

| Command | What it does |
| --- | --- |
| `npm start` | Start everything: the system process (dashboard, research, backup) and a worker for each login. What already runs is left alone |
| `npm run stop` | Stop everything at the next safe step. The browsers stay open; queued work, pauses and limits are kept |
| `npm run status` | One screen: state of every login, limits, what waits and what is wrong |
| `npm run walkthrough` | Exercise every control once and write `data/walkthrough-report.json` |
| `node scripts/run.js <file>` | Run any task/snippet module through the bridge |
| `npm run check` | Direct attach test, lists open tabs (triggers its own Allow prompt) |

## Triggers

| Trigger | How |
| --- | --- |
| Button | **Operations** page at http://127.0.0.1:9340/ (`npm run dashboard`). It shows the browser, conductor, quiet-window, hold and cooldown state, plus today's invitations (sent and planned), the monthly allowance and page budget, the **work queue** (running, waiting and why, just finished, with Stop and Cancel), a live job log, the timetable and history. Step in with **Hold**, **Resume**, **Do now** or **Stop current job**. Job searches are in the collapsed section. Every page shares a top bar with links, a live busy/held pill and a light/dark toggle (`src/nav.js`). Design: `docs/design/operations-dashboard.md` |
| Timetable | `config/plan.json`: local times and days, random jitter per run, and missed runs still fire within the grace window. The conductor queues each run. `config/schedule.json`, the bridge's own scheduler, is kept empty |
| Conductor | `scripts/conductor.js`, started at logon (`npm run autostart:install`). It is **the only thing that starts browser work**: one queue, one policy, and long tasks give way to more urgent work at their safe steps. See below |
| Command | `npm run search` (all enabled) or `node scripts/run.js src/tasks/run-searches.js "{\"only\":\"name\"}"` |
| Autostart | `npm run autostart:install` starts the whole system hidden, a minute after every logon (`autostart:remove` undoes it) |

Searches live in `config/searches.json`. Run records go to `data/runs/<date>.jsonl` and `data/history.jsonl`.

## Layout

- `config/settings.json` — browser profile path, reserved ports (9340 dashboard, 9341 bridge API, 9342 spare), delay ranges
- `src/browser.js` — reads Edge's `DevToolsActivePort` and attaches over CDP
- `src/bridge.js` — long-lived process; `POST /run {file}` runs a task in our tab
- `src/tab.js` — our own dedicated tab, tracked by CDP target id (`data/tab.json`); your other tabs are never touched
- `src/human.js` — `pause`, `humanClick`, `humanType`, `humanScroll`
- `src/selectors.js` — selector map + filter vocabulary + URL parameter notes
- `src/linkedin.js` — the driver: `openSearch`, `typeKeywords`, `setLocation`, `applyFilters`, `readFilters`,
  `listCards`, `openCard`, `goToNextPage`, `readDetail`, …
- `src/tasks/` — runnable tasks (`export default async ({ page, h, log }) => {}`)
- `scripts/dev/` — the exploration snippets used to map the page

## Filters supported

Date posted (Past 24 hours / week / month) · Easy Apply · Under 10 applicants · In my network · Verified ·
Workplace type (Remote / Hybrid / On-site) · Experience level (Entry-level / Senior / Manager / Director / Executive) ·
Employment type (Full-time / Part-time / Contract / Internship / Volunteer) · Company (typeahead) ·
Location (typeahead → geoId) + distance.

```js
await li.openSearch(page, { keywords: 'GTM engineer', geoId: 90009496, distance: 25 });
await li.applyFilters(page, { datePosted: 'Past week', inMyNetwork: true, workplaceType: ['Remote', 'Hybrid'], employmentType: ['Full-time'] });
```

## Events-industry company discovery

- Plan: `config/company-searches.json`. Each entry in `terms` (search term, category A–F, priority 1–3, optional LinkedIn industry filter) is searched once per location in `campaign`. Priority 1 runs in every campaign location, priority 2 in the first `pri2Geos`, priority 3 in the first `pri3Geos`. To retarget, edit `campaign` (`geos`, `categories`, `audience`, `maxPriority`, `companySize`, `minScore`).
- Search step (`src/tasks/search-companies.js`): reads the result cards and stops paging when a page adds little that is new and relevant. It then opens the About page of the best unread companies to get website, description, specialties, size, HQ and founding year. LinkedIn pages opened per day are capped by `defaults.dailyPageBudget`.
- Classification (`src/company-classify.js`):
  - Labels: business type, B2B/B2C, specializations, score 0–100, and tier (target / secondary / review / excluded), each with the matching phrases kept as evidence.
  - Computed whenever data is read, so editing the rules re-classifies everything already stored.
- Skipping: once a term's earlier searches return mostly irrelevant companies, already-known ones or nothing, its remaining searches are skipped as noisy, redundant or empty.
- Storage: `data/companies.db`, exported to `data/companies.json` and `data/companies.csv`. Page: http://127.0.0.1:9340/companies.
- Running: the conductor queues company, people and post batches in turns (`workMix` in `config/pacing.json`), with rests between them, and resumes after sleep or restart. One-off run: `POST /run {"file":"src/tasks/search-companies.js","args":{"max":2,"enrich":5}}`.

## People at the event companies

- Settings: `config/people-searches.json`.
  - Which company tiers to cover (default: target and secondary).
  - `regions`: only companies located in North America (`NA`), Europe (`EU`) or Australia (`AU`) are read; Asia (including the Middle East), Africa, Latin America and New Zealand are skipped. Companies with no readable location are kept. The location matching is in `src/regions.js`. The company search uses the same rule for About pages (`campaign.regions` in `config/company-searches.json`), and its search countries are limited to these regions.
  - How many companies per batch.
  - Daily LinkedIn page cap. The page counter is shared with the company search.
  - Size limit for reading a company's full staff list.
  - Role words for the employee search, and how many of them to use per company size.
- Search step (`src/tasks/search-people.js`):
  - Opens each company's LinkedIn People tab, best company score first.
  - Small companies: reads the whole list.
  - Larger companies: reads the first screen, then searches the tab for role words (director, head, sponsorship, founder, sales, marketing…).
  - Saves name, title line, connection degree and profile link.
  - People LinkedIn hides as "LinkedIn Member" are only counted.
  - If the company's About page was never read, it often reads it on the way.
  - It never connects, follows, messages or opens profiles.
- Pacing: the same as the company search.
  - Feed warm-up, card hovers, scrolling back, the insights carousel, a look at the Posts tab, idle drifts and long pauses.
  - Quiet windows, long breaks, the check-page cooldown and the daily cap.
  - If LinkedIn shows its monthly "commercial use limit", people search waits until the 1st of next month (`data/people-limit.json`, which you can delete to retry earlier).
- Roles (`src/people-classify.js`, worked out from the title line whenever data is read):
  - Seniority: Owner / C-suite, VP / Director / Head, Manager / Lead, Specialist / Executive, Junior / Assistant.
  - What they own: sponsorship and exhibition sales, sales and BD, audience and delegate acquisition, marketing, event or portfolio leadership, RevOps, content, operations…
  - Outreach fit: Decision-maker, Champion, Influencer, Low priority.
  - Angle: what to pitch. Seller side means filling sponsor and exhibitor pipeline; buyer side means bringing in delegates and buyers.
  - Score, and rank within the company.
- Storage: `data/people.db`, linked to companies by `company_key`, exported to `data/people.json` and `data/people.csv`. Outreach status and notes are set in the pages and stored there too.
- Pages:
  - http://127.0.0.1:9340/people groups people by company with the best contact first, with filters and CSV export. Keys: `s` shortlist, `c` contacted, `x` skip, `Enter` details.
  - Each LinkedIn person has two buttons:
    - **Message** opens a new LinkedIn message to them.
    - **Connect** sends a connection request without a note. Clicking it adds the person to a queue (the `connect_queue` table). If the browser is free, `src/tasks/connect-people.js` sends it at once from their profile, using the same human-like pacing. If a people batch is running, it is sent between two companies instead. The button then shows Queued, Invited, Pending, Connected or Retry, and the person's status changes to `invited`. Click again while the button says Queued to cancel.
    - Limits: `connectPerDay` and `connectPerWeek` in the config. LinkedIn's own weekly-limit message stops sending for 4 days (`data/connect-limit.json`). A LinkedIn check page triggers the usual cooldown.
  - In http://127.0.0.1:9340/companies, hover a company's green "people" badge for a quick look, or open the company for its People section.

## Network view: who to connect with (connect strategy)

Spec: `docs/design/connect-strategy-spec.md`. Settings: `config/visibility.json` (read fresh).

- **Network** tab on http://127.0.0.1:9340/people. It ranks people who could make more event-company employees visible to you, scored by relevance, bridge, acceptance, diversity and long-term value. Only North America, Europe and Australia; never anyone already connected or invited. **Approve** queues them. They go out 4–6 a weekday and 0–2 at weekends, always without a note. Your own Connect clicks skip the plan and go first.
- **Sending:** from a company's People tab while it's already open (no extra page view), otherwise from the profile. The guard halves the plan when acceptance falls below 25%, and stops approved invitations below 15%. Nothing is ever withdrawn automatically.
- **Monthly allowance** (`src/quota.js`, `data/quota.db`): People-tab views, people searches and profile visits are counted against LinkedIn's monthly commercial-use limit with a plan of people 220, invites 40, re-checks 50 and reserve 30. The people search stops for the month when its share is used.
- **Scheduled small tasks** (`config/plan.json`): `accept-check` and `network-inventory` (your Connections, daily) and `visibility-recheck` (cohort re-reads on days 0, 1, 14, 28 and 42 once the experiment is started from the Network tab).
- **Data:** `vis_obs`, `vis_hidden`, `seen_cards`, `my_connections` and `cohort_reads` in `data/people.db`, plus extra columns in `connect_queue`.
- **Reports:** `node scripts/visibility-report.js` writes the brief's 7 files to `data/visibility/`.
- **Daily fill** (planned and sent by the conductor, log `data/control.log`): uses the whole daily allowance (`fill.perDay`, 13 = ~91/week) by inviting random relevant people from the Network pool, one per company a day. Each invitation gets its own time spread across the day outside quiet windows (`not_before` in `connect_queue`, source `fill`). To stop it, set `fill.enabled` to false in `config/people-searches.json`.
- **Acceptance check** (`src/tasks/accept-check.js`, schedule `accept-check` at 10:20 and 18:40, settings `acceptCheck` in `config/people-searches.json`):
  - Timing: every invitation is first checked 24 h after it was sent. After that it is checked about daily for 2 weeks, every 3 days until day 30, then weekly until day 90.
  - Each run:
    1. reads Sent invitations, where still listed means pending;
    2. reads your newest Connections, where found means accepted;
    3. opens the profile only for invitations that left Sent without appearing in Connections (not while a complete Connections read is under 8 days old), at most 5 a run, from the re-check share of the monthly allowance. "1st" means accepted, Connect shown again means not accepted.
  - It opens nothing when no invitation is due.
  - Verdicts are stored in `connect_queue.check_at`, `check_result` and `checks`. The Operations page shows accepted, pending and not-accepted counts, the acceptance rate and how many are due a check.
  - It runs as kind `network`, so pausing searches doesn't stop it. A full hold does.
  - It replaces the separate `invite-tracker` schedule entry, which is now off.
  - Unconfirmed sends: when "Pending" isn't seen after the click, the sender looks again, then checks the More menu. When Connect is still offered, it is written down as **not sent**. A send nobody saw go out and that never appears on the Sent page is put back in the queue (at most 3 tries), then marked "never went out", never as an answer of theirs.
  - **The alarm:** when the last three did not go out, invitations stop except for one try a day until one goes through, and it stands under the problems on System. Reason: from 15 to 29 December 2026 LinkedIn's new Connect window (a plain `<dialog open>` without a role) was not recognised, "Send without a note" was never pressed, and 97 invitations were written down as sent. The records were repaired on 29 December; the old rows are in `data/never-sent-2026-12.json`, a copy of the data from before in `data/backups/2026-12-29-invitations/`.
  - On a profile, a visible Connect button or a Connect item under More means not accepted. A More menu alone proves nothing.
- **Checking the card button:** before relying on in-place sending, `POST /run {"file":"src/tasks/connect-people.js","args":{"dryInPlace":"company/<slug>"}}` reports the card buttons it would click for queued people at that company, without clicking.

## Accounts: where we stand with each events company

http://127.0.0.1:9340/accounts. Design: `docs/design/account-coverage.md`; Phases A–F are built.

- **Coverage ladder per company**, computed live from invitations, people and the outreach desk:
  0 Unmapped · 1 Mapped · 2 Touched · 3 Foot in the door · 4 Partially covered (a decision-maker accepted, or 2 or more accepted) · 5 Covered (the size-band target accepted, including a decision-maker: micro 2, small and mid 3, large 4) · 6 Warm (a reply) · 7 Opportunity (a meeting).
- **The page:**
  - A ladder strip with the number of companies per stage. Click a stage to filter.
  - A list with each company's stage, which roles we've reached (`DM`, `CH`, `IN`: accepted ✓, pending ⏳, queued …, no answer ○ or ✕, not invited •), its invitation funnel, accepted against target, the next step and the last contact.
  - Click a company for its relationship map (people by role and status) and a timeline of invitations, acceptances, messages and account events.
- **Linking invitations to companies:** every invitation is linked to its company when it's queued, and older ones are linked on read (from the person's company link, or the "at X" in their headline). Invitations to your own GTM network are set to `scope = 'network'` and left out.
- **Storage:** `data/accounts.db` holds tiers, status, owners, events and **daily snapshots** (taken by the conductor after 06:00), so trends build over time.
- The Operations page shows how many companies are at least partially covered.
- **Research pool and need score (Phase B).** Settings are in `config/accounts.json`.
  - **The pool** (`src/accounts/pool.js`): about 200 target or secondary events companies in NA, EU and AU, organisers first, 3–1,000 employees, not B2C, with no industry above 30%.
  - **LinkedIn lane** (`src/tasks/collect-assets.js`, conductor kind `assets`, which takes turns with the people and company batches in `workMix`). For each company it reads the About page if it was never read, then the Posts tab and the Jobs tab. That's about 2–3 pages per company. It gives way to invitations at its safe steps, like every batch.
  - **Website lane** (`scripts/web-assets.js`, its own headless Edge, kept running by the conductor). It reads the home page plus up to 5 pages about events, sponsors, exhibitors and the prospectus. It respects `robots.txt`, uses no LinkedIn pages, and pauses with Hold or `pause.js on assets`.
  - **What's extracted** (`src/accounts/extract.js`, with word lists in the config): urgency phrases (stands left, deadline or early bird extended, selling, sold out), event launches, event dates and names, hiring for commercial roles, sponsors, exhibitors and partners (mentions, logos and outbound links), package prices, the prospectus link, followers and posting cadence. Everything is stored in `data/accounts.db` (`src/accounts/research.js`) with its evidence.
  - **Need score** (`src/accounts/need.js`): 100 × the weighted sum of six factors: capacity (25%), unsold inventory (25%), timing (20%), deal value (10%), fit (10%) and access (10%). It's shown on the Accounts page (**Research pool** view, **Need** column, and a factor table with the evidence on each company's page). It stays "provisional" until the company has been researched.
- **Focus 50 (Phase C)** (`src/accounts/focus.js`; settings under `focus` in `config/accounts.json`).
  - **Tiers:**
    - **Focus** (cap 50): approved accounts first, then the best by rank score.
    - **Watch**: the next 150.
    - **Explore**: everyone else.
  - **Re-ranked** every hour by the conductor, after every team decision, and with the **Re-rank** button.
  - **Rank score:**
    - Researched companies: the need score.
    - Not yet researched: the missing research factors take the average of researched companies, shrunk to a prior while few are researched. An unknown company ranks as an average one, not as zero.
  - **Stability:**
    - An unapproved ("provisional") Focus account only loses its place to a challenger at least `swapMargin` (5) points better.
    - Approved accounts never leave without a person.
  - **Approval queue** (Accounts page → *Approval queue*): the top 70 with rank, need, the strongest evidence, the next event and the stage. Actions:
    - **Approve.** Refused when 50 are already approved.
    - **Set aside / Release**, with a reason. "Not a fit" and "conflict" disqualify the account; the other reasons rest it for 30 or 90 days, then it can come back.
    - **Undo.**
    - **Owner.**
  - **Provisional Focus accounts are worked as if approved**, so nothing waits for a person.
  - **Fit warnings** (`fitWarnings` in `focus.js`) lower the rank score and show in red on the queue and the Focus list:
    - dormant on LinkedIn: no post for 6 months (−10);
    - a student or university event (−15);
    - an event region outside NA, EU and AU in the name (−10);
    - a consumer event (−10).

    An account with a warning loses the swap-margin protection, and Watch accounts with a non-dormant warning get no invitations.
  - **Owners:** set the three names in `focus.owners`. Focus accounts are shared round-robin by load until someone picks an owner. An automatic owner is cleared when the account leaves Focus.
  - **On each company's page:** approve, set aside or release, owner, pause or resume, disqualify or requalify, and a team note. Every change is an account event in the timeline. The **You are** picker in the header records who made it.
  - **Elsewhere:**
    - Focus is the Accounts page's default view, with an owner filter.
    - The Operations page shows how many Focus accounts are at least partially covered.
    - The LinkedIn research lane re-reads Focus accounts first.
- **People for Focus (Phase D)** (settings under `focus` in `config/people-searches.json`).
  - **People batches take Focus accounts first**, best rank first: unread ones, then ones still missing a decision-maker (DM) or champion (CH).
  - **Revisits use role words aimed at the empty slot.** DM: director, founder, managing director… CH: sponsorship, partnerships, marketing, delegate… They stop as soon as the slot is found: at most 2 words per slot, 3 passes, 14 days apart.
  - **Skipped** when every member of the company was already seen.
  - **Focus accounts keep up to 15 people**; others keep 5.
  - **Every hour, people already seen** on a Focus account's People tab but not kept earlier are added for free, empty slots first.
  - **Website team pages** are read for Focus accounts first.
  - **Each pass** is an account event ("Focus people pass 1: looked for CH; found CH (searched sponsorship)").
  - The **Focus view** shows how many accounts have both a DM and a CH.
  - After Focus, people batches read **Watch accounts by rank**, then the usual order.
- **Who is invited: one person at a time** (since 2026-12-28; `src/accounts/turn.js` and `src/accounts/allocator.js`; settings under `allocator` in `config/accounts.json`). The daily fill still decides how many invitations go out today and when. The allocator decides **who**:
  - **At every company one person**: the decision-maker, then another director, a manager, a specialist, and last anybody who sells stands or sponsorship below director level. A title without the company in it counts for less than the next person down whose headline names it.
  - **The next one's turn** comes after 14 days without an acceptance, or when the conversation ends without an answer. After three people the company rests 90 days (`onePerson`). Only tries since `onePerson.since` count.
  - **Tiers:** Focus 60%, Watch 25% (a fresh signal first), Explore 15% (at random). A tier with nobody to invite passes its share on.
  - **Never:** a company with an open deal, one that is Won, Lost, Later or Do not contact, one in a paused campaign, one that cold email has, one whose show is too close, a supplier to events outside Focus (`types`), people outside NA, EU and AU.
  - **Plans are checked** each time the day is planned: an invitation planned for somebody whose turn it no longer is, is given back.
  - **Recording:** every choice is written to `allocator_log` and shown on the company's page.
- **Learning loop (Phase F).**
  - **Weekly review page** (http://127.0.0.1:9340/accounts/review, `src/accounts/review.js`). It shows:
    - acceptance by role, tier, wave and experiment arm, each with a Beta estimate and 90% range, and "too early" until 30 are decided;
    - the median days to acceptance;
    - Focus ladder movement over the week, from the daily snapshots;
    - the allocator's mix against plan.
- **Account brief** (Accounts → a company → *Open the account brief*, or `/accounts/brief?key=…`, `src/accounts/brief.js`). One printable page for the owner:
  - pitch angles derived from the facts, each with its evidence:
    - unsold inventory;
    - sales capacity while they hire;
    - their selling window;
    - lookalike prospecting from their current sponsors and exhibitors;
    - a new event;
    - delegate acquisition;
    - deal value;
    - a thin commercial team;
  - their upcoming events and how many weeks away;
  - who already buys from them: sponsors, partners, exhibitors, prices and the prospectus;
  - the **market map**: the same organisations at other events we track;
  - the need factors, their commercial team and open roles, the relationship (people by role and status), and what we still don't know.

  It holds facts and angles only; message wording stays deferred.
- **Needs attention** (a checkbox on the Accounts page) shows accounts with:
  - a reply waiting, or someone accepted to message;
  - invitations pending more than 14 days;
  - Focus accounts stalled for more than 10 days, or with nobody left to invite.

  Combine it with the owner filter for one person's to-do list.
- **Sponsor and exhibitor cleaning** (`cleanOrg` in `src/accounts/extract.js`): the website lane drops cookie and site vendors, contact links, package names, image captions and the organiser itself.
- **The website lane ignores quiet windows** (`policy.js`), because it never touches LinkedIn.
- **Cleaner website text.** Links and logos are collected first. Then menus, headers, footers, cookie banners and countdowns are removed before the text is read for signals and quotes. Event dates still use the full page text, because they often sit in the header.
- **Deep dossiers.** `scripts/deep-dossier.js` asks Exa 16 sourced questions per account (ownership, events, next dates, news, sales model, sponsors, audience, competitors, pain points, what the leaders have said, team and hiring, history, trends, marketing, calendar, numbers) and saves the evidence to `data/dossiers/<slug>.json`. The written dossier (`<slug>.md`: in one line, who they are, hooks, agency angle, risks, next steps, sources) shows on the account brief. `scripts/dossier-sources.js` appends the source list. Written for the 10 team-approved Focus accounts on 2026-11-24.
- **Stretch days (2026-11-24).** A day on which LinkedIn work ran in at least 9 different clock hours may, on a random draw (50% a day, fixed by the date), exceed the daily quota a little: 2–4 more invitations, 10–25% more page budget, and the weekly invitation cap +5. Short days never stretch. LinkedIn limit and cooldown checks and `connectPerDay` are never relaxed. Settings: `config/pacing.json` allowances.stretch (`force` lists dates that always stretch); the day's state is `data/stretch.json` and `allowances.invites().stretch`.
- **Internet signals (Brave Search + Exa).** `src/accounts/searchlane.js`, run by the conductor every 15 minutes for Focus accounts by rank, then Watch (no LinkedIn pages, respects Hold). Brave news and web results give dated signals (funding or acquisition, expansion, trouble such as cancellation), next-edition dates and scale figures (attendees, exhibitors); Exa finds the sponsor and exhibit pages. A signal counts only when its own sentence names the company; plain "book a stand" text is left to the website lane. The brief shows the news list. Keys are in `data/secrets.json` (`brave`, `exa`); settings and monthly caps are in `config/accounts.json` under `brave`.
- **Website guessing.** When it has nothing else to read, the website lane tries name-based domains for pool companies with no known website: `name.com`, `.co.uk`, `.com.au`, `.events` and similar.
  - A guess is accepted only when the page title or site name contains the company name; parked domains are skipped.
  - For short, generic names of 2 words or fewer ("Investor Summit"), the site must also link to the company's own LinkedIn page.
  - Each company is tried once (fact `website_guess`).
  - It uses no LinkedIn pages. A website from the LinkedIn About page, read later, replaces the guess.
- **Market page** (http://127.0.0.1:9340/accounts/market, `src/accounts/market.js`):
  - **Selling windows:** every upcoming event of the accounts on a timeline, with the 12–40-week band marked. Focus and Watch accounts in that band are listed first.
  - **Shared buyers:** organisations that sponsor, exhibit at or partner with 2 or more *independent* events we track. Sister shows that share a quarter or more of their buyers count as one event family.
- **Morning digest** (`src/accounts/digest.js`).
  - Every day after 08:00 the conductor writes `data/digests/<day>.md` and shows a "Morning digest" notification.
  - The live version is at http://127.0.0.1:9340/accounts/digest.
  - **Needs a person today:**
    - people to message, and replies waiting (held cards left out);
    - per owner: Focus accounts, how many are at least partially covered, and what to act on.
  - **The last 24 hours:**
    - invitations sent by tier, and who accepted at which account;
    - accounts that moved stage, and Focus changes;
    - companies researched, new urgency or launch signals at Focus and Watch accounts, and problems.
  - **Today:** invitations planned by tier.

## The campaign system: the pages you work in

http://127.0.0.1:9340/desk/today. Design: `docs/design/campaign-system.md`. Code: `src/campaigns/`, `src/desk/` (pages), `src/routes/desk.js`.

| Page | What it is for |
| --- | --- |
| Today | Replies, first messages, follow-ups, deal steps due, and Decide. Keys: `j` and `k` move, `o` puts the message in their chat box on LinkedIn without sending it, `s` marks sent, `e` edits |
| Campaigns | Audience, offer, steps, results, and the companies cold email also has |
| Deals | One page per company after a positive reply, arranged by the room there is ([design/deals-page.md](design/deals-page.md)): on a monitor the conversation, the next message, what is known and the notes side by side; on a laptop the conversation with the rest as tabs. The list is one line there and opens across the whole window (`l`). A reply is labelled with a signal flag: all of them stand beside the last reply when there is room, else one small tag opens the menu, here and on Today. What was picked stays on the message and can be changed there. An earlier message is only marked. Messages over five lines are cut short until Show more. **Enrich** on the list finds people, LinkedIn pages, work emails, company facts, how well they fit and answers to your own questions, as deep as you choose, with the time it takes shown before you start ([design/enrichment.md](design/enrichment.md)). Keys: `e` opens it, `c` copies the whole conversation, `v` looks inside the spreadsheet (so does resting the mouse on its card, Escape closes it), `/` opens it to find something, `f` labels the last reply, `j` and `k` go to the next and the previous deal |
| Companies | Every company with its one status, who is approached and in what order |
| Signals | What happened lately, each with its source |
| System | Logins, limits, logs, the morning preparation, and the switch between the new and the old pages |

- **One status** (`src/campaigns/status.js`) is worked out from what happened: Not started, Invited, Accepted, Messaged, Replied, Deal; it ends as Won, Lost, Later or Do not contact.
- **Undo** in the message at the bottom takes back the last click on a person: sent, a label, not today, skipped, decided.
- **Messages** are written by Claude and marked by a second reader (`src/campaigns/writer.js`), both with `data/message-style.md` in hand: change that file and the next message changes. Under 80 of 100, or with a condition not met, a message says "needs your words". Settings: `writer` in `config/outreach.json`.
- **The free sample:** `node scripts/morning.js --sample <company key> [--show "..."]`, or the button on the deal page: companies with a dated reason, who decides, and the first line (`src/campaigns/sample.js`, saved as `data/assets/<slug>.sample.json`, about 3 to 5 minutes). `/desk/sample.xlsx?slug=...` is the spreadsheet.
- **Ready answers:** `data/ready-answers.md`, one heading per question. Deals and Today show them under "If they ask something".
- **What to open with:** on Campaigns, the count of first messages that ask against those that offer the list.
- **Facts:** `src/campaigns/facts.js` collects what a message may rest on. When a company has none, `src/campaigns/research.js` lets Claude look on the public web; every fact and company it names is then looked for on its page by `scripts/verify-copy.js` and `scripts/build-gap-list.js`, and what is not found is not used.
- **Morning preparation** (`scripts/morning.js`): working days from 08:00, or when the laptop is next on; then at most once an hour until 19:00 when somebody new accepted or answered. By hand: the button on System, or `node scripts/morning.js`. It stops while the system is on hold. Claude is started with no access to the laptop (`src/ai.js`); `data/ai.json` says which Claude login is used.
- **Cold email** (`src/campaigns/email.js`): reads the other project's files as they are on its server, never changes them. `data/email-project.json` says where they are. `data/exports/skip-for-email.txt` is the list its upload script can leave out.
- **The old pages** (Accounts, Campaign, Outreach, People, Companies) keep their addresses for a while; System links to them.

## Outreach desk: first messages, follow-ups and replies

http://127.0.0.1:9340/outreach (design: `docs/design/outreach-desk.md`, settings: `config/outreach.json`, read fresh). No message goes out without your press on Send.

- **Send** (Today and the deal pages, since 2026-12-29): one press and it goes out. The browser of the login that holds the person does it in the system's own tab, in about half a minute, so nothing opens in front of you and there is nothing to press on LinkedIn. **Stop** works until LinkedIn's own Send is pressed. Before it presses, it checks that the open chat is with that person and only them, that the text went in as written, and that the list is attached when it is ticked. Then it waits until the message stands in the conversation and writes it down. It presses once and never tries again by itself. It stops, and says why on the message, when: they wrote something the desk has not shown you yet (it shows it, and Send anyway sends), another text or a file is still in their chat box, the list could not be attached, it had to wait longer than 15 minutes, or the message is on hold. No key sends, only the button. A draft that did not pass cannot be sent unchanged. In a running conversation it is written down as an answer, so it does not count towards the day's messages. **It may have gone out** means that Send was pressed and the message was not seen: look at their chat first. Code: `src/outreach/send.js`, `src/tasks/send-chat.js`, asked for through `src/outreach/paste.js`.
- **Open in LinkedIn** is the way without sending: the text goes into their chat box in a tab of its own and you send it there.
- **Words that run out:** a message that says "this month", "this year" or "next week" carries a warning once that has changed, and the morning run writes it again.
- What you write or change on the page survives a reload of that tab and setting a label, until it is sent.

- **The day's queue**, top to bottom: replies to answer, accounts paused by a colleague's reply, overdue first messages, first messages, follow-ups, posts worth a comment. At most `queue.perDay` (12) messages a day; replies are never limited.
- **Copy & open chat** (the older pages) and **Open in LinkedIn** ask the gate once more, then queue the paste for the login that holds the person: that login's browser opens the chat in a new tab and the text goes into its box. The text is copied only when that browser can take it. While a batch runs the paste waits for its next safe step. You press Send. **Open chat** does the same without a text. The contact then waits under "In a chat box" until the conversation reader sees it went out, or you click Mark sent; after 3 working days unseen it is due again.
- **The list goes along (2026-12-29):** where a spreadsheet exists for their company, its card stands under the message with a tick, set by itself when the message says the list comes with it. Then the browser presses LinkedIn's own Attach button, hands it the file, waits until LinkedIn has taken it, and only then puts the text in, so the words are never there without the file. LinkedIn takes XLSX up to 20 MB. If it does not work the page says so and the text is there anyway. With **Send** a message whose list cannot be attached stays here. Once the message is seen in the conversation, the deal moves to List sent. Code: `src/outreach/attach.js`; the file is written to `data/outbox/`, the only folder a file is taken from.
- **An answer is never held for its label:** what kind of reply it was can be said later. Do not contact, a closed company and the lock between logins still hold.
- **Replies** stop everything to that person until you say what kind it is: Interested, Not now (with a date if they gave one), Away (with their return date), Talk to someone else (with the name), Wrong person, Do not contact. Colleagues at the account wait until you release them.
- **Write from `/campaign`:** pick an account, read the message, hover an underlined phrase to see its source, approve, then Copy and open chat. You press Send in LinkedIn.
- **Held for an unknown employer:** open their profile, then click "They work here" or "They don't". Organisers with another name go in `allocator.organisers` in `config/accounts.json`.
- **Follow-ups:** two, after 4 and 5 working days. Approve the wording once per role on `/campaign`. After the third message the contact rests 90 days.
- **Held** contacts show the reason and, for a show window, the date it ends (28 days before the show to 14 days after).
- **Going away?** at the bottom moves every due date.
- **Stats** and `npm run report`: the scorecard.

Reads behind it (both need the system running):

- **Connections, to the end:** task `src/tasks/network-inventory.js`, args `{ "mode": "full" }`, weekly by itself. Only a complete read can call an invitation not accepted.
- **Conversations:** task `src/tasks/read-conversations.js`, every 3 hours from 8 to 20 and 20 to 40 minutes after a paste, once `conversations.enabled` is true in `config/accounts.json`. Run it first with `{ "mode": "log" }`: it records nothing on the desk and writes `data/conversations-log.json`. Opening a conversation clears LinkedIn's unread mark; the reply is then on the desk. When no good read exists for 36 hours, follow-ups wait and the desk says so.

## Several LinkedIn logins

The system can work through more than one LinkedIn login. `L1` is the first one, on your own Edge. Added logins (`L2`, `L3`, ...) belong to colleagues, who sign in themselves, each in a separate browser on this computer. They are listed in `data/logins.json` (private, ignored by git; example: `config/logins.example.json`). Without that file there is only `L1` and nothing below shows on the pages.

**One person, one login.** Whoever invites, connects with or writes to a person first holds them. For every other login the person is grey, with who holds them, why and since when, and no buttons; the system refuses invitations, pastes and "Mark sent" from the others.

- Only a conversation moves somebody who is held. When two logins are in conversation with one person, nobody writes until you choose; a login they wrote to last may still answer.
- **A file of your own as the attachment:** on the file's card press "Use a file of mine" and pick the spreadsheet you changed in Excel. It goes out exactly as it is, and stands in for the built list everywhere until you replace it or press "Use the one built here". If you change it in Excel again, add it again.
- **Chats** ([design/chats.md](design/chats.md)) holds every chat of your LinkedIn inbox: find one by name, company or words, read it and answer it. People on the desk have their drafted answer there; to anybody else you write in your own words. "Read it on LinkedIn" fetches the whole chat, which LinkedIn then counts as read. "Look for older ones" goes down the inbox to the oldest chat and opens none.
- **A suggestion is yours to use or to remove** (since 2026-12-29). It goes away in two ways only: you send it, also with small changes, or you press Delete, and that can be undone. When you answer in your own words, on the desk or on LinkedIn, it stays beside the chat with **Use it**, **Minimize** and **Delete**. When they write again it stays too, minimized, and the new one stands above it. **Write my own** gives an empty box and leaves the suggestion below. "Write it again" keeps the one before among the other drafts. A deleted one isn't written again by itself for the same message.
- **Replies are seen within seconds** (the lookout, [design/lookout.md](design/lookout.md)): a second tab stays on LinkedIn's inbox list from 8 to midnight. A new message is written down, pops up in Windows and on every open desk page, and the draft of an answer is started. Nothing is opened, so nothing is marked as read. "Live" beside a conversation shows that it is looking. A message you write by hand in LinkedIn is seen the same way.
- While the lookout is off, the system learns of a message written by hand in LinkedIn when it next reads that login's conversations: every 3 hours between 8 and 20. Until then it cannot know. When another login is linked to a person and its conversations have not been read for 36 hours, the desk asks you to confirm before it pastes.
- A planned invitation that is cancelled, fails or stays unsent for 14 days lets the person go; one that closed without an answer does so after 90 days (`releaseUnsentDays`, `releaseClosedDays` in `data/logins.json`; 0 = never).
- A company is worked by one login at a time. Change it on Accounts, in the company's details.

**Overlaps** (Outreach page) lists everybody that more than one login is linked to, with what each one has. Your choices: keep with or give to a login, release, or "not the same person" when a conversation was matched by name only. A settled entry comes back only when a login's link to the person changes. When you move somebody whose message still lies in a chat box, the desk tells you to delete that draft.

**Cards** (Operations page) show each login's state, work, limits and reads. The choice at the top right of every page shows one login alone.

| State | What it means | Who acts |
| --- | --- | --- |
| Ready | works by its plan | nobody |
| Starting | its worker or browser connection is coming up | nobody |
| Waiting for a person | the card says why: click Allow in Edge, sign in, answer LinkedIn's check, confirm the account | you or the holder, then **Try again** where it is shown |
| Browser closed | opened again by itself (`L1`: after two minutes) | nobody |
| Offline | carries on when the internet is back | nobody |
| Cooling down | LinkedIn showed a limit, or another login was restricted | nobody; **Lift the rest** ends a rest caused by another login |
| First run | an added login reads before it acts | the holder confirms the account |
| Paused | your choice; stays through restarts | **Resume** |
| No signal | its worker has not been heard from for two minutes | nobody; the system process starts a stopped worker again, three times in half an hour at most |
| No browser | registered only | see below |

Pause one login: **Pause** on its card, or `node scripts/now.js hold --login L2` (`resume --login L2`). The others carry on. **Hold background work** stops all of them.

When LinkedIn restricts one login, the others rest for 24 hours (`restOthersHours`). Nobody gets past a sign-in, a code or a CAPTCHA except the holder.

### Adding a login

1. Make an empty folder for its browser, outside this project.
2. Copy `config/logins.example.json` to `data/logins.json` when that does not exist yet, and add a block for the login like the one shown for `L2` there: `id`, `label`, `ports` (`api` and `wake`: 9346 and 9347 for `L2`, 9348 and 9349 for `L3`, and so on) and `browser` with `"attach": "launch"` and `userDataDir` (the folder, with `\\` for each backslash). `browser.program` is needed only for a browser other than Edge. `npm run config:check` says what is missing.
3. Within half a minute the system opens that browser. Nothing has to be restarted. The holder signs in to LinkedIn there, and the browser keeps that sign-in in its folder. It never signs in to a Microsoft account or syncs, so nothing of yours gets into it. Keep `browser.program` as it was at the sign-in: another browser may not be able to read the saved sign-in. Always let the system open this browser: opened by hand it cannot be reached, and the card says so.
4. On the login's card click **Try again**. It opens the holder's own profile and shows whose account it is. Check it and click **This is the right account**. If somebody else is signed in later, the login stops and says so.
5. It then reads, one after the other, all connections, the sent invitations and the conversations. A read that stops short is tried again after an hour. With a long list this can take days; **Start with what was read** lets it begin earlier, and the card keeps a note of that.
6. Look at **Overlaps** and settle what appeared.
7. Invitations also wait for `"dealFlowDeskConfirmed": true` in `data/logins.json`. Set it when the `deal-flow-desk` project has the same `src/control/shared-account.js` as this one, which counts only `L1`'s invitations.
8. It starts at 5 invitations a day and adds 5 each week up to its limit (`ramp`). Limits of its own go under `caps`.

To take a login out of use, set `"enabled": false`. The people it holds stay held until you give them to another login or release them.

### The databases and their backups

`scripts/migrate-logins.js` brought the data to the form this needs (schema 3). `--figures` prints the figures it compares and changes nothing. A process refuses to start on data of another schema. Before each step it saved the five databases in `data/backups/pre-logins-<step>-<time>/`. To go back: `npm run stop`, delete the `-wal` and `-shm` files of these databases in `data/`, copy the backup over them, and check out the code of that time (step 2: commit f8f311f, step 3: commit 6d7966e). Everything recorded since is lost.

## Control plane: who starts browser work (design: `docs/design/control-plane.md`)

- **One worker per login** (`scripts/conductor.js --login L1`) and **one system process** (`--system`: dashboard, research lanes, backup, and it starts a worker that has gone). `npm start` starts them, `npm run stop` ends them, both write to `data/control.log`. A login's browser work is started only by its worker. Every ~20 s a worker:
  - adds due work to the queue (`data/control.db`):
    - timetable entries (`config/plan.json`);
    - the next due invitation, picked in this order: your clicks, then the approved network plan, then the daily fill;
    - background batches;
    - Do-now requests;
  - starts the most urgent item the policy allows;
  - keeps its browser connection and browser up, writes down the login's state, and re-plans the daily fill.
- **Priorities** (lower runs first):

  | Priority | Work |
  | --- | --- |
  | 10 | Do now and your Connect clicks |
  | 20 | invitations |
  | 30 | small scheduled jobs |
  | 40 | job sweeps |
  | 50 | batches |
  | 90 | posts |

- **One policy** (`src/control/policy.js`) decides whether a kind of work may run now. It checks, in order: the login's account, first run and pause, a rest, Hold or a paused kind, LinkedIn cooldown, limits, quiet window, page budget, the invitation caps and the minimum gap between invitations, then the running item's stop flag.
  - Kinds: `invite`, `people`, `companies`, `posts`, `jobs`, `network`, `assets`, `person-posts` (posts by people at the 50 Focus accounts, `src/tasks/read-person-posts.js`; named profiles, `src/tasks/read-profiles.js`), `adhoc`.
  - Tasks ask it at every safe step, so a long batch stops cleanly when it's held, when Stop is pressed, or when something at least 20 priority points more urgent is due (an invitation, a scheduled check). Its progress is already stored, and it carries on after the urgent item.
  - Display code (the Operations page, the people page) may still read the pacing primitives directly to show state. Decisions go through the policy.
- **Allowance pacer** (`src/control/allowances.js`, settings `allowances` in `config/pacing.json`, design §6): when the computer was off for part of the day, unused allowances are caught up, within safe ceilings.
  - Invitations: today's target becomes the normal 13 plus the shortfall of the last 3 days, at most 1.5× (19), never above `connectPerDay` or the weekly cap. They go closer together when time is short, but never under 5 minutes apart.
  - Page views: the daily budget gets the shortfall of the last 2 days, at most 1.5×. Rests between batches shrink, and long breaks are skipped, while today is behind its pace.
  - The monthly people share goes first when it falls behind. The acceptance check opens more profiles while the re-check share is behind.
  - Quiet windows are never skipped.
  - The Operations page shows today's targets, the catch-up, the invitation gap and the monthly pace.
- **One definition of invitation states, counts, caps and spacing** (`src/control/invitations.js`). No other file lists `connect_queue` states.
- **Invitations sent in place:** an invitation for someone whose card is on the People tab that's already open is sent there, under the same policy, to save a page view.
- **Browser lock:** while a job of `L1` runs, `~/.linkedin-browser.lock` names this system, so `deal-flow-desk` keeps out, and the other way round.

## Pause / resume

**Do something now** (`scripts/now.js`, log `data/now.log`): queues the job at the top. The running work stops at its next safe step, the job runs, and the rest carries on. Progress is kept in the stores, so resuming carries on where it stopped.

- `node scripts/now.js run <task-file> [jsonArgs]`: runs the job now, even during a Hold, then everything resumes. Add `--hold` to hold everything else afterwards.
- `node scripts/now.js hold` / `resume` / `status`; with `--login L2` for that login alone. `retry --login L2` after its holder signed in, `lift --login L2` to end a rest. Hold stops everything, scheduled jobs included. Resume puts back any pause that was in place before the Hold.
- **Stop current job** on the Operations page (`POST /api/ops/stop`) ends the job running in the browser at its next page action, for example a job sweep. Its browser calls fail with "stopped by you" until the bridge is idle, and then they're restored. No restart is needed.
- The job gets `ignoreQuiet: true` unless its args say otherwise. Any task module works, including a one-off snippet in `scripts/dev/`.

To skip the quiet window you are in (for example, starting before the night window ends), run `node -e "import('./src/pacing.js').then(p=>p.skipQuiet(3))"`, which writes `data/quiet-skip.json`. The conductor notices within a minute.

`node scripts/pause.js on [posts|companies|people|jobs|network ...]` pauses the named kinds of work, or everything if none are named. `jobs` is the job sweep, which stops between searches. `network` covers the acceptance check, Sent invitations and Connections reads. The search in progress finishes and nothing new starts. It writes `data/pause.json` and records progress in `data/pause-snapshot.json`.

To switch a kind of work off until further notice, list it in `config/work.json` (`"off": ["posts"]`). It then counts as paused everywhere, and `pause.js off` or `now.js resume` leave it off. The post search is currently off.

`node scripts/pause.js off` resumes. `node scripts/pause.js` shows what is paused and where each kind stands.

## Speed budgets (measured 2026-12-20, plan section 13)
Read these with `npm run diag` (add `reset` to start a clean window).
- /api/ops under 150 ms; /api/people under 100 ms; /api/accounts under 50 ms; /api/companies under 300 ms (5.6 MB body); an unchanged page answers 304 in about 2 ms.
- Conductor pass: average under 100 ms.
- Bridge event-loop delay: p99 under 50 ms.
- If a route is over budget, look at its row in `npm run diag`, then at the memo or index behind it (src/memo.js, src/upkeep.js).
- `npm run upkeep` runs the nightly upkeep by hand (indexes, optimize, WAL checkpoint, log rotation).
