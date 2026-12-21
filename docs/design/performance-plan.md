# Performance and scale plan

Status: **proposed 2026-12-20**. Nothing in this file has been built yet.

Follow-up (2026-12-21): memory work is planned separately in [`memory-plan.md`](memory-plan.md). Its Phase A also fixes
two defects that came out of this plan: the conductor no longer exits on `data/conductor.stop` (item 2.6 added a
listener and did not say to end the process), and Stop's last resort does nothing since the dashboard moved to its
own process (item 5.1).

This is a work order. It is written for whoever carries it out (a person or a model) and assumes they have not seen
the review that produced it. Read sections 1 to 3 before changing any file. Sections 4 to 11 are the work, in order.

Scope: speed, memory, scale and how the system is kept fast. Out of scope by the owner's instruction: security work
and tests of any kind. Where this plan says "measure", it means reading numbers the running system reports, before
and after a change.

## 1. What the review measured

All figures were taken on 2026-12-20 on the machine that runs the system, with the system live. Nothing was changed.

| What | Result | How it was taken |
| --- | --- | --- |
| `GET /api/ops` (the Operations page polls it every 12 s) | 3.04 s first call, then 1.47 s and 1.29 s; 14 KB | `curl` against the live dashboard |
| `GET /api/companies` (polled every 60 s) | 0.82 s; 5.59 MB | same |
| `GET /api/people` (polled every 120 s) | 1.13 s; 1.96 MB | same |
| `GET /api/accounts?include=touched` | 0.91 s; 354 KB | same |
| `GET /api/state` | 3 ms; 13 KB | same |
| Classify all 3,181 companies (`classify()` in `src/company-classify.js`) | 247 ms | read-only script, median of 5 |
| Region filter over all companies (`inTargetRegions()` in `src/regions.js`) | 310 ms | same |
| "About pages still to read" count (`toEnrich()` logic) | 363 ms | same |
| Load all research (`everything()` in `src/accounts/research.js`) | 20 ms | same |
| Share of today's active minutes used (`dayProgress()` logic in `src/control/allowances.js`) | 31 ms | same |
| One single-row write, as the stores do it today (`synchronous = FULL`) | 2.9 ms | throwaway database on the same disk |
| The same write with `synchronous = NORMAL` | 0.10 ms | same |
| The same write inside one transaction with others | 0.004 ms | same |
| Bridge process after 18 h 45 min | 468 MB resident, 314 handles | Windows process counters |
| Conductor / website lane | 115 MB / 105 MB | same |
| Code files changed since the bridge started | none | file modification times |

Data size today: 3,181 companies (547 with their About page read), 1,415 people, 335 invitations, 432 accounts
(50 Focus, 152 Watch), 9,533 organisations, 4,571 facts. The largest database is `accounts.db` at 10 MB.

### Findings, most costly first

**F1. Every dashboard request recomputes everything from scratch, several times over.**
`allCompanies()` (`src/company-store.js:115`) re-classifies all 3,181 companies on each call, about 250 ms. One
`/api/ops` request reaches it about six times: twice inside each coverage ladder (`src/accounts/ladder.js:67` through
`pool.build()`, and `:69`), again in `focusToVisit()` (`src/people-store.js:316`) and in `toVisit()` (`:225`). The
ladder is built twice per request because its cache is keyed by view (`'focus'` and `'all'`, `ladder.js:57`) and lasts
20 seconds while the page polls every 12.

**F2. The region filter builds its regular expressions on every call.**
`regionOf()` (`src/regions.js:52`) creates one `RegExp` per known place name each time the direct lookup misses. It
runs for every company in `toVisit()`, `toEnrich()` and `pool.build()`.

**F3. All of that runs inside the process that drives the browser.**
The bridge serves the dashboard and runs the LinkedIn task on one thread. While `/api/ops` takes 1.3 s, the task's
timers and mouse movements wait. With the Operations page open that is roughly 11% of the time (1.3 s in every 12 s;
derived from the two measurements above, not measured directly).

**F4. One policy check costs about 30 ms, twice that near a quiet window, and has side effects.**
`policy.can()` (`src/control/policy.js:91`) asks the allowance pacer for today's page budget. That walks the day in
5-minute steps twice (`allowances.js:64-76`, up to 576 calls to `quietNow()`; this part measured 31 ms), opens and
closes `control.db` (`allowances.js:96`) and rewrites `data/stretch.json` (`allowances.js:112`) every time. The
whole check was not timed; the figure is derived from that one measurement. The conductor calls it for
each queued item on each pass, tasks call it at every safe step, and the website lane calls it for every site.

**F5. Writes are unbatched and each one waits for the disk.**
All seven databases run with `synchronous = FULL`, so every statement outside a transaction costs about 2.9 ms. Only
`research.save()` uses a transaction. Examples: `accounts/store.js update()` issues one `UPDATE` per changed field
(`:60-66`), and `focus.refresh()` calls it for about 430 accounts every hour and on every approve or reject click
(`focus.js:126-140`); the conductor rewrites the `waiting` reason of every queued item on every pass even when it has
not changed (`conductor.js:340,346`).

**F6. Five of the seven databases have no busy timeout.**
`people.db`, `companies.db`, `posts.db`, `jobs.db` and `quota.db` are opened without one, and three processes write
to them. A write that meets another process's lock fails at once instead of waiting. No "database is locked" line
appears in `control.log` or `bridge.log`, so this has not bitten yet; it is a latent failure, cheap to remove.

**F7. The same module can be loaded twice in one process, with two database connections.**
Modules loaded with `fresh()` get a `?t=<stamp>` URL and reload after an edit. Modules they import with a plain
`import` do not carry the stamp, so they load once and never reload. `accounts/store.js`, `accounts/research.js`,
`company-store.js` and `accounts/extract.js` are loaded both ways (`searchlane.js:12-16`, `edgelane.js:12-14`,
`icp.js:12-14`, `firecrawl.js:9` import them plainly; `ladder.js`, `focus.js` and others use `fresh()`). After an edit,
part of the process runs the old store code and part runs the new. Each stamp change also opens a new set of SQLite
handles that are never closed. This is what remains of the leak described in `docs/ops/memory-leak-2026-11-24.md`.

