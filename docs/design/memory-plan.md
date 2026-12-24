# Memory plan

Status: **written 2026-12-21; on disk 2026-12-21, waiting for the owner's restarts**. Phases A, B, C, D and F are written
(D and F's warning and heap snapshot are live already; A and B take effect at the conductor restart; C at the broker
switch-over, section 7 C.6). Phase E is not started: it needs the owner's yes (section 13).
Deviations from the text below: the classification rules hash also covers `accounts/pool.js` (`verticalOf` stays there,
so a rule edit still hot-reloads); `pool.build()` still reads the cached full list (its SQL form was not done);
the "After" column of section 14 is empty until the restarts happen.

This is a work order for whoever carries it out (a person or a model) and assumes they have not seen the review that
produced it. It follows `docs/design/performance-plan.md`, most of which is now live. Read sections 1 to 4 before
changing any file. The same rules apply as in that plan (its sections 2 and 3): no tests and no security work, no git
commits unless asked, land changes under the deploy gate (`data/deploy.hold`), ask the owner for every restart, and
do not change what the system does on LinkedIn.

Goal: take the system from about 754 MB, held all day and growing with the owner's own browsing, to about 200 MB when
idle and about 350 MB while a browser job runs, with every part either tiny or disposable.

## 1. What was measured

Taken on 2026-12-21 with the system live, about 16 hours after its last restart. Nothing was changed.

| What | Result | How |
| --- | --- | --- |
| Web server (`scripts/web-server.js`) | 291 MB resident; heap 105 MB used of 154 MB | Windows counters, `/api/diag` |
| Bridge (`src/bridge.js`) | 225–231 MB resident; heap 101 MB used; 21 MB outside the heap | same |
| Conductor | 122 MB resident; heap 49 MB used | same |
| Website lane (`scripts/web-assets.js`) | 116 MB resident | Windows counters |
| **The four together** | **754 MB** | |
| Playwright objects in the bridge after 16 h 20 min | Page 7, Frame 604, Request 345, Response 151, Worker 15, WebSocket 24 | `/api/diag` on port 9341 |
| The same, 4 minutes after start | Page 6, Frame 40, Request 8, Response 4, Worker 11 | results table of the performance plan |
| An empty Node process with SQLite loaded | 60 MB resident | scratch process |
| Importing `playwright-core`, no connection | +30 MB heap, +35 to +46 MB resident | scratch process |
| One copy of every read model (companies, people, research) | 27 MB heap | scratch process, read-only handles |
| Classifying all companies, default settings | 170 MB resident, 261 ms | scratch process |
| The same with `--max-semi-space-size=1` | 95 MB resident, 289 ms | scratch process |
| Default heap ceiling of a Node process on this machine | 4,288 MB | `v8.getHeapStatistics()` |
| Companies list as JSON, 3,181 rows | 3.76 MB; 2.77 MB without the long text fields | scratch process |
| Website lane's headless Edge | not running at the time: not measured | |

Machine: 23.7 GB of memory, 6.8 GB free. Outside the system: the owner's Edge, 37 processes and 6.3 GB; 33 helper
processes of open Claude sessions, 1.8 GB (section 12).

### Findings

**M1. The bridge follows every tab in the owner's Edge.** Playwright attaches to the whole browser. The system uses
one tab; the bridge tracks seven pages and, after 16 hours, 604 frames and 345 requests, up from 40 and 8 just after
start. Its memory therefore grows with the owner's browsing, and every tab the owner has open carries the debugger's
network and page tracking while the bridge runs. (The cost inside Edge itself was not measured.)

**M2. Four processes each pay the 60 MB floor and each hold their own copy of the data.** The conductor, the web
server and the website lane do not need the browser connection and have no reason to be three processes. The website
lane holds 116 MB around the clock and sleeps for most of it.

**M3. Nothing tells Node to give memory back.** With a 4,288 MB ceiling, short-lived garbage sits in resident memory.
One flag, `--max-semi-space-size=1`, cut the classification workload from 170 MB to 95 MB for 11% more processor
time on that step.

**M4. The web server loads Playwright by accident.** The diag route imports it just to count objects
(`src/routes/ops.js:54`). That is 35–46 MB for nothing. The conductor does the same when Edge is disconnected
(`scripts/conductor.js:152` imports `browser.js`, which imports Playwright).

**M5. Every process that needs one fact about companies classifies all of them.** Classification is cached per
process, so each new process (a website-people run, and under this plan every browser job) pays 250 ms and about
75 MB of garbage to answer a question such as "which five companies next".

**M6. Long text is not what makes the Companies payload big.** All descriptions together are 0.40 MB. Dropping the
long fields saves 26%. The size comes from 3,181 rows of about thirty named fields each. Slimming rows is therefore
not in this plan; a server-side list is noted in section 11 for when the store is several times larger.

### Two defects found on the way (fixed in Phase A)

