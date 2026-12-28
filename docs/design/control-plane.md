# One control plane: architecture review and the refactor to do first

Status: **implemented 2026-11-21** (`src/control/`, `scripts/conductor.js`, `config/plan.json`). The old runner and fill loop are in `scripts/retired/`. Since 2026-12-26 it runs per login; section 0 describes that, the sections after it the step before.

## 0. Several logins (2026-12-26)

| Process | Started by | Does |
| --- | --- | --- |
| System process `scripts/conductor.js --system` | `npm start`, autostart | dashboard (9340), research lanes, backup, nightly releases; starts a login's worker when its process is gone |
| Worker `scripts/conductor.js --login L1` | `npm start`, the system process | one login's queue, plan, state and browser |
| Broker `src/broker.js` | its worker | the one connection to that login's browser; one job at a time, each in its own process |

- **Ports:** `L1` keeps 9341 (jobs) and 9342 (wake). Added logins take pairs from 9346.
- **Which login acts** is `AID_LOGIN`, set by a worker for itself, its broker and every job. The system process has none, so there each act names its login. Nothing falls back to `L1`: a write that belongs to a login throws without one (`src/logins.js` `must`).
- **Files:** `L1`'s markers stay in `data/`; an added login's are in `data/logins/<id>/`. No login writes another's.
- **State** is in `control.db`, tables `logins` and `login_events` (`src/logins/state.js`). The owner's pause is `desired`, what the worker sees is `state` with a cause and since when.
- **Who may contact a person** is in `people.db`, table `person_owner`; `src/logins/owner.js` is its only writer after the migration. It is checked when an invitation is queued, again in the same transaction that starts sending it, by the message gate, and once more by the paste itself.
- **Recovery:** a job that was cut off is closed as "interrupted" and planned again. An invitation that was being sent stays `sending` until the Sent page has been read: there it counts as sent, otherwise it is queued again, three times at most. A restarted worker follows a job its broker still runs.
- **An added login** proves its account after every start, reads before it acts, and starts slowly (`src/logins/first-run.js`).
- **Files that load once** and need a restart: `scripts/conductor.js`, `scripts/start.js`, `src/{broker,web-host,settings,logins,proc,cdp-endpoint,ws-server,node-flags,state,stamp,db}.js`, `src/control/queue.js`, `src/routes/util.js`. Everything else is picked up within a pass; `data/deploy.hold` keeps the running code until it is removed. Browser jobs read their files from disk at every start, also under a deploy hold.

## 1. The system as it runs today

### Processes and who starts work in the browser