**F8. The dashboard polls whether or not anyone is looking, and always gets the full payload.**
`dashboard.html:250` polls at 3, 6 and 12 seconds; `nav.js:67` adds an 8-second poll on every page;
`companies.html:539` fetches 5.6 MB every minute. Only `posts.html` checks whether the tab is visible. No endpoint
can answer "nothing changed".

**F9. The bridge holds 468 MB and the cause is not established.**
No code changed while it ran, so it is not the hot-reload leak. Two candidates, both unverified: the repeated
building of multi-megabyte results (F1), and Playwright itself, which attaches to every open Edge tab
(`src/tab.js:19` iterates them all) and by its design tracks each tab's network activity. Phase 0 adds the counters
that settle it.

**F10. The lanes that need no browser work one item at a time.**
`scripts/web-assets.js` reads one site at a time and loads images, fonts and video it never uses. The edge lane runs
its three collectors per account in sequence. Both are keeping up with today's 200-account pool (the run log shows
no backlog), so this only matters when the pool grows.

**F11. Small things on hot paths.** `people.find()` inside a loop (`ladder.js:91`); `structuredClone` of the whole
ladder on every cache hit (`ladder.js:59`); a `RegExp` built per word per person in `allocator.js:57` and per call in
`extract.js:55-57`, `pool.js:30`, `jobtext.js:19`, `recipient-time.js:6`; a timestamp pasted into SQL text at
`people-store.js:95` and `connect-people.js:416`, which makes each call a new statement; `page.content()` pulling a
whole profile page across to match one id (`connect-people.js:115`); `config/accounts.json` re-read inside the
result loop (`searchlane.js:111`).

Not a problem today: table scans. The largest hot table has 335 rows. The indexes in Phase 3 are for growth.

## 2. Rules for this work

These come from the owner and from `CLAUDE.md`. They apply to every phase.

1. No tests, no test files, no QA phase, no security work. Do not mention either.
2. No git commits unless the owner asks.
3. If something needs a restart, finish all preparation first, then stop and ask the owner to do it. A bridge restart
   makes Edge show an **Allow** prompt that only the owner can click.
4. Never put `Date.now()` in a dynamic-import URL. Use `codeStamp()` from `src/stamp.js`.
5. Write regular expressions with the Edit or Write tools, never through a shell heredoc (escaping corrupts them).
6. Ports are reserved in order: 9340 dashboard, 9341 bridge API, 9342 spare. This plan uses 9342 in Phase 5.
7. Do not change what the system does on LinkedIn: pacing, caps, quiet windows and the never-click list stay as they
   are. Every change here is about cost, not behaviour. The two places where behaviour shifts slightly are called
   out in the text (1.4 and 2.1).
8. Facts, not assumptions. When a step says "expected", record what you actually measured.
9. Line numbers in this file are from the code as it stood on 2026-12-20 (commit `78677ff` plus the uncommitted
   changes of that day). Confirm each one against the file before editing; the function names are the anchor.

## 3. Working on a system that is running

The system reloads code while it runs. That is useful and it is also the main way to break it while doing this work.

**What happens when a file is saved.** `codeStamp()` returns the newest modification time under `src/`, `scripts/`
and `config/` (`.js` and `.json`). Within about 1.5 seconds of any save, every running process sees a new stamp, and
its next `fresh()` call loads new copies of the modules it asks for. Edits therefore go live file by file, including
in the middle of a browser task.

**What does not reload.** A module reached by a plain `import` loads once per process and stays until that process
restarts. Today that is: `bridge.js` and what it imports directly (`browser.js`, `tab.js`, `human.js`, `scheduler.js`,
`store.js`, `settings.js`, `stamp.js`); `control/queue.js` everywhere (by design); `routes/util.js`;
`control/shared-account.js`; `net-browse.js`; `exa.js`; `firecrawl.js`; `accounts/_db.js`; and the plainly-imported
copies named in F7. `scripts/conductor.js` and `scripts/web-assets.js` are the main files of their processes and
also need a restart.

**Each stamp change costs memory.** Old module copies cannot be unloaded. Twenty saves in an afternoon are twenty
copies of the module graph in three processes.

**How to land a change.**

- Prepare the whole new content of a file and write it once. Do not make many small edits to the same file.
- Add new files first. Nothing imports them yet, so they are harmless.
- Then change the files that use them, modules with no dependants last. Never leave a file on disk that imports
  something that is not there yet.
- Before the first save of a phase, ask the owner to put the system on Hold (`npm run hold`), or to say that you may
  do it. With Hold on, no browser task is running, so nothing is half-way through when modules reload. Resume after
  the last save (`npm run resume`).
- A file that does not parse must never reach a running process. In Phase 0, write the prepared content to a
  scratch file ending in `.mjs` outside the project, run `node --check` on it, then save it into the project. That
  syntax check is the only check this plan asks for.
- After Phase 0 lands and the processes have been restarted once, use the deploy gate instead (item 0.3): create
  `data/deploy.hold`, make all the edits of the phase, run `node --check` on each changed file where it stands, then
  delete `data/deploy.hold`. The whole phase goes live in one step.

**Each item below is marked** with when it takes effect: *hot* (as soon as it is saved), *conductor restart*,
*website-lane restart* or *bridge restart*.

**Restarts.** The plan needs two, both done by the owner:

- Restart 1, after Phase 0. It activates the deploy gate and the shared database handles in the modules that do not
  reload, clears the bridge's 468 MB, and gives a clean baseline.
- Restart 2, after Phase 5. It activates everything changed in `bridge.js`, `conductor.js`, `queue.js` and
  `web-assets.js` since restart 1.

If the owner prefers a single restart, skip restart 1: Phases 1 to 4 can still land with Hold and careful ordering,
without the deploy gate. The cost is more module copies in memory until the single restart at the end.

What to ask the owner to do for a restart: Hold; create `data/conductor.stop` and wait for the conductor to exit; end
the bridge process (the owner of port 9341) and the website lane (pid in `data/web-assets.lock`); run
`node scripts/conductor.js`; click **Allow** in Edge; Resume.

## 4. Order of work

