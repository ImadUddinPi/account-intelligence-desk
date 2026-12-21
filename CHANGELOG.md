# Changelog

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