| Process | Starts bridge jobs? | Own rules it re-implements |
| --- | --- | --- |
| `src/bridge.js` (Edge over CDP, one job at a time, HTTP 9341) | yes, through its built-in scheduler (`config/schedule.json`) | grace and jitter. It ignores Hold and pauses (it isn't hot-reloaded) |
| `scripts/post-batches.js` (detached runner) | yes: post, company and people batches | pause, quiet sleep, retry after an error, rest between batches |
| `scripts/connect-fill.js` (detached) | yes: one invitation at a time | daily target, minimum gap since the last send, quiet, pause, bridge busy |
| `scripts/now.js` (Do now, Hold, Resume) | yes | writes `pause.json` with a `phase:'running'` trick so its own job isn't paused |
| `src/web.js` (dashboard routes) | yes, through `now.js`, the Stop hack and the Connect button | – |
| `src/dashboard.html`, `scripts/run.js` | yes (`/run`) | – |
| `scripts/website-people.js` (own headless Edge) | no | – |

**7 different starters** compete for one browser. None of them knows what the others plan.

### Stores and data flow

```
companies.db ── company-store (+ classify on read) ──┐
people.db    ── people-store: people, links, runs, connect_queue, vis_*, my_connections, outreach* ──┤──► web.js pages / ops.js
posts.db, jobs.db, quota.db                                                                          │
config/*.json (12 files, read fresh)  data/*.json flags (pause, quiet-skip, cooldown, limits, tab, locks)┘
```

Modules reach each other with `fresh()` dynamic imports (31 in `web.js`, 12 in `connect-people.js`). That keeps
everything hot-reloadable, but there are no boundaries. Any module reads any table.

### Evidence of low cohesion, measured in the code

- **About 56 policy checks are scattered across 11 files**: `paused()`, `quietNow()`, `minutesToQuiet()`,
  `viewsToday()`, `cooldown()`, `connectBlocked()` and `networkBlocked()`. Each caller combines them differently.
- **17 hard-coded `connect_queue` state lists across 10 files**, and they disagree:
  - `connectCounts` includes `closed` but not `pending`;
  - `sentToday` excludes `closed`;
  - `ops` includes `pending`;
  - the fill loop's spacing check missed `left_sent`.
- **4 inline invitation drains inside unrelated tasks**: company search (max 1), post search (max 1), people search
  (max 2) and the connect task (max 3). Each has its own condition for when to run.

### What this cost us in the last few days

All of these were coordination failures, not feature bugs:

| Incident | Cause |
| --- | --- |
| Invitations bunched together (Do-now plus the fill loop at 23:08 and 23:09; four sent in 20 minutes on a morning) | Spacing was checked in one starter and not in another |
| The fill loop sent a Network-tab row instead of the due fill row | The selection rules lived in two places |
| No invitations went out during long post and company batches | The batches didn't drain due invitations until drains were added by hand |
| Scheduled jobs ignore Hold | The scheduler lives in the bridge, which isn't hot-reloaded |
| A running sweep couldn't be stopped, so a page-patching hack was needed | No starter owns cancellation |
| `now.js` needed a `phase:'running'` exception in `paused()` | Holding and running are the same file |
| Wrong counts and wrong "not accepted" verdicts | Invitation states are defined differently in many files |

Every new module (outreach, acceptance check, and the planned account assets) adds another starter, another set
of checks and another state list. Building the account-assets system on this base would multiply the problem.

## 2. Options considered

| Option | Gain | Why not first |
| --- | --- | --- |
| A. Merge the databases into one | Joins across stores | Doesn't touch the failures above. The separate files are also useful for locking |
| B. Invitation domain module only (one state machine) | Correct counts and verdicts | Fixes the 17 lists but not the 7 starters or the 56 checks |
| C. Move the bridge to a plugin or worker architecture | Clean execution | Needs a bridge restart with Edge's "Allow", and the executor isn't the problem |
| **D. One control plane: one queue, one policy, one conductor, and tasks that can be preempted** | Fixes every incident class above, and every future module plugs into it | **Chosen** |

## 3. The refactor: one control plane

There is one place that decides **what may run in the browser, when, and what interrupts what**. Everything else
asks it.

### 3.1 Parts

1. **`src/control/policy.js`: the single policy.**
   - `can(kind, {at, ignoreQuiet})` returns `{ ok, reason, until }`. It combines Hold, pause kinds, `work.json` off,
     quiet windows, cooldown, people limit, connect limit, page budget and budget shares, in one place and one order.
     Quiet windows apply to LinkedIn kinds only; the website lane (kind `web`, company websites in its own headless
     browser) reads through them (2026-11-22).
   - Tasks and starters never call `paused()` or `quietNow()` directly again. `pacing.js` keeps its primitives;
     `policy` is their only consumer.
2. **`src/control/invitations.js`: the invitation states and counts, which the policy needs.**
   - Exports `STATES`, `SENT_STATES`, `LIVE_STATES` and `counts()` (today, week, last send time). It also exports
     `nextDue()`, which applies the selection order (your clicks, then the network plan, then fill), and
     `spacingOk()`.
   - The 17 state lists are replaced by imports of these.
3. **`data/control.db`: the work queue.**
   - `work(id, kind, task, args, priority, not_before, source, state, requested_at, started_at, finished_at, result,
     error, dedupe_key)`.
   - `kind` is one of `invite`, `people`, `companies`, `posts`, `jobs`, `network`, `assets`, `adhoc`.
   - `source` is one of `schedule`, `fill`, `runner`, `now`, `dashboard`, `button`.
4. **`scripts/conductor.js`: the only process that starts bridge jobs.** It replaces `post-batches.js`,
   `connect-fill.js` and the dispatch part of `now.js`, and it takes over schedule dispatch from the bridge.
   - Every 30–60 s:
     1. Materialise due work:
        - schedule entries (moved from `schedule.json` into `config/plan.json`, so the bridge's scheduler idles
          without a restart);
        - fill invitations (from `planFill`);
        - background batches (from each kind's `pending()`);
        - Do-now requests.
     2. Pick the highest-priority runnable item: `policy.can(kind)` must be ok, plus spacing for `invite`.
     3. `POST /run`, then record the result.
   - Priorities:

     | Priority | Work |
     | --- | --- |
     | 10 | Do now and your Connect clicks |
     | 20 | due invitations |
     | 30 | scheduled small jobs (acceptance check, inventory) |
     | 40 | job sweeps |
     | 50 | background batches (companies, people, assets) |
     | 90 | posts (off) |

   - Hold and Resume become queue state: a held kind isn't picked. `now.js` turns into a thin client that enqueues
     at priority 10 with `ignoreQuiet`. The `phase:'running'` trick is deleted.
5. **Preemption at safe points: `ctx.checkpoint(kind)`.**
   - Long tasks call `await checkpoint('companies')` where they already have safe steps: between searches, About
     pages, companies and post queries.
   - It returns `stop` when the policy says no (Hold, quiet, budget), **or when higher-priority work is due**, such
     as an invitation coming due.
   - The task returns cleanly with its progress already in the stores. The conductor runs the urgent item, then
     re-queues the batch, which resumes where it left off.
   - The 4 inline `drainConnects` calls are deleted. An invitation is always its own `invite` work item, so it is
     spaced, counted and logged the same way however it got there.
   - Stop current job becomes `checkpoint` returning `stop` for a cancelled run id, which replaces the page-patch
     hack.
   - The checkpoint reaches the conductor's decision through `data/control.db`, read fresh, so the bridge doesn't
     change.

### 3.2 What doesn't change

- The bridge (`/run`, `/job`, `/status`) does not need a restart, because Edge's Allow prompt is avoided.
- All task modules keep their current signature. They gain `checkpoint` calls and lose their inline policy code.
- The stores, pages and configs stay as they are, apart from `schedule.json` becoming `plan.json`.

### 3.3 Operations page

- One **Work queue** card: running, next 10 with their reasons, held kinds, and the last results.
- **Hold**, **Resume**, **Do now** and **Stop** all act on the queue.
- `ops.js` reads the queue instead of tailing three logs. The runner log, fill log and now log merge into
  `data/control.log`.

## 4. Migration (live, no bridge restart, reversible)

1. Add `policy.js` and `invitations.js`. Point the existing callers at them (`connect-people`, `ops`,
   `people-store`, `network-score`, `outreach`, `accept-check`, `invite-tracker`, `connect-fill`). The behaviour
   stays the same, but now has one definition.
2. Add `control.db` and `conductor.js`, at first in **shadow mode**: it logs what it *would* start next to what
   the old starters do, for half a day.
3. Cut over:
   1. Stop `post-batches.js` and `connect-fill.js`.
   2. Move the schedule entries to `config/plan.json`, leaving `schedule.json` with no entries.
   3. Start the conductor.
   4. Rewire `now.js` and the `web.js` ops routes to the queue.
4. Add `checkpoint` to `search-companies`, `search-people`, `search-posts`, `run-searches` and `collect-assets`, and
   delete the inline drains.
5. Remove the dead code: the `phase` trick, the page-patch Stop, and the fill and runner loops. Then update the
   README and the Operations page.

To roll back, restore `schedule.json` and restart the two old detached scripts. The stores are untouched.

## 5. Done when

- Only `conductor.js` (and the manual `run.js`) calls `/run`.
- `grep` finds no `paused(` or `quietNow(` outside `pacing.js` and `control/policy.js`, and no `connect_queue`
  state list outside `control/invitations.js`.
- Hold stops **every** kind of work, including scheduled jobs. Stop ends any running job at its next checkpoint.
- Two invitations are never closer than `minGapMinutes`, whatever triggered them, and the daily target is still
  reached.
- The Operations page shows one queue that explains why each item is waiting.
- The account-assets system (`docs/design/account-assets-spec.md`) plugs in as `kind:'assets'` with **no** policy
  code of its own.

## 6. Allowance pacer (added 2026-11-21)

`src/control/allowances.js` makes sure the allowances are used even when the computer is only on for part of the
day. It works out targets; the conductor and the policy apply them. Settings are in `config/pacing.json`
"allowances".

| Allowance | Period | Catch-up when the computer was off | Hard ceilings |
| --- | --- | --- | --- |
| Invitations | day | today = perDay + the shortfall of the last 3 days, at most 1.5 × perDay. The gap between invitations shrinks to fit the active minutes left before `fill.to`, down to a 5-min floor | `connectPerDay`, the weekly room (`connectPerWeek`), and the LinkedIn limit file |
| Page views | day | today = `dailyPageBudget` + the shortfall of the last 2 days, at most 1.5 × the budget. When today is behind its pro-rata pace, rests between batches shrink (to as little as ×0.35) and long breaks are skipped | quiet windows, cooldown |
| People tabs and people searches | month | a share behind its pace (by day of the month) takes the next batch turn | the monthly plan and reserve (`quota.js`) |
| Profile re-checks | month | the acceptance check opens more unclear profiles per run (up to 12) while the share is behind | the monthly plan |

"Pace" means expected use by now, in proportion to today's active minutes (time outside the quiet windows). Quiet
windows are never skipped, and nothing runs while the computer is asleep. The pacer only decides how much to do
and how fast to go when time is available.