| Phase | What | Main gain | Takes effect |
| --- | --- | --- | --- |
| 0 | Foundations: shared state, one database handle per file, deploy gate, live counters | Makes the rest safe and measurable | Restart 1 |
| 1 | Compute once: cached read models, region and classification fixes | `/api/ops` from 1.3–3.0 s to well under 0.1 s (expected) | hot |
| 2 | Policy and conductor fast path | Policy check from ~30–60 ms to under 1 ms (expected); no idle writes | hot, part at restart 2 |
| 3 | Write path: transactions, statement reuse, indexes, upkeep | Multi-row writes hundreds of times cheaper; ready for 10× data | hot |
| 4 | Dashboard transport: "nothing changed" answers, polling only when visible | Most polls cost nothing | hot |
| 5 | Process shape: dashboard out of the bridge, conductor wake-up, bridge memory | Browser task never waits for the dashboard | Restart 2 |
| 6 | Lanes at ten times the accounts | 3–4× lane throughput when it is needed | website-lane restart |
| 7 | Keeping it fast | Numbers on tap; an agent can find its way | hot |

Do them in this order. Phases 1 and 2 remove most of the measured cost and need no restart. If time is short, stop
after Phase 4 and ask for restart 2 with whatever is ready.

## 5. Phase 0: foundations

Everything here is additive. Land it, ask for restart 1, then record the baseline (0.5).

### 0.1 Process-wide state that survives reloads (*new file*)

Create `src/state.js`:

```js
// Process-wide state that must outlive hot reloads. Modules are re-imported when code changes (src/stamp.js), so a
// module-level variable is lost on reload. Anything that has to live as long as the process hangs off this object.
export const state = (globalThis.__aid ??= {
  db: new Map(),        // file name -> DatabaseSync (src/db.js)
  stmts: new WeakMap(), // DatabaseSync -> Map(sql -> prepared statement)
  memo: new Map(),      // name -> { key, at, value } (src/memo.js)
  tags: new WeakMap(),  // cached value -> the key it was built under
  diag: { timings: new Map(), loop: null, since: Date.now() },
});
```

Because the state lives on `globalThis`, it does not matter whether a module that uses it was loaded with or without
a stamp. Import `state.js`, `db.js`, `memo.js` and `diag.js` with plain `import` statements. They then load once per
process, so land them complete: a later edit to one of them needs a restart to take effect.

### 0.2 One database connection per file, per process (*new file, then one-line changes*)

Create `src/db.js`:

```js
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { root } from './settings.js';
import { state } from './state.js';

mkdirSync(path.join(root, 'data'), { recursive: true });

/** the one connection to data/<file> in this process */
export function open(file) {
  let db = state.db.get(file);
  if (db) return db;
  db = new DatabaseSync(path.join(root, 'data', file), { timeout: 5000 }); // wait up to 5 s for another process's lock
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA journal_size_limit = 4194304;');
  state.db.set(file, db);
  return db;
}

/** a prepared statement, compiled once per connection. Only for SQL text that does not change between calls. */
export function q(db, sql) {
  let m = state.stmts.get(db);
  if (!m) state.stmts.set(db, (m = new Map()));
  let s = m.get(sql);
  if (!s) m.set(sql, (s = db.prepare(sql)));
  return s;
}

/** changes whenever anything in the database changes, from this connection or any other, in any process */
export const version = (db) => `${q(db, 'PRAGMA data_version').get().data_version}.${q(db, 'SELECT total_changes() AS n').get().n}`;

/** run fn inside one transaction; a call made inside another joins it. fn must be synchronous: never await in it. */
export function tx(db, fn) {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
```

Checked on this machine (Node 24.20.0, SQLite 3.53.4): the `timeout` option sets the busy timeout; `data_version`
changes when another connection commits and `total_changes()` when this one does, so the pair changes on any write
and is stable otherwise; `isTransaction` is a boolean property.

Then replace each long-lived `new DatabaseSync(...)` with `open('<file>')`:

| File | Line | Now |
| --- | --- | --- |
| `src/people-store.js` | 17 | `open('people.db')` |
| `src/company-store.js` | 15 | `open('companies.db')` |
| `src/post-store.js` | 10 | `open('posts.db')` |
| `src/store.js` | 11 | `open('jobs.db')` |
| `src/quota.js` | 12 | `open('quota.db')` |
| `src/accounts/store.js` | 10 | `open('accounts.db')` |
| `src/control/queue.js` | 15 | `open('control.db')` |
| `src/control/policy.js` | 38–39 | `open('people.db')`, `open('companies.db')` |
| `src/control/allowances.js` | 60–61 | the same two |
| `src/control/allowances.js` | 96–98 | `open('control.db')`, and delete the `close()` call |

Remove the `PRAGMA journal_mode` and `PRAGMA busy_timeout` lines from each store's set-up SQL; `open()` owns them.
Leave alone: `backup.js:20` and `shared-account.js:31` (read-only, short-lived, and the second reads the other
system's file), and the three one-off reads of `posts.db` (`conductor.js:84`, `ops.js:58`, `pause.js:24`; item 2.5
replaces them).

Note for the owner: `synchronous = NORMAL` with the write-ahead log keeps the database consistent through any crash.
A power cut or operating-system crash can lose the last few committed writes (seconds of counters or a state
change); an application crash cannot. This is the setting SQLite's own documentation recommends for this mode. If
the owner wants `people.db` kept at `FULL`, add `if (file === 'people.db') db.exec('PRAGMA synchronous = FULL')`.

Takes effect: *hot* for stamped copies; the plainly-imported copies keep their old handle until restart 1, which is
harmless.

### 0.3 Deploy gate (*`src/stamp.js`, restart 1*)

Make hot reload an explicit step. While `data/deploy.hold` exists, `codeStamp()` keeps returning the stamp it already
has, so edits wait. Deleting the file lets the next call see all of them at once.

In `src/stamp.js`, replace the body of `codeStamp()` (lines 42–46):

```js
const holdFile = path.join(root, 'data', 'deploy.hold');
export function codeStamp() {
  const now = Date.now();
  if (now - cache.at > 1500) {
    // data/deploy.hold: keep the code we are running; edits go live together when the file is removed
    if (cache.v && existsSync(holdFile)) cache.at = now;
    else cache = { at: now, v: Math.floor(DIRS.reduce((m, d) => Math.max(m, newest(path.join(root, d))), 0)) };
  }
  return cache.v;
}
```

(add `existsSync` to the `node:fs` import). A process that starts while the file exists has no stamp yet, so it
loads what is on disk; that is the right behaviour for a fresh process.

In `src/bridge.js:124-130`, make `loadWeb()` use `codeStamp()` instead of `web.js`'s own modification time, so the
gate covers the routes too and an edit to a route's helper reloads `web.js`.