**D1. The Stop button's last resort does nothing.** When a job ignores Stop for two minutes, `forceStop()`
(`src/routes/ops.js:13-38`) makes the running job's browser calls fail. Since the dashboard moved to its own
process, that function runs in the web server, which has no browser pages, so it blocks nothing.

**D2. The conductor does not exit when asked.** `data/conductor.stop` ends its loop (`conductor.js:381-384`), but the
wake-up listener on port 9342 (`conductor.js:40-45`) keeps the process alive, still holding its lock. This is from
reading the code; it was not observed.

## 2. The shape to build

```
today                                        after this plan
-----                                        ---------------
bridge        231 MB  Playwright, all tabs   broker     ~80 MB  one connection to Edge, one tab, no project code
web server    291 MB  dashboard + data       control   ~120 MB  conductor + dashboard + the lanes that only fetch
conductor     122 MB  queue + lanes
website lane  116 MB  mostly asleep          job child ~150 MB  only while a browser job runs, then gone
                                             lane child ~110 MB only while company websites are being read
```

| | Now | After | Basis |
| --- | --- | --- | --- |
| Idle | 754 MB | about 200 MB | prototype relay 74–92 MB; Node floor 60 MB plus 27 MB of data and modules |
| While a browser job runs | 754 MB | about 350 MB | prototype job child 113–131 MB before task code |
| Growth over a day | yes, with the owner's browsing | none by construction | a job's Playwright objects end with the job |

The "after" figures are estimates built from the measurements above. Record the real ones in section 14.

Two rules make the result hold:

- **Hard limits where a crash is cheap.** Job and lane children run with a heap ceiling. If one exceeds it, that one
  job fails and is reported; nothing else is touched.
- **Alarms where a crash is not.** The broker and the control process get no hard ceiling (a crashed broker costs an
  Allow click; a crashed conductor stops all work until someone notices). They get the flag that returns memory, and
  a warning when they pass a set level.

## 3. Restarts this plan needs

| When | What the owner does | Edge prompt |
| --- | --- | --- |
| After Phases A and B | stop the web server and website-lane processes, restart the conductor | no |
| Phase C | end the bridge; the conductor starts the broker | **one Allow click**; the owner should be at the computer |
| Phases D and E | nothing | no |

Phase C can also be undone with one more click (remove `data/broker.enabled`, end the broker).

## 4. Order of work

| Phase | What | Expected gain | Takes effect |
| --- | --- | --- | --- |
| A | Flags, no stray Playwright, the two defects | 100–150 MB | conductor restart |
| B | One control process; website lane runs only when there is work | about 350 MB | the same restart |
| C | One-tab broker with a child process per job | about 150 MB when idle, and no growth | one Allow click |
| D | Classification kept in the database | 20–25 MB in control, 40–60 MB in every child | hot |
| E | Read company websites without a browser where possible (owner's yes needed) | the headless Edge, most of the time | hot |
| F | Budgets, warnings and the results table | keeps it that way | hot |

A and B land together. C is independent of D. Do not start E without the owner's answer (section 13).

## 5. Phase A: quick wins and the two defects

### A.1 One place for process flags (*new file* `src/node-flags.js`)

```js
// V8 settings for this system's processes. --max-semi-space-size=1 returns short-lived garbage quickly: measured
// 95 MB instead of 170 MB on the classification workload, for about 11% more time on that step.
// A hard heap ceiling only where a crash is cheap (a job or a lane child fails and is reported; nothing else stops).
const LEAN = ['--max-semi-space-size=1'];
export const FLAGS = {
  control: LEAN,                                   // conductor + dashboard: no ceiling, a warning instead (Phase F)
  broker: LEAN,                                    // holds the Edge connection: must never be killed by a ceiling
  job: [...LEAN, '--max-old-space-size=256'],      // one browser job
  lane: [...LEAN, '--max-old-space-size=256'],     // website reading, website people
};
```

Use it at every start site:

- `scripts/conductor.js:145` (bridge): `spawn(process.execPath, [...FLAGS.broker, path.join(root, 'src', 'bridge.js')], ...)`.
- `scripts/conductor.js:335` (website people) and `src/control/lanes.js:92` (website lane): `FLAGS.lane`.
- `src/control/lanes.js:108` (web server, until Phase B removes it): `FLAGS.control`.
- `package.json`: `"conductor": "node --max-semi-space-size=1 scripts/conductor.js"`, the same flag on `"bridge"` and
  `"web"`.
- `scripts/autostart.ps1:16`: add `--max-semi-space-size=1` after `'$node'`. Tell the owner to run
  `npm run autostart:install` again if the shortcut is installed.

### A.2 Playwright only where the browser is

- `src/routes/ops.js:54`: count Playwright objects only in the bridge:
  `if (/bridge\.js$/.test(process.argv[1] ?? ''))` around the import. *(hot)*
- New `src/cdp-endpoint.js`: move `debugEndpoint()` and `liveEndpoint()` out of `src/browser.js:9-39` unchanged (they
  need only `settings.js` and `node:fs`). `browser.js` re-exports them. `scripts/conductor.js:152` imports
  `cdp-endpoint.js` instead of `browser.js`. *(conductor restart)*

### A.3 Defect D1: Stop's last resort

- `src/routes/ops.js`: add `POST /api/ops/force-stop`, which runs the existing `forceStop()` in the process that
  answers it. In `/api/ops/stop` (lines 80–82 and 85), replace the direct call with
  `fetch(`http://127.0.0.1:${settings.ports.api}/api/ops/force-stop`, { method: 'POST' })`. The bridge still serves
  the route files on its API port (`bridge.js:180`), so the function then runs where the pages are. Replace the
  hard-coded `9341` at line 28 with `settings.ports.api`. *(hot)*
- `scripts/web-server.js:33`: add `/api/ops/force-stop` and `/api/ops/downloads-default` to `BRIDGE_ONLY`.

### A.4 Defect D2: the conductor exits when asked

`scripts/conductor.js`: after the main loop (it ends at line 410), add `process.exit(0);`. *(conductor restart)*

### Measure

Phases A and B share one restart, so their figures are read together (end of section 6). The bridge only gets its
flag when it is next started, which is Phase C.

## 6. Phase B: one control process

### B.1 The dashboard runs inside the conductor

- New `src/web-host.js`: move the server from `scripts/web-server.js:32-76` into
  `export function startWebHost({ say })`. On a listen error (the port is still held by an old web server), log it
  and try again every 60 seconds.
- `scripts/web-server.js` keeps its lock and logging and calls `startWebHost()`. It stays as a way to run the
  dashboard alone (`npm run web`).
- `scripts/conductor.js`: after the single-instance lock (it ends at line 74) and unless `--shadow`, call `startWebHost({ say })`.
  Add the two handlers `web-server.js:29-30` has (`uncaughtException`, `unhandledRejection`) so a failing route is
  logged to `control.log` and does not end the conductor.
- `src/control/lanes.js:96-111`: delete the block that keeps the web server process running.
- `src/routes/ops.js` `/api/diag`: the conductor's figures are now this process's own. Return the bridge's (or
  broker's) figures as well: `out.bridge = await fetch(`http://127.0.0.1:${settings.ports.api}/api/diag`)...`, and
  drop `out.conductor`. The 5-minute `Q.kvSet('diag:conductor', ...)` at `conductor.js:404-407` can go.

The conductor's pass and a dashboard request now share a thread. A pass averages 25 ms and has peaked near one
second (measured), so a request can occasionally wait that long. In return the conductor's own work (daily plan,
Focus re-rank, pending counts) reuses the dashboard's cached read models instead of building a second copy.

