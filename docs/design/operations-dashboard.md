# Operations dashboard — design and implementation plan

Status: built 2026-11-19.

## Review of the frontend (2026-11-19)

| # | Finding | Impact |
| --- | --- | --- |
| 1 | `/` is still the old "LinkedIn Jobs Runner" page (job searches, stored jobs). The work that actually runs all day — the batch runner (posts / companies / people), quiet windows, hold/pause, LinkedIn cooldown, daily invitations and fill plan, monthly allowance, page budget — is visible only through log files and CLI scripts. | High: no way to see at a glance what the system is doing or to step in. |
| 2 | Pages are islands: the dashboard opens each explorer in a new tab; there's no shared navigation. | Medium |
| 3 | Theme tokens are copied into each of the 5 pages; the dashboard has no light/dark override (`data-theme`). | Low |
| 4 | The dashboard polls `/api/state` every 2 s, including up to 200 log lines each time. | Low |
| 5 | The explorers are large single files (40 kB each), with tables that are hard to use on narrow screens. | Low; leave for later. |

**First suggestion, built here: turn `/` into an Operations page and add one shared top bar to every page.**

## Design

Goal: in 5 seconds you can tell what the browser is doing, whether anything is blocked and why, and how today's invitations stand, then step in (hold, resume, do something now) without the terminal.

Layout (one column on phones, two on wide screens):

1. **Status strip** (always on top), with pills for:
   - Edge attached / not attached.
   - Browser: idle or busy with the task name and trigger.
   - Background: running / on hold / quiet window (until when) / LinkedIn cooldown (until when).
   - Runner process alive.
   - Daily-fill loop alive.
2. **Step in**:
   - **Hold** stops the background work at its next safe step; **Resume** lets it carry on.
   - **Do now** runs a picked task immediately and then resumes, via `scripts/now.js`:
     - send 1 due invitation
     - read the Sent invitations
     - read your Connections
     - read 1 company's people
   - A "keep holding afterwards" checkbox.
   - The last lines of `data/now.log`.
3. **Now running**: the current job and its live log, fetched incrementally from `/job?from=`.
4. **Today's invitations**:
   - sent today / daily fill target, this week / weekly cap
   - a timeline of today's sent invitations (time, name, source) and of the planned ones (time, name)
   - the number of approved Network invitations waiting
5. **Allowances**: meters for the monthly allowance (people / recheck / invite / reserve) and today's page budget.
6. **Background runner**:
   - what's pending per kind (posts searches, company searches, About pages, companies to read for people)
   - the last ~12 runner log lines, shown in local time
7. **Schedule** (as before, with enable/disable) and **History** (last runs).
8. Job searches (the original dashboard content) moves into a collapsed "Job searches" section, so nothing is lost.

Shared top bar (`/nav.js`, included by every page):
- Links to Operations, Jobs, Posts, Companies and People, with the current page highlighted.
- A small live pill showing busy/idle/held.
- A light/dark toggle that sets `data-theme` (remembered in localStorage).
- Same-tab navigation.

## Implementation plan

1. `src/ops.js` (new, pure reads): `opsState()` returns:
   - hold (`pause.json`), quiet now / minutes to the next quiet window, cooldown, connect limit, people limit
   - runner (lock pid alive, last log lines, pending per kind), fill loop (lock pid alive)
   - invitations (counts, caps, fill config, today's sent list, planned list, network queued)
   - quota summary, page views / budget, last lines of `now.log`
2. `src/web.js` (hot-reloaded, no bridge restart):
   - `GET /api/ops`
   - `POST /api/ops/hold`, `POST /api/ops/resume`, `POST /api/ops/now {task, keepHold}`. Each spawns `scripts/now.js` detached; tasks come from a fixed list.
   - `GET /nav.js`
3. `src/nav.js` (new, served as a script): injects the bar, the theme toggle and the status pill.
4. `src/dashboard.html` rewritten as Operations: polls `/api/ops` every 10 s and `/job?from=` every 3 s; keeps the jobs section collapsed.
5. Add `<script src="/nav.js" defer></script>` to jobs, posts, companies and people; remove the old "← Dashboard" link.
6. README: describe the page.