Configuration files are read from disk on use and are not gated. Editing a `config/*.json` still applies at once.

### 0.4 Live counters (*new file, small edits; hot except the conductor part*)

Create `src/diag.js`:

- On first import, start `monitorEventLoopDelay({ resolution: 20 })` from `node:perf_hooks` and keep it in
  `state.diag.loop`.
- `timed(name, fn)`: awaits `fn()`, and adds the elapsed milliseconds to `state.diag.timings` under `name`
  (`{ n, total, max }`).
- `snapshot()`: returns `{ pid, uptimeMin, memory: process.memoryUsage(), loopMs: { p50, p99, max }, timings }` with
  the timings sorted by total time, and `reset()` clears timings and the loop histogram.

Wire it in:

- `src/web.js:28-30`: wrap each route call as `timed(`${req.method} ${url.pathname}`, ...)`.
- `src/routes/ops.js`: add `GET /api/diag` returning `snapshot()` plus, when Playwright is loaded in this process,
  the number of live Playwright objects grouped by type
  (`(await import('playwright-core')).chromium?._connection?._objects`, the same private map `ops.js:15` already
  reads), plus `Q.kvGet('diag:conductor')`. `GET /api/diag?reset=1` also resets.
- `scripts/conductor.js`: time each pass of the main loop with `timed('tick', ...)` and every 5 minutes write
  `Q.kvSet('diag:conductor', snapshot())`. *(conductor restart)*
- `package.json`: add `"diag": "node scripts/diag.js"`, a 15-line script that fetches `/api/diag` and prints it as a
  table. It prints numbers and asserts nothing.

### 0.5 Restart 1 and the baseline

Ask the owner for restart 1. Then, with the Operations page open in one tab for 30 minutes during a working period,
run `npm run diag` and copy the figures into the table in section 13: time per route, event-loop p99 and max,
resident memory at 30 minutes, Playwright object counts by type. Take the memory and object counts again after about
12 hours. Those two readings answer F9.

## 6. Phase 1: compute once

All *hot*. Land under the deploy gate.

### 1.1 Region lookup (`src/regions.js`)

Build the "known place inside the text" expressions once, at module load, and remember answers:

```js
const INSIDE = [...MAP].filter(([w]) => w.length > 3)
  .map(([w, r]) => [new RegExp(`(^|[^a-zà-ÿ])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-zà-ÿ]|$)`), r]);
const known = new Map(); // location text -> region (or null)
```

`regionOf(text)` returns `known.get(text)` when present; otherwise it runs the existing logic with the loop at line
52 replaced by a loop over `INSIDE`, stores the answer and returns it. Clear `known` when it passes 50,000 entries.
Expected: the 310 ms pass drops to a few milliseconds after the first call.

### 1.2 Classification, once per company (`src/company-store.js`)

`classify(c, opts)` reads exactly these inputs: `name`, `tagline`, `industry`, `description`, `specialties`, whether
`enriched_at` is set, and `opts.minScore`. Add a helper next to `allCompanies()`:

```js
// classify() is pure in these inputs, so its answer is kept per company until one of them (or the rules) changes
function classifyCached(classify, c, opts = {}) {
  const store = (state.classify ??= { stamp: 0, rows: new Map() });
  if (store.stamp !== codeStamp()) { store.rows.clear(); store.stamp = codeStamp(); }
  const k = `${c.company_key}|${opts.minScore ?? ''}`; // views with different minScore values alternate
  const h = store.rows.get(k);
  if (h && h.name === c.name && h.tagline === c.tagline && h.industry === c.industry &&
      h.description === c.description && h.specialties === c.specialties && h.enriched === !!c.enriched_at) return h.cl;
  const cl = classify(c, opts);
  store.rows.set(k, { name: c.name, tagline: c.tagline, industry: c.industry, description: c.description, specialties: c.specialties, enriched: !!c.enriched_at, cl });
  return cl;
}
```

Import `state` from `./state.js` (`codeStamp` is already imported). Use the helper in `allCompanies()` (line 131)
and `toEnrich()` (line 108). The returned object is shared between calls; nothing may write to it.

### 1.3 A small cache for built results (*new file* `src/memo.js`)

```js
import { state } from './state.js';

/** the value built for `key`; rebuilt when the key changes or the value is older than maxAgeMs. An async build is
 *  shared by everyone who asks while it runs, and forgotten if it fails. */
export function memo(name, key, build, { maxAgeMs = Infinity } = {}) {
  const hit = state.memo.get(name);
  if (hit && hit.key === key && Date.now() - hit.at < maxAgeMs) return hit.value;
  const value = build();
  state.memo.set(name, { key, at: Date.now(), value });
  if (value && typeof value.then === 'function') {
    value.then((v) => v && typeof v === 'object' && state.tags.set(v, `${name}:${key}`), () => state.memo.delete(name));
  } else if (value && typeof value === 'object') state.tags.set(value, `${name}:${key}`);
  return value;
}
/** the key a cached object was built under (so a result derived from it can be cached too), or null */
export const tagOf = (v) => state.tags.get(v) ?? null;
```

Apply it, keyed by `codeStamp()` and the `version()` of every database the result reads:

| Function | File | Key | Notes |
| --- | --- | --- | --- |
| `allCompanies(opts)` | `company-store.js:115` | stamp, `version(companies)` | name `companies:<minScore>` |
| new `companiesByKey(opts)` | `company-store.js` | `tagOf` the list above | the `Map` many callers build by hand today |
| `allPeople(byKey)` | `people-store.js:350` | stamp, `version(people)`, `tagOf(byKey)` | when `byKey` has no tag, build without caching |
| `everything()` | `accounts/research.js:80` | stamp, `version(accounts)` | |
| `build()` | `accounts/pool.js:38` | stamp, `tagOf` the company list | |
| `toVisit(cfg, limit)` | `people-store.js:215` | stamp, the three versions, 5-minute bucket | cache the full list, slice per caller |
| `toEnrich(min, limit)` | `company-store.js:97` | stamp, `version(companies)` | cache the full list, slice per caller |

`companies.db` also holds the page-view counter, so its version moves on every LinkedIn page view. That is fine:
after 1.2 a rebuild of `allCompanies()` costs about 30 ms (one `SELECT *` and a map), and within one request it is
still built once.