One consequence to tell the owner: when the conductor is stopped, the dashboard is down too. `npm run status`
already reports that case.

### B.2 The website lane runs only when there is work

Today `scripts/web-assets.js` is a permanent process that looks for work every cycle and sleeps 30 minutes when
there is none.

- New `src/accounts/weblane.js`:
  - `due(max)`: the selection now at `web-assets.js:216-218` (pool companies with a website whose `web` run is stale,
    leaving out those that failed in the last three days). Returns `[{ company_key, name, website, linkedin_url }]`.
  - `guessRound({ say, max })`: the website-guessing code now at `web-assets.js:163-201` (`domainGuesses`,
    `guessSite`) and `:230-247` (the round). It only fetches; no browser.
- `src/control/lanes.js:83-95`: replace the keep-alive with, every 10 minutes and only when `policy.can('web')` is ok
  and no lane child is running (keep the handle in `state.webLaneChild`, from `src/state.js`):
  - `const todo = await weblane.due(30)`. If there is any: write the list to `data/web-assets.todo.json`, spawn
    `scripts/web-assets.js` with `FLAGS.lane`, clear the handle on exit, kill it after 30 minutes.
  - Otherwise `await weblane.guessRound({ say, max: 15 })` in the control process.
- `scripts/web-assets.js`: becomes "read these and exit". It reads `data/web-assets.todo.json`, does not call
  `pool.build()` or `companiesByKey()`, checks `policy.check('web')` before each site as now, and exits when the list
  is done. Keep the lock (one at a time), `one()` and its pauses unchanged. Delete the `for (;;)` loop, the 30-minute
  sleep and the guessing code.
- In the same file, after `newContext` (line 221), stop loading what is never read:

```js
await ctx.route('**/*', (r) => (['image', 'media', 'font'].includes(r.request().resourceType()) ? r.abort() : r.continue()));
```

  Image `alt` text is in the HTML and stays readable.

### Measure

Idle: two system processes (control, bridge). Record their resident memory at 30 minutes and 12 hours, and the lane
child's peak (have it print `process.memoryUsage().rss` in its last log line).

## 7. Phase C: the one-tab broker

The idea: a small process holds the single authorised connection to Edge and nothing else. Each browser job runs in
its own child process, which connects Playwright to the broker's local endpoint and is shown only the system's tab.
When the job ends the child exits, and everything Playwright built goes with it. Task code does not change.

### What the prototype established

