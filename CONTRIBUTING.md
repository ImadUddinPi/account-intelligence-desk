# Contributing

This is a small team's working tool, so the rules are short.

1. **Work on a branch, merge through a pull request.** Name the branch for what it does (`fix-closed-tab`, `add-registry-lane`). Do not commit to `main`.
2. **Keep the principles.** A person sends every message; every claim in a dossier has a source or is marked *unverified*; browser work goes through the conductor and the policy, never around them.
3. **Never use `Date.now()` in a dynamic-import URL.** Use `codeStamp()` from `src/stamp.js`; the old pattern leaked gigabytes of memory.
4. **Keep private material out.** `data/`, keys, named contacts and client research are git-ignored on purpose. Add an `.example` file instead of committing a real one.
5. **Say what changed and why** in the pull request, and note anything that needs a restart of the bridge or the conductor.
6. **Update the docs** under `docs/` when behaviour changes; `docs/design/` holds the specs.

## Imports and shared state
- Never put `Date.now()` in a dynamic-import URL; use `codeStamp()` from src/stamp.js. Edit under `data/deploy.hold` (create it, edit, `node --check`, delete it) so running processes pick up a change in one step.
- Open databases with `open()` from src/db.js, prepare repeated SQL with `q(db, sql)`, and put multi-row writes in `tx(db, () => ...)` (synchronous body, no awaits).
- Memoized results (`allCompanies`, `companiesByKey`, `allPeople`, the ladder, `research.everything`) are shared objects: copy before you change or sort them.
- src/routes/util.js and other files imported without a stamp only change at a restart; put new shared helpers in a new file.