Replace the hand-built maps with `companiesByKey()` at `routes/people.js:16-17`, `routes/companies.js:39`,
`ladder.js:69`, `people-store.js:246,316,354`, `focus.js:78`, `market.js:19`, `network-score.js` (in `candidates()`),
`collect-assets.js:58` and `web-assets.js:217`.

Cached results are shared. Before landing, search every caller of `allCompanies(`, `allPeople(`, `everything(` and
`compute(` for code that assigns to, or sorts in place, what it was given. Known sites to change so they build new
objects instead:

- `routes/companies.js:46-49` sets `people_read` and `people_hidden` on company rows.
- `routes/accounts.js:58` replaces `a.people` on ladder rows.
- `people-store.js:318` sorts the ladder's `accounts` array in place.
- `allocator.js:152-160,185` changes `a.status` and `a.people`; give `allocate()` its own copy with
  `structuredClone(r)` (it runs a few times a day).

### 1.4 The ladder, built once for every view (`src/accounts/ladder.js`)

Today each view (`touched`, `pool`, `focus`, `watch`, `all`) is a separate full build. Change `compute()` to:

1. Run `attribute()` first, outside the cache (it writes; on most calls it finds nothing to do).
2. Build the `'all'` ladder through `memo('ladder', key, ...)` with key: stamp, `version()` of `people.db`,
   `companies.db` and `accounts.db`, and `Math.floor(Date.now() / 300000)` (a 5-minute bucket, because the
   "unanswered after 21 days" state and the decaying need score depend on the clock).
3. Derive the asked-for view from it by filtering and sorting a copy of the row list, using the same conditions as
   lines 145–148 and the sort at line 177.
4. Return the result as is. Delete the `structuredClone` calls (lines 59 and 61) and the `globalThis.__ladderCache`
   lines here and in `accounts/store.js:50,55`; the version key replaces them.

Keep `nocache` as a way to force a rebuild. In the build itself, replace `people.find(...)` at line 91 with a
`Map` of people by `person_key` made once before the loop.

One visible difference: the "next step" line for Focus and Watch accounts uses acceptance rates learned from the
rows in view (`learnAccept(rows)`, line 169). Built from `'all'`, every view now uses the rates learned from all
accounts, which is what the allocator itself already uses. Say so in the changelog.

### 1.5 Hoisted expressions and small fixes

- `allocator.js:53-60` `affiliation()`: build the word and acronym expressions once per account name and keep them
  in a module-level `Map`.
- `pool.js:25-34`, `extract.js:55-57`, `jobtext.js:19`, `recipient-time.js:6`: build the expressions once at module
  load instead of per call.
- `searchlane.js:111`: read `config/accounts.json` once per `findings()` call, not once per result.
- `connect-people.js:115`: replace `page.content()` with
  `page.evaluate(() => document.documentElement.innerHTML.match(/fsd_profile(?:%3A|:)(ACo[\w-]+)/)?.[1] ?? null)`
  so only the id crosses from the browser.

### 1.6 The Operations state (`src/ops.js`)

After 1.1 to 1.4 most of `opsState()` is cheap. Finish it:

- `pending` (lines 54–70): wrap in `memo('ops.pending', <minute bucket>, ...)`. Item 2.5 later replaces it with a
  value the conductor publishes.
- `problems()` (line 87): `memo` for 30 seconds; it reads and parses the last 256 KB of `control.log`.
- `allowances.summary()` (line 142): cheap after Phase 2.

### Measure

`npm run diag` after 30 minutes with the Operations page open. Record the same rows as the baseline. Expected, to
be confirmed: `/api/ops` under 100 ms on a typical call, `/api/people` and `/api/accounts` under 100 ms, and
`/api/companies` limited by serialising 5.6 MB (Phase 4 deals with that).

## 7. Phase 2: policy and conductor fast path

### 2.1 Quiet windows by arithmetic (`src/pacing.js`, `src/control/allowances.js`; *hot*)

Add to `pacing.js`:

```js
/** quiet intervals [fromMs, toMs] that overlap [a, b], merged and in order: the same windows and per-day shifts
 *  quietNow() uses, including the "resumed by hand" skip */
export function quietIntervals(a, b, p = loadPacing()) { ... }
```

For each calendar day from the day before `a` to the day of `b`, and each window in `p.quietWindows`, compute `from`
and `to` exactly as `quietNow()` does (lines 50–57), drop a window when `skipUntil() >= to`, keep those that overlap
`[a, b]`, then merge overlaps. Have `quietNow()` use the same per-window helper so there is one definition. Then:

- `allowances.activeMinutes(a, b)` (lines 64–70) becomes `(b - a) / 60000` minus the minutes of overlap with
  `quietIntervals(a, b)`.
- `pacing.minutesToQuiet(now)` (lines 66–69) becomes `0` when `quietNow(now)`, otherwise the minutes to the first
  interval starting within 24 hours, otherwise `Infinity`.
- `connect-people.js:336-337` (the free-minute list in `planFill`) can build its list from the same intervals.

The results are exact where the old code stepped in 5-minute blocks, so figures may differ by a few minutes at a
window's edge. The windows themselves do not move.

### 2.2 The pacer's answers, kept for a moment (`src/control/allowances.js`; *hot*)

- `pages()` (line 152): `memo('alw.pages', version(companies) + minute bucket, ...)`.
- `invites()` (line 120): `memo('alw.invites', version(people) + minute bucket, ...)`.
- `monthly()` (line 184): `memo` keyed by `version(quota)` and the minute bucket.
- `stretch()` (line 89): `memo` keyed by the day and a 5-minute bucket; read through `open('control.db')` and
  `q()`; write `data/stretch.json` only when `active`, `invitesExtra`, `pagesFactor`, `weekExtra` or `day` differ
  from what was last written (keep the last written value in `state`).

The version keys keep the answers exact: any invitation or page view changes the key.

### 2.3 Configuration reads (*optional; hot*)

Each policy check re-reads and re-parses about ten small JSON files. If the Phase 0 timings show `policy.can` still
above 1 ms after 2.1 and 2.2, add `src/jsoncache.js` with `readJson(file, fallback)` that returns the parsed object
cached by the file's modification time and size, and use it in `pacing.loadPacing`, `policy.json`, `allowances.json`,
`invitations.cfg`, `quota.loadVisibility`, `pool.config`, `outreach/store.config` and `lanes.js:57`. The object is
shared: nothing may write to it. Otherwise skip this item.

