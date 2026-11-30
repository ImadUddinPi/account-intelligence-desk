# Memory leak: findings and fix (2026-11-24)

**Symptom:** the machine ran short of RAM (23.7 GB total); background tasks were killed for memory; the bridge was found not running at 16:26.

**Measured (Windows process counters):** `src/bridge.js` (started 16:29) held 8.7 GB of private memory, 4.4 GB resident and 27,573 handles after five hours. `scripts/conductor.js` (33 hours old) held 1.8 GB and 11,903 handles. Everything else in the project was small (website lane about 0.6 GB, Playwright MCP processes about 56 MB each). Edge (36 processes, 3.6 GB) and Claude itself (0.8 GB) are separate from the project.

**Reproduced:** each call to `/api/ops` added about 57 handles and 10 MB of private memory in the bridge; each `/api/accounts` call added about 2 handles and 2 MB. With the dashboard open, its polling (every 3, 6 and 12 seconds) gave about 300 handles and 120 MB a minute, even while all work was on hold.

**Cause:** about 28 modules loaded their collaborators with `import(url + '?t=' + Date.now())`, so that edits apply without a restart. A different query string is a different module, so every call created a fresh copy of the module and of everything it loads at top level (including open SQLite handles). Node cannot unload ES modules, so the copies and their handles were never freed.

**Fix:** `src/stamp.js` exports `codeStamp()`, the newest modification time of `src/`, `scripts/` and `config/` (cached 1.5 s). All 28 files now use `?t=${codeStamp()}`. While nothing is edited the URL is identical, so Node reuses one copy; an edit changes the stamp once and the next call loads the new code. Hot reloading is kept.

**Verified:** after the change, 20 more dashboard requests changed the bridge's handle count by 0 (28,604 to 28,603), where 20 requests before would have added about 600. The restarted conductor sits at 29 MB and 197 handles (was 1.8 GB and 11,903); the restarted website lane at 58 MB.

**Still to do:** the running bridge process still holds the 9 GB it already leaked. It only frees on a restart, which makes Edge ask to allow remote debugging, so a person has to click Allow. After that restart memory should stay near a few hundred MB.

**Rule going forward:** never put `Date.now()` in a dynamic import URL; use `codeStamp()`.
