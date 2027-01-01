# Changelog

## Unreleased: Linux (docs/LINUX.md, 2027-01-01)
- **One place for what differs between computers:** `src/machine.js` (notices, whose lock a file is, whether a browser is open, the reader of public websites, opening a page). Windows works as before.
- **No browser is assumed on Linux.** Each login gets one in `data/logins.json`, the website reader in `data/machine.json`. Without them the rest of the system runs and says what is missing.
- **The first login can have a browser of the system's own** (`"attach": "launch"`), which connects without an Allow click.
- **Autostart and the dashboard command** work on both systems.

## Unreleased: several LinkedIn logins (docs/plans/2026-12-25-1951-feat-several-linkedin-logins-plan.md, 2026-12-26)
The system can work through two to five LinkedIn logins, and no person is approached by more than one. With one login everything looks and counts as before. How to use it: `docs/OPERATIONS.md`, Several LinkedIn logins.
- **Data (U1 to U4):** every act and observation carries its login; connections, invitations, conversations, limits, pace and markers are per login. `data/logins.json` lists the logins, `scripts/migrate-logins.js` brings older data along with a backup before each step.
- **Processes (U5 to U7):** a system process and one worker per login, started by `npm start`, ended by `npm run stop`. Each login is paused, limited and recovered alone, and its state is written down and shown.
- **One holder per person (U8 to U10):** `src/logins/owner.js`. Invitations, pastes and "Mark sent" are refused for every other login. Overlaps are listed on Outreach with the owner's choices.
- **Pages (U11):** a card per login on Operations, a login filter on every page, holders and flags on rows, the working login of a company, a scorecard line per login.
- **Copy and open chat** is now queued work of the login that holds the person: it opens its own tab and waits for a running batch to reach a safe step. Pages no longer contain chat addresses.
- **An added login (U12)** shows which account is signed in, waits for confirmation, reads its connections, sent invitations and conversations, and then starts at 5 invitations a day.
- **Full connections read:** the number of scroll rounds follows the length of the list. 150 rounds had stopped at 454 of 475, so no read ever counted as complete.
- **Not tried yet:** a real second browser (confirming its account, its first reads, a paste there, a covered window), and `deal-flow-desk` with the new `src/control/shared-account.js`.

## Unreleased: campaign workspace and sources (2026-12-24)
- **Campaign page** (`src/campaign.html`, data from `src/outreach/campaign.js`): accounts grouped by what to do next, the message with Approve, Copy and open chat, Mark sent and Edit, follow-ups, and the offer with reply lines. Keys: `j`, `k`, `/`.
- **Sources:** every fact in a message is underlined; hover, focus or tap shows the claim, the quote, the page and the date, with "I checked this" (`src/outreach/evidence.js`, `evidence-ui.js`; also on Outreach). `src/outreach/client.js` holds the send steps both pages share.
- **Offer** recorded in `config/outreach.json` `offer`: small list, monthly campaign, commission instead. Fee and percentage are open.
- **Who works there:** `affiliation` recognises "@Company", needs more than one everyday word, and uses the stored current role and `allocator.organisers`. If nothing shows where a person works and the account has no written copy, the message waits for "They work here" or "They don't".
- **Show dates:** a date confirmed for the copy wins, then the account's own site. `timing.ownShowOnly` is on.
- **Reasons:** no half links, no picture sizes read as deadlines (`src/accounts/quote.js`).
- **Counts:** the badge and Operations show what is due now. Accounts says "Waiting for" while someone there has been written to, and an unknown answer is no longer shown as "not accepted".
- **Scrolling:** `src/human.js` moves the mouse over the scrolling panel first (the first full Connections read stopped at 10 of 475).

## Unreleased: outbound loop (docs/plans/2026-12-24-1600-feat-frontier-outbound-system-plan.md, 2026-12-24)
Units U1 to U7 and U12. Email (U8 to U11) is parked by the owner; the tables have a `channel` column, nothing uses it for email.
Checked on a copy of the data and by a migration of the real data (305 contacts before and after). See "Open" below for the LinkedIn reads.