### 2.4 No idle writes (`src/control/queue.js:66`; *restart 2*)

```js
export const setWaiting = (id, why) => q(db, 'UPDATE work SET waiting = ? WHERE id = ? AND waiting IS NOT ?').run(why, id, why);
```

While here, switch the other one-line statements in `queue.js` to `q(db, ...)`.

### 2.5 One definition each (*hot for readers; restart 2 for the conductor*)

- The task-to-kind table exists three times (`conductor.js:113-117`, `now.js:37-38`, `routes/ops.js:75`). Move it to
  `control/queue.js` as `export const kindOf = (task) => ...` and import it in all three.
- "What each kind still has to do" exists three times (`conductor.js:79-106`, `ops.js:54-70`, `pause.js:24`). Move
  it to a new `src/control/pending.js` that exports `pending()` returning
  `{ posts, companySearches, aboutPages, peopleCompanies, assets }`. The conductor calls it on its 4-minute look and
  stores the result with `Q.kvSet('pending', { at, ...counts })`; `ops.js` reads that value and computes its own
  only when it is missing or older than 10 minutes.

### 2.6 Wake the conductor instead of waiting for its next pass (*restart 2*)

Today a Connect click or "Do now" waits up to 25 seconds for the conductor's next pass.

- `scripts/conductor.js`: start a tiny HTTP server on `127.0.0.1:${settings.ports.spare}` (9342). `POST /wake`
  resolves the current sleep at once. Replace the `sleep(...)` at line 389 with a sleep that either the timer or a
  wake ends.
- `control/queue.js`: export `wake()`, a fire-and-forget `fetch` to that port with a 500 ms timeout and errors
  swallowed.
- Call `wake()` after `enqueue` in `routes/ops.js` (`/api/queue/add`), `routes/people.js:69`, `now.js runNow()`, and
  after `Q.cancel` in `routes/ops.js:62`.
- `src/bridge.js`, in the `finally` of `startJob` (line 85): call the same wake so the next item starts as soon as
  one ends.

The loop keeps its normal cadence as the fallback. This does not change pacing on LinkedIn: rests between batches
and gaps between invitations are set explicitly elsewhere (`batchRestUntil`, `spacing()`).

### Measure

`timings` for `tick` in `diag:conductor` and the bridge's event-loop p99. Expected: a policy check under 1 ms;
`control.db-wal` stops being rewritten on idle passes.

## 8. Phase 3: write path, schema and upkeep

All *hot* unless marked.

### 3.1 Transactions around multi-row writes

Wrap each of these in `tx(db, () => { ... })`. None of them awaits inside the loop; keep it that way.

| Where | What it writes |
| --- | --- |
| `accounts/store.js:70-84` `snapshot()` | about 430 rows a day |
| `accounts/focus.js:126-157` | tier, rank and owner for every account, hourly and on each team decision. `fillFocusFromSeen` (line 164) awaits, so it stays outside |
| `accounts/ladder.js:37-47` `attribute()` | one update per unattributed invitation |
| `people-store.js:118-127` `logVisObs()`, `:128-141` `saveSeen()` | per company read |
| `people-store.js:443-455` `prune()` | the delete loop and the final delete |
| `tasks/search-people.js:138-151` `keep()` | the `savePerson` loop |
| `tasks/connect-people.js:278,288,375` | the `not_before` update loops in `planFill()` |
| `outreach/store.js:108-161` `sync()` | the whole function body |
| `scripts/website-people.js:92-99` | per company *(separate script; applies on its next run)* |

`research.save()` (`research.js:37-66`) already has a transaction; change it to `tx()` and `q()` so its statements
are compiled once instead of once per row.

### 3.2 One update per account (`accounts/store.js:54-68`)

Collect the changed fields first, then issue a single `UPDATE accounts SET a = ?, b = ?, ... WHERE company_key = ?`
(plus `tier_since` when the tier changed), then write the events. The field names come from the fixed `allowed` list,
so building the column list from them is safe.

### 3.3 Statements compiled once

Use `q(db, sql)` in the functions that run inside loops: `savePerson`, `saveSeen`, `logVisObs`, `markConnect`,
`countView`, `quota.record`, `research.recordRun`, `research.fresh`/`lastRun`, `invitations.counts`/`spacing`.
First make two statements cacheable by binding the timestamp instead of pasting it into the SQL:
`people-store.js:95` and `connect-people.js:416`. Elsewhere the gain is about 9 microseconds a call; leave those.

### 3.4 Indexes for growth

Add as `CREATE INDEX IF NOT EXISTS` lines in each store's set-up SQL. They cost nothing noticeable today and keep
the hot queries flat as tables grow.

- `people.db`: `connect_queue (state, done_at)`, `connect_queue (state, source, not_before)`,
  `connect_queue (company_key)`, `people_links (company_key)`, `seen_cards (company_key)`,
  `outreach (stage, next_due_at)`, `outreach_events (kind, at)`, `vis_hidden (obs_id)`.
- `accounts.db`: `account_snapshots (company_key, day)`, `account_events (kind, at)`, `signals (type, at)`,
  `signals (seen_at)`, `orgs (org_key)`, `collector_runs (collector, at)`, `allocator_log (person_key)`.
- `companies.db`: `companies (alias) WHERE alias IS NOT NULL`, `companies (enriched_at)`.
- `control.db`: `work (dedupe, state)`, `work (kind, state)`, `work (finished_at)`.

### 3.5 Nightly upkeep (`src/control/lanes.js`, next to the backup at line 96)

After the backup succeeds, for each database: `PRAGMA optimize;` and `PRAGMA wal_checkpoint(TRUNCATE);`. Delete
`work` rows finished more than 90 days ago. Rotate `data/control.log` and `data/now.log` when they pass 5 MB (rename
to `.1`, keep three). `bridge.log` is held open by the bridge, so rotate it in `conductor.js startBridge()` just
before the spawn. *(lanes: hot; `startBridge`: restart 2)*

Do not delete from `quota`, `vis_obs`, `account_snapshots` or `page_snapshots` without the owner's decision
(section 12).

### 3.6 Exports only when something changed (`tasks/search-people.js:466-467`)

Keep the last exported `version(people)` in `state` and skip `exportPeople()` when it has not moved. The same for
`exportCompanies()` where it is called after a batch.

## 9. Phase 4: dashboard transport

All *hot*.

### 4.1 "Nothing changed" answers