`scripts/dev/broker-spike/` (run with `node scripts/dev/broker-spike/run.mjs`) uses a throwaway headless Edge with a
temporary profile. It never touches the owner's browser or the project's data. Results on this machine, Playwright
1.65.1, Node 24.20.0:

| Checked | Result |
| --- | --- |
| Node's built-in `WebSocket` talks to Edge's debugging endpoint | yes, no extra package |
| Playwright connected through the relay, browser has 4 tabs | sees 1 tab; 1 Page and 1 Frame object |
| Playwright connected directly, as the bridge does | sees 4 tabs; 4 Pages, 4 Frames, 3 Workers |
| `goto`, `locator(':has-text')`, `boundingBox`, mouse move and click, typing, `Control+A`, a 3,000,000-character result | all work through the relay |
| Tabs still attached in Edge after the job disconnects | 0 |
| A task allowed one extra tab (as `fill-chat.js` needs) | the extra tab appears; the system's tab is first |
| `browser.newBrowserCDPSession()`, `context.newCDPSession()`, `context.newPage()` | refused |
| The tab closed from outside during a job | `page.evaluate: Target page, context or browser has been closed`, the text the tasks already handle |
| Connect time through the relay | 45–125 ms |
| Relay process | 74–92 MB resident, heap 8–13 MB (it also ran the test harness) |
| Job child | 113 MB with `--max-semi-space-size=1`, 131 MB without |

Not established, because it needs the owner's Edge and an Allow click: that Node's `WebSocket` waits correctly while
Edge shows its Allow prompt. The first switch-over (C.6) settles it, with a way back.

### C.1 New files

- `src/ws-server.js`: copy `scripts/dev/broker-spike/ws-server.mjs` as it is. It is the server side of a WebSocket
  for one local client: text messages, fragmentation, ping, close. About 60 lines, no package.
- `src/cdp-endpoint.js`: from A.2.
- `src/job-runner.js`: the child (C.3).
- `src/broker.js`: the process (C.2).

### C.2 `src/broker.js`

It imports only `node:` modules, `settings.js`, `cdp-endpoint.js`, `ws-server.js` and `node-flags.js`. It must never
import a store, a task or Playwright: that is what keeps it small.

**The connection to Edge.** Same behaviour as `bridge.js:31-56`: one attempt at a time, a 120-second wait for the
owner's Allow, a retry every 30 seconds while not connected, `attachNote` for the dashboard.

```js
let up = null;                 // WebSocket to Edge, or null
let nextId = 1e9;              // ids of the broker's own commands; a job's ids start at 1
const waiting = new Map();
const call = (method, params = {}) => new Promise((ok, no) => {
  if (!up) return no(new Error('Edge is not attached'));
  const id = nextId++;
  waiting.set(id, { ok, no });
  up.send(JSON.stringify({ id, method, params }));
});
```

Connect with `new WebSocket(((await liveEndpoint()) ?? debugEndpoint()).ws)`. On open, send once
`Browser.setDownloadBehavior { behavior: 'default' }`, in case an earlier Playwright connection in this Edge session
redirected downloads. On close: set `up = null`, reject everything in `waiting`, close the job's connection (the job
then fails with the usual "has been closed" error).

**The system's tab.** The broker owns `data/tab.json`:

```js
async function ensureTab() {
  const saved = existsSync(tabFile) ? JSON.parse(readFileSync(tabFile, 'utf8')).targetId : null;
  const { targetInfos } = await call('Target.getTargets');
  if (saved && targetInfos.some((t) => t.type === 'page' && t.targetId === saved)) return saved;
  const { targetId } = await call('Target.createTarget', { url: settings.linkedin.jobsUrl });
  writeFileSync(tabFile, JSON.stringify({ targetId }));
  await new Promise((r) => setTimeout(r, 2200 + Math.random() * 3900)); // the pause tab.js took after opening its tab
  return targetId;
}
```

Never log the other tabs' addresses or titles from `getTargets`.

**Extra tabs a task may see.** Two tasks work on a tab the owner opened. List them; every other task sees only the
system's tab.

```js
const EXPOSE = {
  'src/tasks/fill-chat.js': (url, args) => /linkedin\.com\/messaging\//.test(url) || url.split('?')[0] === String(args.url ?? '').split('?')[0],
  'src/tasks/ch-key.js': (url) => /developer\.company-information\.service\.gov\.uk/.test(url),
};
```

**The relay.** Take the logic from `scripts/dev/broker-spike/relay.mjs` (it is the proven part), with `up` and `call`
shared with the rest of the broker instead of its own connection. In short:

- The API server's `upgrade` event on path `/cdp` accepts one client, and only while a job child is running.
- Messages from Edge: a reply to one of the broker's own ids resolves its promise; everything else goes to the job.
  Remember each `sessionId` from a browser-level `Target.attachedToTarget`.
- Messages from the job that carry a `sessionId` go to Edge unchanged.
- Browser-level messages from the job (no `sessionId`):

