# config/

One file per concern. Files are read fresh, so most edits apply without a restart. `npm run config:check` (also shown
as a banner on the dashboard) rejects files that do not parse, unknown top-level keys (typos) and missing essentials.
When you add a top-level key, add it to `KNOWN` in `src/config-check.js` and to the table below.

| File | Owns | Read by |
|---|---|---|
| `settings.json` | Edge profile and CDP port, the three ports (dashboard, API, spare), action delays | everything (`src/settings.js`) |
| `work.json` | Which work kinds are switched off (posts search, jobs search) | policy, conductor |
| `pacing.json` | Quiet windows, rests between batches, work mix, cooldown, monthly allowances | `src/pacing.js`, `src/control/*` |
| `plan.json` | The timetable: which task runs at which time | scheduler, conductor |
| `schedule.json` | Legacy timetable, replaced by `plan.json` (kept for rollback, see `scripts/retired/README.md`) | nothing live |
| `accounts.json` | Account coverage: pool, Focus 50 (cap, owners, reject reasons), allocator, need weights, signal phrases, and `search` (Serper/Exa/Firecrawl lane and monthly caps) | `src/accounts/*`, conductor |
| `icp.json` | How an account's ideal sponsor profile is derived and tiered | `src/accounts/icp.js` |
| `people-searches.json` | People search at company pages, daily page budget, daily invitation fill, acceptance check | `src/tasks/search-people.js`, `src/tasks/connect-people.js` |
| `company-searches.json` | Company discovery queries (terms by geography) | `src/company-plan.js` |
| `visibility.json` | Network visibility experiment and connect strategy | `src/tasks/visibility-*.js` |
| `logins.example.json` | The shape of `data/logins.json`: the LinkedIn logins, their browsers, limits and the release, rest and ramp settings (`docs/OPERATIONS.md`, Several LinkedIn logins) | `src/logins.js` |
| `outreach.json` | Generic message wordings, groups, hooks, lint rules (account copy in `data/copy/` wins) | `src/outreach/*` |
| `post-searches.json`, `searches.json` | Posts and jobs searches (both off in `work.json`) | posts/jobs tasks |
| `registry.json`, `named-targets.json`, `dossier-claims.json` | Per-client research (gitignored); `*.example.json` show the shape | registry lane, named-targets, verify-claims |

Keys starting with `_` (and `about`, `help`) are notes for people and are ignored by the code.
Secrets are not here: they live in `data/secrets.json` (gitignored): `serper`, `exa`, `exa_backup`, `firecrawl`,
`companies_house`, `logins`.