- **Acceptance (U1):** one answer per invitation, `pending`, `connected`, `gone` or `unknown` (`derive`, `answers`, `acceptance` in `src/control/invitations.js`), used by the ladder, the desk, the allocator, the send guard, the Operations page and `npm run status`. `gone` needs a complete read of the Connections list. `network-inventory` has `mode: full` (weekly, Sunday 14:30, `config/plan.json`); every read is logged in `inventory_reads`. No acceptance rate is shown before the first complete read, and the allocator uses its starting estimate until then. Profile checks stop while a complete read is less than 8 days old.
- **Contact record (U2):** `outreach_channel`, a round number and touch count on `outreach`, 17 more columns on `outreach_events` (source, when it happened, fingerprint, signal, hold and more), "do not contact" also matched by name with company. The same message recorded twice is one event.
- **Gate (U3):** `src/outreach/gate.js` holds every rule on who may be written to. Asked when the queue is built, before text is copied or pasted, and on "Mark sent" (the owner can still record a message that has already gone out).
- **Conversation reader (U4):** `src/tasks/read-conversations.js` and `src/outreach/talks.js`, settings `conversations` in `config/accounts.json`, off until its log-only run has been read. It never types or clicks anything but a conversation.
- **Follow-ups (U5):** two, after 4 and 5 working days, one wording per role in `config/outreach.json` `followUps`, approved on `/campaign`. The first needs a confirmed fact about one company at a comparable show; accounts without one get no follow-up 1. After the third message: closed as "no reply", back after 90 days in a new round that never repeats a first message.
- **Daily queue (U6):** replies, overdue first messages, first messages, follow-ups; 12 a day, the rest planned for the next working days. New: kinds of reply (away, talk to someone else), paused colleagues with a release button, "away until", "send after", posts worth a comment. The digest names waiting replies and an offline reader.
- **Scorecard (U7):** `src/outreach/scorecard.js`, on the Stats tab and in `npm run report`. No percentage below 20 cases.
- **Person signals (U12):** `src/accounts/personsignals.js` (posts of the last 14 days, new jobs of the last 90) feeds "why now", a `{post}` slot, the order of invitations within a slot, and the comment list. Accounts whose show is within the message window get no new invitation.
- **Different from the plan:** a person's own signal always comes before the account's, and page-change signals are left out of "why now" (they were mostly page furniture). Reposts do not count as a person's signal. An account hold in a copy file is a gate rule, so it takes no place in the day's 12.

Open:
1. Done 2026-12-24: 454 of 475 connections read, no further acceptance; 93 of the 94 connections known before were seen again. The read counts as not complete (21 short), so 257 invitations stay "not known". `cadence.includeUnconfirmed` is false: 228 unconfirmed contacts left the desk, 45 confirmed and 3 waiting stayed.
2. Done 2026-12-24: log-only run (rows recognised, the page opens the newest conversation by itself, which marks it read), then the first full read: 74 conversations, complete, the three sent messages recognised, no reply waiting. `conversations.enabled` is true: a read every 3 hours from 8 to 20, and after a paste.
3. Done with 2: follow-ups are no longer held as "reply check stale" while the reads keep running.
4. The owner approves the eight follow-up wordings.

## Unreleased: posts by target people (2026-12-24)
- **Person posts:** `src/tasks/read-person-posts.js` reads the activity page of people at the 50 Focus accounts (kind `person-posts`, queued by `src/control/lanes.js`, settings `collect.personPosts` in `config/accounts.json`), stored in `person_posts` and shown on the account brief. The keyword posts search stays off.
- **Profiles:** `src/tasks/read-profiles.js` reads named people's profiles and their job history page (queued by hand, kind `person-posts`, args `people`), stored as `profile_*` in `person_notes`; raw text in `data/profile-text/`.
- **Company pages:** `collect-assets.js` takes `force` with `companies` to read them again even when fresh.
- **Quiet windows:** no longer skipped when behind pace; only a job with `ignoreQuiet` may run in one.
- **Copy:** Grow Up rewritten to version 3; messages for ten accounts updated from the profiles.
- **Allocator:** optional `allocator.topFirst`: Focus accounts ranked 1 to N get their eligible invitation first (0 = off, the current setting); caps, waves and the champion-first gate are unchanged.

