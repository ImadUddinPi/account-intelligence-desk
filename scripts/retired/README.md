# Retired

Replaced by the control plane (`docs/design/control-plane.md`) on 2026-11-21:

- `post-batches.js` (background runner) and `connect-fill.js` (daily-fill loop): the conductor
  (`scripts/conductor.js`) now queues and starts this work.
- Their schedule moved from `config/schedule.json` to `config/plan.json`.

To roll back:
1. Copy the entries from `config/plan.json` back into `config/schedule.json`.
2. Stop the conductor (create `data/conductor.stop`).
3. Move both scripts back to `scripts/` and start them detached.

The stores are unaffected.

## Moved here 2026-12-15 (one-off research and helpers nothing else references)

`ff-gap-diligence.js`, `ff-targets.js`, `nbe-gaps.js`: one-time diligence for named accounts.
`resume-after-lunch.js`: a manual resume helper, replaced by `npm run resume`.
`posts-digest.js`: posts search is off (`config/work.json`).
To run one again, move it back to `scripts/` (they import `../src/...`).