In `src/web.js`, add a helper the routes can call before doing any work:

```js
// answers 304 when the page already holds this version; otherwise sets the ETag for the response that follows
function unchanged(req, res, parts) {
  const tag = `"${createHash('sha1').update(parts.join('|')).digest('base64url').slice(0, 16)}"`;
  if (req.headers['if-none-match'] === tag) { res.writeHead(304, { etag: tag }); res.end(); return true; }
  res.setHeader('etag', tag);
  return false;
}
```

Pass it to the route modules alongside `sendJson`. Use it at the top of the large read routes with these parts:

| Route | Parts |
| --- | --- |
| `/api/companies` | stamp, `version(companies)`, `version(people)`, quiet label, cooldown end, 10-minute bucket |
| `/api/people` | the same, plus `version(quota)` and whether people work is paused |
| `/api/accounts`, `/api/accounts/one` | the query string, stamp, the three ladder versions, 5-minute bucket |
| `/api/outreach` | stamp, `version(people)`, `version(accounts)`, the newest modification time in `data/copy/` (written copy is read from there and is not covered by the stamp), 5-minute bucket; call `sync()` before computing the tag |
| `/api/posts`, `/api/jobs` | stamp, `version(posts)` or `version(jobs)` |

In each page's `load()`, keep the last `ETag`, send it as `If-None-Match`, and return without re-rendering on a 304:

```js
let etag = null;
const r = await fetch(url, { cache: 'no-store', headers: etag ? { 'If-None-Match': etag } : {} });
if (r.status === 304) return;
etag = r.headers.get('etag');
```

Pages: `companies.html:458`, `people.html:381`, `accounts.html:192,195`, `outreach.html:107`, `posts.html:244`,
`jobs.html:218`.

### 4.2 Poll only when someone is looking

- Every page: skip the interval's work when `document.hidden`, and call `load()` once on `visibilitychange` when
  the page becomes visible again. `posts.html:639` already does the first half.
- `dashboard.html:250`: poll the job log every 3 seconds only while a job is running (`S.busy`), otherwise every
  15; keep 6 and 12 seconds for the other two.
- `nav.js:67`: 20 seconds instead of 8 for the hold state, and skip when hidden.

### 4.3 Smaller first load (*do this only if the Companies page still feels slow after 4.1*)

`/api/companies` sends every company's full description and evidence. Send the list fields with the description cut
to 300 characters, and add `/api/companies/one?key=` for the detail panel to fetch the full row when it opens. This
touches `companies.html`'s detail panel; keep the change to that.

Compression is deliberately not in this plan: over the loopback interface it costs more processor time than it
saves.

### Measure

Request counts and total time per route in `npm run diag` over 30 minutes with the Companies and Operations pages
open. Expected: most `/api/companies` and `/api/people` polls answer 304 in about a millisecond.

## 10. Phase 5: process shape (restart 2)

Prepare everything, then ask for one restart.

### 5.1 Move the dashboard out of the bridge

After Phase 1 a dashboard request is cheap, but it still shares a thread with the browser task, and any future slow
route would again stall it. The process that owns the Edge connection should do nothing else.

- New `scripts/web-server.js`: an HTTP server on `settings.ports.dashboard` (9340) that serves `/` (`dashboard.html`)
  and everything `src/web.js` handles, and forwards these paths unchanged to `127.0.0.1:9341`: `/status`,
  `/api/state`, `/run`, `/job`, `/api/schedule/toggle`, `/api/ops/downloads-default`, `/api/ops/force-stop`. Give it
  the same single-instance lock pattern as `web-assets.js` (`data/web.lock`) and log to `data/web.log`.
- `src/bridge.js`: listen on `settings.ports.api` only (line 184). Keep `/status`, `/api/state`, `/run`, `/job`,
  `/api/schedule/toggle`. Move the two routes that need the Playwright connection out of `routes/ops.js` into the
  bridge: `downloads-default` (lines 96–104) and the `forceStop()` function (lines 13–38) as
  `POST /api/ops/force-stop`. Remove the `loadWeb()` call from the bridge's handler.
- `src/routes/ops.js`: `/api/ops/stop` keeps cancelling through the queue; where it called `forceStop()` it now
  posts to the bridge's `/api/ops/force-stop`. Replace the hard-coded `http://127.0.0.1:9341` with
  `settings.ports.api`.
- `scripts/conductor.js`: keep the web server running the way `lanes.js:83-94` keeps the website lane running
  (check the lock, spawn detached if it is gone). The conductor's own calls already go to 9341.
- `/api/diag` then reports the web process; add the bridge's `snapshot()` to `/api/state` so both are visible.

Gain: a dashboard request can never delay the browser task; the dashboard can be restarted at any time without an
Edge prompt; the bridge no longer loads the read-model modules at all.

If the owner would rather not add a fourth process, skip 5.1. Phases 1 to 4 already remove the measured stall.

### 5.2 Smaller bridge changes

- Keep the task tab between jobs: hold the `page` from `ownTab()` in a module variable in `bridge.js` and reuse it
  while `!page.isClosed()`, instead of opening a CDP session on every open tab at each job start (`tab.js:19-20`).
- Wake the conductor when a job ends (item 2.6).
- `loadWeb()` on `codeStamp()` (item 0.3), if 5.1 is skipped.

### 5.3 Decide what to do about bridge memory

Use the two readings from 0.5 and one more after restart 2.

- If memory is flat after Phase 1, F9 was the repeated building of large results. Nothing more to do.
- If it still climbs and the Playwright object counts climb with it (`Request`, `Response`, `Frame`, `Page` objects
  far beyond the one tab the system uses), the cause is Playwright following the owner's other tabs. Report the
  figures to the owner with the options: accept it and note the plateau; keep fewer tabs open in that Edge profile;
  or, as a separate project, drive the one tab over a raw CDP session instead of Playwright's whole-browser
  attachment. Do not start the third without a decision; it touches every task.

## 11. Phase 6 and 7

### Phase 6: lanes at ten times the accounts

Not needed at today's 200-account pool. Do it when the pool or the Watch tier is enlarged.

- **6.1 Website lane, lighter pages** (`scripts/web-assets.js:221`; *website-lane restart*). The lane reads text,
  links and image `alt` text only. After `newContext`, abort requests whose resource type is `image`, `media` or
  `font` (`ctx.route('**/*', ...)`). The `alt` attributes are in the HTML and stay readable.