## Unreleased: copy engine (docs/outreach/copy-engine-plan.md, 2026-12-22)
- **Desk:** own-network contacts are kept off the event desk; the message follows the person's role; two colleagues never get the same text; nothing is offered for sending until the owner approves that exact wording. One rule set (`src/outreach/rules.js`) for the desk, the checker and the drafts.
- **Claims:** every fact in version 3 copy is checked at its page and expires (`scripts/verify-copy.js`). A page that could not be rendered is reported as such, never as "not on the page".
- **Lists:** `scripts/build-gap-list.js` builds the list a message offers from public exhibitor pages, checked against the account's own (`data/assets/`).
- **Copy:** eleven accounts rewritten (version 3), waiting for approval on `/campaign`. `npm run copy:check`, `scripts/copy-pack.js`.
- **Upkeep:** `src/outreach/hooks.js` ranks openings from the research and lists approved copy that has gone out of date (daily, campaign page and digest); profiles already open for an invitation or check also give the current employer (`src/tasks/person-notes.js`); the weekly report shows the owner's edits.
- **Next event:** campaign, brief and account pages now show the account's own show, not the nearest event of any kind. The need score still uses the old date until `timing.ownShowOnly` is switched on.
- **Firecrawl:** "too many requests" is retried once before resting.

## Unreleased: memory plan (docs/design/memory-plan.md)

- Phase A: `src/node-flags.js` (lean V8 flags at every start site), no Playwright outside the browser process, Stop's last resort now runs where the pages are (`/api/ops/force-stop`), the conductor exits when asked.
- Phase B: the dashboard is served from inside the conductor (`src/web-host.js`); the website lane is a short-lived child started only when there are companies to read (`src/accounts/weblane.js`, `scripts/web-assets.js` reads `data/web-assets.todo.json` and exits); images, media and fonts are not loaded.
- Phase C: `src/broker.js` (one connection to Edge, one tab shown to jobs), `src/job-runner.js` (one browser job per child process), `src/ws-server.js`. Used when `data/broker.enabled` exists; the bridge stays as the way back.
- Phase D: company classification kept in `company_class` (`refreshClasses`, `companiesWhere`, `companiesFor`), research loads only the facts it reads, the companies export is written row by row.
- Phase F: memory table in `npm run diag`, a warning (not a ceiling) for the control process and the broker, `POST /api/diag/heap`.

## Unreleased: performance work (docs/design/performance-plan.md, 2026-12-20)
- **Read path:** one shared connection and prepared statements per database (src/db.js); results shared through src/memo.js; companies keyed once (`companiesByKey`); the account ladder built once per data change. /api/ops 1.29–1.47 s → 0.013–0.117 s; /api/people 1.13 s → 0.04 s; /api/accounts 0.91 s → 0.01 s (live readings, plan section 13).
- **Write path:** multi-row writes in one transaction (`tx`), one UPDATE per account change, 20 indexes added by `npm run upkeep`, nightly upkeep after the backup (optimize, WAL checkpoint, 90-day queue-row prune, log rotation), people and companies exports skipped when nothing changed.
- **Dashboard transport:** ETag/304 on the large read routes (about 2 ms when unchanged); pages and the nav bar do not poll while the tab is hidden.
- **Conductor:** wakes at once when work is queued or a job ends (spare port 9342) instead of waiting out its sleep; the time-in-quiet-window sums use interval arithmetic.
- **Prepared, applies at restart 2:** scripts/web-server.js (dashboard on its own process; create data/web.enabled to switch), bridge.log rotation, the conductor wake server.
- **Diagnostics:** `npm run diag` (route timings, event-loop delay, memory, Playwright object counts).

## 0.1.0 (2026-11-30)
First tracked version of the account intelligence desk.

- **Core:** bridge to the user's Edge over CDP with a dedicated, self-recovering tab; conductor with one queue and one policy (hold, quiet windows, monthly and daily allowances, cool-downs); dashboard and account pages.
- **Accounts:** pool, Focus, Watch and Explore tiers; allocator with champion-first sequencing; weekly review; account briefs and a daily digest.
- **Signal lanes:** LinkedIn About, Posts and Jobs; company websites; Brave and Exa web search; technology and email set-up; page-change snapshots; advert text; UK Companies House.
- **Research:** deep dossiers, sponsor-gap lists, claim verification, sponsorship price benchmark, an ICP derivation and tiering engine.
- **Clay lane:** lookalike prospecting through the gtm-workflows project in the same Edge, with Clay credits or a local model gateway.
- **Fixes:** dynamic-import memory leak; closed-tab handling in page-visit batches; a queued task of one kind no longer blocks other batches; stale debug-port discovery.
