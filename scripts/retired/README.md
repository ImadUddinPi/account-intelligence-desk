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