| Method | What the broker does |
| --- | --- |
| `Target.setAutoAttach` | answers `{}`; attaches the system's tab with `Target.attachToTarget { targetId, flatten: true }`; if the task is in `EXPOSE`, checks `Target.getTargets` every 700 ms and attaches page targets whose address matches |
| `Browser.setDownloadBehavior`, `Browser.close` | answers `{}`; never forwarded |
| `Browser.getVersion`, `Target.getTargetInfo` | forwarded |
| `Target.closeTarget`, `Target.activateTarget` | forwarded only for a tab this job was shown |
| anything else | refused with an error |

- When the job disconnects: stop the 700 ms check and send `Target.detachFromTarget` for every remembered session,
  so no tab stays instrumented between jobs.

This table follows Playwright's own single-tab relay (`cdpRelay.ts`, in `node_modules/playwright-core/lib/coreBundle.js`
near line 75830), which handles the same methods.

**Jobs.** Same HTTP paths and answers as `bridge.js`, so the conductor, `scripts/run.js` and `scripts/now.js` do not
change.

- `POST /run { file, args, trigger }`: 409 when busy. Otherwise: connect if needed, `ensureTab()`, then

```js
child = fork(path.join(root, 'src', 'job-runner.js'), [], { cwd: root, execArgv: FLAGS.job, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
child.send({ file, args, trigger, endpoint: `ws://127.0.0.1:${settings.ports.api}/cdp` });
```

  Messages from the child: `{ log }` is appended to the job's log; `{ mem }` updates the job's peak memory;
  `{ done, ok, result, error }` ends it. If the child exits without `done`, the job failed with
  `job process ended (code N)`; exit code 134 or a "heap out of memory" line on its stderr means it hit the 256 MB
  ceiling, so say that. On the end of a job: record it in `data/history.jsonl` and wake the conductor, both as
  `bridge.js:86-95` does.
- `GET /job?from=n`, `GET /status`, `GET /api/state`: as in `bridge.js:147-170`, with `schedule: []` and without
  `searches`, `store` and `recentJobs` (the web host adds those, C.4).
- `POST /api/ops/force-stop`: `child.kill()`, and the job ends with the error `stopped by you`. This replaces the
  page-patching of defect D1 with a real stop.
- `POST /api/ops/downloads-default`: answers `{ ok: true }`. There is nothing to restore: the relay never lets
  Playwright change Edge's download setting.
- `GET /api/diag`: `{ pid, uptimeMin, memory, attached, attachedTabs, relay: { toJob, toEdge, refused }, lastJob: { file, peakRssMB } }`.
  `attachedTabs` is the number of page targets `Target.getTargets` reports as attached.

The legacy timetable in `bridge.js:101-109` (`config/schedule.json`, empty since the control plane) is not carried
over.

### C.3 `src/job-runner.js`

```js
// One browser job in its own process: started by src/broker.js, gone when the job ends, and so is everything it loaded.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import * as h from './human.js';
import { root } from './settings.js';

