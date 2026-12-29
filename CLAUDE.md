# Setting this project up on a new Windows laptop

This folder is a complete copy of a working LinkedIn outreach / account-research system. Your job on first read is **only to set it up and get it running**. Do not pick up any task; the user will give you one afterwards.

## What it is
A bridge (`src/bridge.js`, API on 127.0.0.1:9341, dashboard on 9340) holds one CDP connection to the user's own Edge (stable, Default profile). A conductor (`scripts/conductor.js`) is the only process that starts browser work. A website lane (`scripts/web-assets.js`) and the Brave/Exa/Companies House lanes feed `data/accounts.db`. Read `README.md` and `docs/design/control-plane.md` for the detail. Everything is plain Node (ESM, `node:sqlite`) with one dependency, `playwright-core`.

## Set-up steps (do them in this order)
1. **Node**: needs Node 22.5 or newer (the source uses `node:sqlite`; it was built on Node 24 LTS). If `node -v` is older or missing: `winget install OpenJS.NodeJS.LTS`, then open a new shell.
2. **Dependencies**: from this folder run `npm install` (installs `playwright-core`; no browser download is needed, it attaches to Edge).
3. **Edge**: Microsoft Edge stable must be installed. `config/settings.json` already points at `%LOCALAPPDATA%\Microsoft\Edge\User Data`, profile `Default`, so nothing there needs editing. Check nothing else uses ports 9340, 9341, 9342 (`Get-NetTCPConnection -LocalPort 9340,9341,9342`). If one is taken, change the three numbers under `ports` in `config/settings.json` and use the next free ones in order.
4. **Secrets**: `data/secrets.json` is included (Brave, Exa and Companies House keys, plus saved logins). It is gitignored; leave it there. Save any new login the user gives you into its `logins` object and use it freely.
5. **Data**: `data/*.db` are consistent snapshots from the old laptop (people, companies, accounts, quota, control). Do not delete them: they hold the account tiers, research, invitation history and the monthly allowance counters. Locks and process state were deliberately left out, so nothing will think a process is already running.
6. **Memory**: the previous assistant's notes are in `handoff-memory/`. Copy those `.md` files into this project's Claude memory folder (Claude Code stores it under `~/.claude/projects/<this-folder-path-mangled>/memory/`; create it if missing, and keep `MEMORY.md` as the index). They carry the user's standing rules; read them before anything else.
7. **LinkedIn login**: the new laptop's Edge Default profile must be signed in to the user's LinkedIn account. Ask the user to do that themselves; never handle LinkedIn credentials, 2FA or CAPTCHAs.
8. **Start-up needs the user**: `edge://inspect/#remote-debugging` must have **Allow remote debugging for this browser instance** ticked, and Edge shows an **Allow** prompt on each new bridge connection. Do all the preparation first, then stop and ask the user to do those clicks. Then run `npm run bridge` (or start the conductor, `node scripts/conductor.js`, which starts the bridge itself) and check `http://127.0.0.1:9340/` loads and shows the browser as connected.
9. **Autostart (optional, ask first)**: `npm run autostart:install` adds a Startup shortcut that launches the conductor at logon.

## Do not run the old and new laptop at the same time
Both would drive the same LinkedIn account and double the invitations and page views. The old laptop's conductor must be stopped (or the new one left idle) before the new one runs. The allowance counters in `data/quota.db` were copied as of the snapshot date; if the old laptop did more work after that, the counts here are behind. Mention this to the user and let them decide.

## Standing rules from the user (keep following them)
- Permission to inspect, create, modify and delete files, config, code and dependencies inside this project folder.
- No security or testing workstreams: no audits, hardening, test suites, QA phases. Fix obvious errors met in normal work, nothing more. Do not keep mentioning security or testing.
- If something needs a restart or refresh, finish all preparation first, then stop and ask the user to do it.
- Use unused ports, and reserve them in order.
- LinkedIn: Edge stable, Default profile, over CDP, human-like pacing; never click Apply/Save/Follow/Dismiss/react/comment/join; a message goes out only when the user presses Send for that one message on the desk, or asks for that one message in so many words (since 2026-12-29; nothing, no schedule and no batch, sends by itself); no notes on invitations; never withdraw invitations automatically; NA/EU/AU only; do not bypass login, authenticator or CAPTCHA steps.
- Posts search and jobs search are off (`config/work.json`). Message wording is deferred until the user asks.
- Facts, not assumptions: every claim needs a source or an "unverified" label.
- Only public company and event names go to external services (Brave, Exa); never private data.
- No git commits unless asked.
- Never put `Date.now()` in dynamic-import URLs; use `codeStamp()` from `src/stamp.js` (the old pattern leaked gigabytes).
- Shell escaping corrupts regexes written through heredocs; use the Edit/Write tools.