- **6.2 Website lane, three sites at once** (`web-assets.js:222-227`). Replace the `for` loop with three workers
  taking from the same list. Each site keeps its own pauses between pages (`delayMs`), so no single site sees more
  traffic than today. Check `policy.check('web')` before each site as now.
- **6.3 Website guessing** (`web-assets.js:180-201`). Up to 16 addresses are tried one after another with an
  8-second timeout each. Try them four at a time and stop at the first that passes the title check.
- **6.4 Edge lane** (`accounts/edgelane.js:25-85`). Run the three collectors for one account together with
  `Promise.allSettled`, and two accounts at a time.
- **6.5 First classification off the request path.** After a rule change, every company is classified again on the
  first read (about 250 ms at 3,181; about 2.5 s at 30,000). Have the conductor call `allCompanies()` once after its
  modules refresh, and in `allCompanies()` yield to the event loop (`await new Promise(setImmediate)`) every 500
  rows when more than 2,000 need classifying.

The search lane is limited by its monthly caps, not by speed. Leave it serial.

### Phase 7: keeping it fast

- **7.1 Budgets.** Add a short "Performance" section to `docs/OPERATIONS.md` with the figures from section 13 once
  they are filled in, as the levels to hold: per-route times, event-loop p99, bridge memory at 12 hours.
  `npm run diag` shows where things stand.
- **7.2 One line per event.** `control.log` is prose and has to be parsed with regular expressions
  (`problems.js:52-58`). Add `Q.event(type, fields)` in `control/queue.js` that appends one JSON line to
  `data/events.jsonl` (`{ at, type, ...fields }`), and write one for each finished work item (kind, minutes, pages,
  result), each lane round (lane, accounts done, failures, milliseconds) and each route slower than 200 ms.
  `problems.js` and the digest can then read facts instead of matching text. Keep `control.log` as it is for people.
- **7.3 A working guide for agents.** `CLAUDE.md` is a set-up guide for a new laptop. Move that to `docs/SETUP.md`
  and make `CLAUDE.md` the working guide: the standing rules (unchanged), a one-paragraph map of the processes,
  section 3 of this file in short form (what reloads, what does not, the deploy gate, how to ask for a restart),
  the rule "state lives in `src/state.js`, connections come from `src/db.js`", and "measure with `npm run diag`
  before and after a change".
- **7.4 One import rule.** A store or cache module must behave the same whether it was loaded with or without a
  stamp. After Phase 0 that holds for connections and caches. Add the rule to `CONTRIBUTING.md`, and when touching
  `searchlane.js`, `edgelane.js`, `icp.js` or `firecrawl.js`, change their plain imports of project modules to
  `fresh()` so an edit to a store reaches every user of it.
- **7.5 A number with every change.** Each landing adds a line to `CHANGELOG.md`: what changed and the before and
  after figure from `npm run diag`.

## 12. Decisions for the owner

1. **Two restarts or one.** Two is safer and gives a clean baseline; each means one Allow click in Edge.
2. **May the agent run `npm run hold` and `npm run resume` itself** around each landing, or will the owner do it?
3. **`synchronous = NORMAL`** (item 0.2): accept the "last few writes on a power cut" trade, or keep `people.db` at
   `FULL`.
4. **A separate dashboard process** (item 5.1): yes, or stay with three processes.
5. **Retention.** How long to keep `quota` rows (suggest 13 months), `vis_obs` and `vis_hidden` (suggest keep all:
   the visibility experiment reads history), `account_snapshots` (suggest 13 months) and `page_snapshots` (suggest
   the latest three per page).
6. **Adaptive freshness (a change in behaviour, not in this plan's default).** LinkedIn page views are the scarce
   resource. The Posts and Jobs tabs of every pool company are re-read on a fixed 7-day clock (3 days when
   approved), about 195 company visits a week. A company whose Jobs tab was empty on the last two visits, or that
   posts less than once a fortnight, could be revisited half as often, and the saved views spent on Focus accounts.
   Before deciding, count how many of the last four weeks' `li-jobs` and `li-posts` runs found nothing new
   (`collector_runs.summary`). If the owner wants it, it is a `collect.adaptive` block in `config/accounts.json` and
   a multiplier in `collect-assets.js ttlFor()`.

## 13. Results (fill in as each phase lands)

| Figure | Before (2026-12-20) | After restart 1 | After Phase 1 | After Phase 2 | After Phase 4 | After restart 2 |
| --- | --- | --- | --- | --- | --- | --- |
| `/api/ops`, typical | 1.29–1.47 s | | | | 0.013–0.117 s (3 readings, 2026-12-20 18:25) | |
| `/api/ops`, first call | 3.04 s | | | | | |
| `/api/companies` | 0.82 s, 5.59 MB | | | | 0.077–0.268 s, 5.59 MB full body; 304 in about 2 ms when unchanged | |
| `/api/people` | 1.13 s, 1.96 MB | | | | 0.038–0.049 s, 1.96 MB full body; 304 in about 2 ms | |
| `/api/accounts?include=touched` | 0.91 s | | | | 0.007–0.011 s, 354 KB; 304 in about 2 ms | |
| Bridge event-loop delay, p99 / max | not yet measured | 33.9 ms / 700 ms (4 min after a bridge restart) | | | | |
| Conductor pass, median / max | not yet measured | 45.6 ms avg / 1086 ms (50 passes) | | | | |
| Bridge memory at 30 min / 12 h | – / 468 MB at 18 h 45 min | | | | | |
| Playwright objects by type | not yet measured | Frame 40, Page 6, Worker 11, Request 8, Response 4 (4 min up) | | | | |
| Share of polls answered 304 | 0 (not supported) | | | | 304 confirmed on /api/people, /api/companies, /api/outreach, /api/accounts; share over time not yet read | |

Notes (2026-12-20): the "After Phase 4" column holds the first readings with Phases 1 to 4 live in the running bridge; the per-phase columns before it were not read separately. The 30-minute baseline with the Operations page open is not taken yet. Restart 2 (Phase 5: dashboard process, bridge log rotation, conductor wake) is prepared but not applied; data/web.enabled switches the dashboard over. Left out on purpose: keeping the bridge task tab between jobs (it changes browser behaviour for little gain), the optional smaller /api/companies, jsoncache (2.3), control/pending.js (2.5) and Phase 6.