const send = (m) => process.send?.(m);
setInterval(() => send({ mem: process.memoryUsage().rss }), 30000).unref();
process.once('message', async ({ file, args, trigger, endpoint }) => {
  const log = (...a) => send({ log: a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') });
  const out = { done: true, ok: false, result: undefined, error: null };
  let browser = null;
  try {
    browser = await chromium.connectOverCDP(endpoint, { timeout: 30000 });
    const context = browser.contexts()[0];
    const page = context.pages()[0]; // the broker shows the system's own tab first
    if (!page) throw new Error('the broker showed no tab');
    const mod = await import(pathToFileURL(path.resolve(root, file)).href);
    out.result = await mod.default({ page, h, context, log, args, trigger });
    out.ok = true;
  } catch (e) {
    out.error = String(e?.message ?? e).split('\n')[0];
    log('ERROR: ' + out.error);
  }
  send({ mem: process.memoryUsage().rss });
  send(out);
  await browser?.close().catch(() => {});
  process.exit(0);
});
```

Every job loads its code from disk, so an edit to a task applies to the next job without any stamp. `src/tab.js` is
not used on this path: the broker has already chosen the tab. (`src/tasks/walkthrough.js:8-9` still puts `Date.now()`
in its import addresses, against the standing rule. In a job child that leaks nothing; under the bridge each run
leaves a module copy behind. Change it to plain imports while here.)

### C.4 The web host and the conductor

- `src/web-host.js`: for `/api/state`, fetch the broker's answer and add `searches` (from `config/searches.json`),
  `store: storeStats()` and `recentJobs: recentJobs(15)` (from `src/store.js`) before replying. This works for the
  bridge too.
- `scripts/conductor.js` `startBridge()` (line 140): start `src/broker.js` when `data/broker.enabled` exists,
  otherwise `src/bridge.js`. Log which. Rotate and reuse `data/bridge.log` for both.
- `scripts/conductor.js:219`: the 20-minute `downloads-default` call can stay; the broker answers it at once.

### C.5 What does not change

Tasks, `human.js`, pacing, the queue, the policy, and the HTTP API the conductor uses. `scripts/check-connection.js`
and `scripts/probe.js` still make their own direct connection (their own Allow prompt), as today.

### C.6 Switching over

With everything on disk and the system on Hold, ask the owner to: create `data/broker.enabled`; end the bridge
process (the owner of port 9341); wait for the conductor to start the broker; click **Allow** in Edge; open the
dashboard and confirm it shows Edge attached. Then, still with the owner there, Resume, let the conductor start its next
ordinary item and read that job's log on the dashboard from start to finish. If the owner wants a first run that
acts on nothing, `connect-people.js` has a dry mode for that (its `dry` argument, described at the top of the task:
it opens one profile and reports where the Connect button is without clicking it).

If the broker cannot attach, or a job behaves differently: delete `data/broker.enabled`, end the broker, and the
conductor starts the bridge again (one more Allow click). Report what the log showed before trying again.

### Measure

Broker resident memory at 30 minutes and 12 hours (expected about 80 MB at both). Peak memory per job kind from
`lastJob.peakRssMB`. `attachedTabs` between jobs: expected 0, unless the owner has DevTools open on a tab.

## 8. Phase D: classification kept in the database

Today the answer to "what kind of company is this" is recomputed in memory by every process. Store it once.

### D.1 The table (`src/company-store.js`, in the set-up SQL)

```sql
CREATE TABLE IF NOT EXISTS company_class (
  company_key TEXT PRIMARY KEY,
  rules TEXT NOT NULL,          -- which version of the classification code made this row
  type TEXT, type_label TEXT, audience TEXT, score INTEGER, confidence TEXT,
  specializations TEXT, evidence TEXT, negatives TEXT, adjacent TEXT,   -- JSON arrays
  region TEXT,                  -- regions.companyRegion(); NULL means unknown
  vertical TEXT                 -- verticalOf(), today in accounts/pool.js
);
CREATE INDEX IF NOT EXISTS company_class_score ON company_class (score);
CREATE TRIGGER IF NOT EXISTS company_class_stale_u AFTER UPDATE OF name, tagline, industry, description, specialties, enriched_at, location, hq ON companies
WHEN OLD.name IS NOT NEW.name OR OLD.tagline IS NOT NEW.tagline OR OLD.industry IS NOT NEW.industry OR OLD.description IS NOT NEW.description
  OR OLD.specialties IS NOT NEW.specialties OR (OLD.enriched_at IS NULL) IS NOT (NEW.enriched_at IS NULL) OR OLD.location IS NOT NEW.location OR OLD.hq IS NOT NEW.hq
BEGIN DELETE FROM company_class WHERE company_key = OLD.company_key; END;
CREATE TRIGGER IF NOT EXISTS company_class_stale_d AFTER DELETE ON companies
BEGIN DELETE FROM company_class WHERE company_key = OLD.company_key; END;
```

The triggers remove a company's row whenever one of the inputs of its classification changes, whichever process or
script made the change. A company with no row is simply classified again on the next refresh.

The tier (`target`, `secondary`, `review`, `excluded`) depends on the caller's `minScore`, so it is not stored. In
`src/company-classify.js`, export `tierOf(score, minScore = 45)` with the expression now at the end of `classify()`,
use it there, and use it wherever a tier is needed from a stored score. Move `verticalOf()` from
`src/accounts/pool.js:13-35` (the function and its `VERTICALS` table) into `company-classify.js` (it is a pure function of the same text) and re-export it
from `pool.js`.

### D.2 Keeping it current

```js
/** classify every company that has no current row; returns how many. Cheap when nothing changed. */
export async function refreshClasses() { ... }
```

- `rules` is the SHA-1 of the source text of `company-classify.js` and `regions.js`, computed once per code stamp.
  Unlike the stamp, it only changes when those two files change, and it survives restarts.
- Skip at once when `version(db)` and `rules` are what they were at the last call (keep both in `state`).
- Otherwise select the companies with no row or a row with other `rules`, classify them with `classify(c)` (default
  options), `companyRegion(c)` and `verticalOf(c)`, and write the rows in transactions of 500 (`tx()` from `db.js`).
- Call it at the top of every reader in D.3. Delete `classifyCached()` (`company-store.js:98-108`) and
  `state.classify`.

### D.3 Readers that ask for what they need

Build company rows from a join instead of classifying on read. One internal helper does it for any `WHERE`:

```js
// rows in the same shape allCompanies() returns today, for the companies the WHERE clause selects
async function rowsWithClass(where, params, opts) { ... }
```

It selects `c.*` and the class columns, parses the four JSON arrays, adds `tier: tierOf(score, opts.minScore)`, and
adds `queries`, `matched_terms`, `categories`, `search_geos`, `best_rank` and `domain` as `buildAllCompanies()` does
now (`company-store.js:143-172`), reading `company_hits` only for the selected keys.

| Function | Now | After |
| --- | --- | --- |
| `allCompanies(opts)` | classify everything | `rowsWithClass('1', [], opts)`, cached as now. Used by the Companies page, the export, the ladder |
| new `companiesFor(keys, opts)` | – | `rowsWithClass('c.company_key IN (…)', keys, opts)`, not cached |
| `toEnrich(minScore, limit)` | load and classify all unread companies | `WHERE c.enriched_at IS NULL AND k.score >= ? AND (k.region IS NULL OR k.region IN (…)) ORDER BY k.score DESC LIMIT ?` |
| `pool.build()` (`accounts/pool.js:39`) | `allCompanies()` then filter | `WHERE k.score >= 45 AND k.type IN (…) AND c.linkedin_url LIKE '%/company/%' AND (k.region IS NULL OR k.region IN (…)) AND coalesce(k.audience, '') <> 'B2C'`, then the employee and vertical rules in JavaScript as now |
| `toVisit()` rest list (`people-store.js:232`) | `allCompanies({ minScore })` then filter | the same idea: a score floor and the region in SQL, `tierOf` and the "already read" rule in JavaScript |

Then change the callers that run in a child process to stop asking for everything:

- `src/tasks/collect-assets.js:58`: `companiesFor(keys)` for the companies it is about to visit, in place of `companiesByKey()`.
- `src/tasks/search-people.js:380`: `companiesFor(args.companies)`.
- `scripts/website-people.js:25`: a query for target and secondary companies with a website, not `allCompanies()`.

Before landing, check every remaining caller of `allCompanies(` and `companiesByKey(`. Those that only ever run in
the control process are fine (one cached copy): the routes, `ops.js`, `market.js`, `focus.js`. Those that a job child
also reaches (`ladder.js:61,90`, `people-store.js:253,323,361`, `network-score.js:63,209,247`) keep working unchanged,
because the join is cheap; note their cost in the job's peak memory and narrow them only if it shows.

### D.4 Research loaded for the ladder

`everything()` (`src/accounts/research.js`) parses every stored fact, including large ones the ladder never reads
(register extracts, advert text, news lists). Select only the facts the ladder, the need score and the Focus
warnings read (`employeesRange`, `prices` and `followers` in `need.js:33,100,104`; `posts_read` and `last_post_at` in
`focus.js:28-30`; confirm by searching for `facts` in every caller of `everything()`). The change is one `WHERE k IN
(...)` on the query at `research.js:92`. The account brief already loads one account in full with `dossier(key)`.

### D.5 The export

`exportCompanies1()` (`company-store.js:191-198`) builds the whole file as one pretty-printed string. Write it row by
row with `fs.writeSync` on an open file instead. Same file, same content.

### Measure

Control-process heap in `/api/diag` before and after (expected 20–25 MB lower). Job child peak for `search-people`
and `collect-assets` (expected 40–60 MB lower). First call after a rules change: one refresh of about 250 ms, logged.

## 9. Phase E: read company websites without a browser where possible

**Needs the owner's yes** (section 13): it changes how page text is extracted, and what the research finds may shift
slightly with it.

`scripts/web-assets.js` opens every page in headless Edge. Most event sites are plain server-rendered HTML.
`src/accounts/pagechange.js` already reads the same sites with `fetch` and falls back to a renderer only when a page
yields almost nothing.

- New `src/accounts/html-text.js`: move `strip`, `lines` and `names` out of `pagechange.js:42-59`, and add
  `links(html, baseUrl)` returning `{ href, t }` pairs like the in-page code at `web-assets.js:82`.
- `web-assets.js` `read(u)`: fetch first. If the page gives at least 15 lines and some links, build the same object
  the in-page code returns (`url`, `title`, `full`, `text`, `links`, `sponsorPage`, `logos`) from the HTML. Otherwise
  read it in the browser as now. Start the browser only when the first page needs it.
- Record how each site was read: add `web_reader: 'fetch' | 'browser'` to the facts saved for the run, so a finding
  can always be traced to its method.

Expected: the headless Edge starts for a minority of sites. Its cost was not measured (it was not running), so
record the lane child's peak with and without it.

## 10. Phase F: keeping it that way

All of this is read-only reporting. Nothing here restarts or stops anything by itself.

### F.1 Memory in the diag output

- `/api/diag` (served by the control process after Phase B) returns its own figures, the broker's (C.2), the last job
  child's peak and the last lane child's peak. Keep the two peaks in the control queue's `kv` so they survive a
  restart: the broker reports a job's peak when the job ends; `lanes.js` reads the lane child's last log line.
- `scripts/diag.js`: print a short memory table first (process, resident, heap used, peak of the last child), then
  the timings it prints today.

### F.2 A warning, not a ceiling

The control process and the broker have no hard limit (section 2). Give them a warning instead. In
`src/control/lanes.js` (loaded fresh on every pass, so this is *hot*), every 5 minutes:

- read `process.memoryUsage().heapUsed` and the broker's resident memory from its `/api/diag`;
- when the control heap is above 300 MB, or the broker above 200 MB, on two checks in a row: write one line to
  `control.log`, raise one notification (`notify`, at most once a day), and set `Q.kvSet('memoryWarning', { at, what })`;
- `src/problems.js`: show that warning in the dashboard banner while it is less than an hour old, with what to do
  ("restart the conductor" for the control process; "tell the owner: the broker needs a restart and an Allow click"
  for the broker).

Both levels are well above the expected figures (about 120 MB and 80 MB), so a warning means something is being
kept that should not be.

### F.3 A heap snapshot when a figure surprises

Add `POST /api/diag/heap` to the control process: it calls `v8.writeHeapSnapshot()` into `data/` and answers with the
file name. It blocks that process for a few seconds and the file can be over 100 MB, so it is for a person or an
agent investigating, never on a timer. Open the file in the Memory tab of Edge's DevTools. The broker does not get
this route.

### F.4 Budgets on record

Add the memory lines to the "Performance" section of `docs/OPERATIONS.md`, once section 14 is filled in: system
total when idle, the broker at 12 hours, the control heap, and the job child's peak. Each later change that moves
one of them adds a line to `CHANGELOG.md` with the before and after figure.

## 11. Considered and left out

- **Replacing Playwright in the tasks with a small page layer over raw CDP.** It would save about 40 MB while a job
  runs. The tasks use a wide part of Playwright's locator API (`filter({ has })`, XPath, `:has-text`, `:visible`,
  `selectOption`, `check`, automatic waiting; 115 calls in `src/linkedin.js` alone). Re-creating that faithfully on a
  live LinkedIn account is not worth 40 MB.
- **Worker threads instead of child processes for jobs.** Cheaper by one process floor, but a fault in a job could
  then take the broker, and with it the Edge connection, down.
- **A server-side Companies list (paging, search in SQL).** FTS5 is compiled into this Node's SQLite, so it is
  possible. Finding M6 shows it would not pay at 3,181 companies. Revisit above about 10,000.
- **Slimming list rows, compression, SQLite memory-mapping, `--optimize-for-size`, `--lite-mode`.** Each measured or
  estimated at a few megabytes or nothing.
- **Restarting a stopped conductor automatically.** The owner stops it on purpose at times (for example before
  using the other laptop). Nothing in this plan brings it back by itself.

## 12. Outside the system

Two things on this machine are larger than the whole system, and are the owner's to decide:

- **Helper processes of open Claude sessions: 33 processes, 1.8 GB** (12 Playwright MCP, 11 Chrome DevTools MCP,
  10 codebase-memory). Each open session starts its own set. Closing sessions that are not in use, and removing MCP
  servers this project does not need from the user-level configuration, frees more than any phase above.
- **The owner's Edge: 6.3 GB in 37 processes.** After Phase C the system no longer adds to it: tabs are instrumented
  only during a job, and only the system's own.

## 13. Decisions for the owner

1. **`--max-semi-space-size=1` everywhere:** about 11% more processor time on allocation-heavy steps for roughly 40%
   less resident memory on them. Recommended.
2. **Dashboard inside the conductor:** when the conductor is stopped, the dashboard is down. Recommended; the
   alternative keeps a separate 200 MB process.
3. **The broker switch-over:** one Allow click with the owner present, and a way back with one more.
4. **Jobs see only the system's tab.** Two tasks are allowed one more (`fill-chat.js`: the chat the owner opened;
   `ch-key.js`: the Companies House page). Say if any other task should see another tab.
5. **Phase E, reading sites without a browser:** yes or no.
6. **The helper processes in section 12.**

## 14. Results (fill in as each phase lands)

Phases A, B and C went live 2026-12-21 about 11:48 (conductor restart, then the broker switch-over; the owner clicked
nothing, Edge's earlier Allow still held). The "After" figures below are from the first minutes, **not** the 30-minute and
12-hour readings the plan asks for: those are still to take (`npm run diag`).

| Figure | Before (2026-12-21) | After A + B + C (first minutes) | After D |
| --- | --- | --- | --- |
| Control process, resident | 291 + 122 MB (two processes) | 133 MB, one process (conductor + dashboard) | |
| Bridge or broker, resident | 231 MB at 16 h | broker 72 MB idle, 88 MB after one job | |
| Website lane when idle | 116 MB | none (child only while sites are read) | |
| System total when idle | 754 MB | about 205–221 MB | |
| Job child peak | – | 101 MB and 111 MB (connect-people, two runs; reported by the broker) | |
| Lane child peak | – | not yet run | |
| Tabs attached in Edge between jobs | all | 0 (`attachedTabs`) | |
| Relay traffic, one dry connect job | – | 8,020 messages to the job, 375 to Edge, 0 refused | |

Checked live: a real job (`connect-people.js` in dry mode: opens one profile, reports where Connect is, clicks nothing)
ran through the broker and relay end to end and finished ok. Not yet checked through the broker: `fill-chat.js` (needs a chat tab the owner opened),
`ch-key.js`, and the 12-hour figures.
