# Account Intelligence Desk

![Node](https://img.shields.io/badge/node-%E2%89%A522.5-3c873a) ![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux-0078d4) ![Status](https://img.shields.io/badge/status-in%20daily%20use-2ea44f) ![Licence](https://img.shields.io/badge/licence-proprietary-lightgrey)

**Know an events company better than they expect, before the first message.**

An outbound research and relationship engine for the events industry. It runs on your own computer, drives your own signed-in Edge browser at a human pace, and turns thousands of public signals into one page per target account: who they are, what is happening now, who to reach, in what order, and what to say first. Messages are always written and sent by a person.

```mermaid
flowchart LR
    A[Company discovery<br/>LinkedIn + web] --> B[Account tiers<br/>Focus · Watch · Explore]
    B --> C[Signal lanes<br/>news · site · registry · tech · jobs]
    C --> D[Account brief<br/>dossier · edge facts · pitch angles]
    B --> E[People mapping<br/>champion-first sequencing]
    D --> F[Lookalike prospecting<br/>Clay + model gateway]
    E --> G[Paced invitations<br/>no notes · human timing]
    G --> H[Acceptance tracking]
    H --> I[Today<br/>a person sends every message]
    D --> I
```

## What makes it different

| | |
|---|---|
| **Facts, not assumptions** | Every claim in a dossier carries a source or is labelled *unverified*. Conflicts between sources are shown, not smoothed over. "Unknown" never becomes "no". |
| **One browser, one queue** | A single conductor is the only process that starts browser work. Hold, quiet windows, monthly allowances and cool-downs are all decided in one policy, so nothing can run twice or out of turn. |
| **Behaves like a person** | Random clicks, scrolls and pauses, quiet windows for night, lunch and evening, a daily and weekly cap, and a monthly page allowance that is paced rather than spent in one burst. It never messages, follows, reacts or comments. |
| **Tiers that are earned** | A small **Focus** set gets deep research and most of the invitations, a **Watch** set gets signals, and **Explore** gets a random sample. Accounts move between tiers on evidence and on a human's approval. |
| **An ICP computed from evidence** | For each account the ideal sponsor profile (geography, sector, capacity, event habits) is derived from what we hold about it, and every candidate is scored with its reasons, so a list can be tiered the same way each time. |
| **Edge information** | Public records, technology stack, email set-up, page-change snapshots, advert text and registry filings that most outreach never looks at. |

## What it produces for each account

An **account brief** at `/accounts/brief?key=company/<name>`:

- who they are and who runs sales, with each fact traced to a page;
- the next editions, how many weeks away they are, and the selling window;
- who already buys from them (sponsors, exhibitors, partners) and who sits at rival events but not at theirs;
- pitch angles computed from the facts: *selling window*, *deal value*, *lookalike prospecting* and others, with the reason shown;
- contacts, ranked champion first, with the state of every invitation;
- a written dossier of overlooked, decisive information, and a list of what is still unknown.

## Architecture

```mermaid
flowchart TB
    subgraph Browser[A signed-in browser per LinkedIn login]
        T[One dedicated tab]
    end
    System[conductor.js --system<br/>dashboard :9340 · lanes] --> Conductor
    Bridge[broker.js, one per login<br/>CDP connection + job runner] --> T
    Conductor[conductor.js --login, one per login<br/>timetable · queue · policy] --> Bridge
    Policy[control/policy.js<br/>hold · quiet · budgets · cooldown] --> Conductor
    Web[web-assets.js<br/>own-site reader, headless] --> DB[(SQLite stores)]
    Lanes[Search · Edge · Registry lanes<br/>no browser] --> DB
    Bridge --> DB
    DB --> Brief[Account brief + digest]
    Clay[Clay lane<br/>gtm-workflows] -. lookalike sourcing .-> DB
```

- **Broker** (`src/broker.js`), one per login: holds the CDP connection to that login's browser and runs one task at a time in a dedicated tab.
- **Worker** (`scripts/conductor.js --login`), one per login: the only process that starts work in its browser. It queues batches in turns, plans the day's invitations with the allocator, and resumes after sleep or restart. The system process (`--system`) serves the dashboard, runs the research lanes and restarts a worker that has gone.
- **Several LinkedIn logins** (`src/logins/`): each person is held by one login, so two colleagues never approach the same contact. Overlaps are listed for the owner to settle.
- **Control plane** (`src/control/`): one policy answers "may this kind of work run now, and why not". The dashboard shows the queue and the reason for every wait.
- **Lanes** (`src/accounts/`): collectors for LinkedIn pages, the company's own website, web search, technology and email set-up, page changes, jobs text and company registers.
- **Stores**: SQLite files for companies, people, accounts, research and the control queue.

## The intelligence lanes

| Lane | What it reads | Needs the browser |
|---|---|---|
| LinkedIn pages | About, Posts and Jobs of a company | yes (your Edge) |
| Website | home, events, sponsors, exhibitors, prospectus, prices | no (headless) |
| Web search | news, edition dates, "selling" pages (Brave, Exa) | no |
| Edge facts | tech stack, email authentication, page changes, advert text | no |
| Registers | UK Companies House (officers, owners, charges) | no |
| Deep dossier | ~16 sourced questions per account, then a written synthesis | no |

Only public company and event names are sent to external search services.

## The ICP and tiering engine

`src/accounts/icp.js` derives an ideal sponsor profile from an account's own text and prices, then scores candidates on geography (country named in evidence), sector, capacity (from entry price), event habits and themes. Gates keep it honest: a company with no evidence of presence in the home market waits, however well it fits otherwise. Weights and tiers live in `config/icp.json`. Method and limits: [`docs/research/icp-tiering.md`](docs/research/icp-tiering.md).

## Lookalike prospecting with Clay

A companion project (`gtm-workflows`) drives Clay through the same Edge. A brief is turned into a Clay sourcing search and two AI qualifier columns; rows run either on Clay credits or on a local model gateway (zero Clay credits), and the answers come back into the account brief. Setup and the checked functions: [`docs/ops/clay-lane.md`](docs/ops/clay-lane.md).

## Quick start

Requires Node 22.5 or newer (`node:sqlite`) and a Chromium-based browser signed in to LinkedIn. On Windows that is Microsoft Edge stable with its Default profile, as shown here. On Linux you say which browser: [`docs/LINUX.md`](docs/LINUX.md).

```bash
npm install
# in Edge: edge://inspect/#remote-debugging -> tick "Allow remote debugging for this browser instance"
npm start                      # starts everything; click Allow in Edge   (stop: npm run stop, at logon: npm run autostart:install)
# the pages you work in: http://127.0.0.1:9340/desk/today
```

Search keys (optional) go in `data/secrets.json`, which is git-ignored:

```json
{ "brave": "…", "exa": "…", "companies_house": "…" }
```

Pause or resume everything from the dashboard, or `node scripts/pause.js on|off`. If Edge's debug port differs from the one in `DevToolsActivePort`, list it under `browser.cdpPorts` in `config/settings.json`.

## Repository layout

| Path | What |
|---|---|
| `src/` | broker, browser driver, stores, control plane, account intelligence, dashboard pages |
| `src/accounts/` | pool, tiers, allocator, signal lanes, ICP engine, brief and digest |
| `src/campaigns/` | campaigns, deals, the one status, the message writer and its marks, the overlap with cold email |
| `src/desk/` | the pages: Today, Campaigns, Deals, Companies, Signals |
| `src/control/` | policy, queue, invitation and page allowances |
| `src/logins/` | several LinkedIn logins: state, worker, who holds a person, first run |
| `src/tasks/` | the units of browser work (search, read, accept-check, invite) |
| `scripts/` | conductor, website lane, research runners, one-off tools |
| `config/` | pacing, timetable, allowances, ICP rules, search plans |
| `docs/design/` | design notes and specs for each subsystem |
| `docs/OPERATIONS.md` | the full operating reference |

## Principles

1. **A person sends every message.** The system prepares it, and it goes out only when a person presses Send for that one message. Nothing is ever sent by a schedule or in a batch.
2. **Respect the platform and the people on it.** Human pacing, hard caps, no notes in invitations, nothing withdrawn automatically, authentication and CAPTCHAs are never bypassed.
3. **Show the evidence.** Source or *unverified*; never a guess dressed as a fact.
4. **Spend deliberately.** Credits and allowances are counted, paced and reported before and after.

## Status and limits

Built for one small team's outbound work and used daily. Honest limits: the ICP is country-level and says nothing about a state or a city; web-search evidence can be wrong and is labelled as such; Clay's sourcing returns at most 100 rows per search and over-represents software firms; people searches stop for the month when LinkedIn's commercial-use limit is reached. Automating a LinkedIn account may breach LinkedIn's terms: read them and decide for yourself before running this on an account you care about.

## Docs

[Operations reference](docs/OPERATIONS.md) · [Control plane](docs/design/control-plane.md) · [Account coverage](docs/design/account-coverage.md) · [Account assets](docs/design/account-assets-spec.md) · [Connect strategy](docs/design/connect-strategy-spec.md) · [Outreach desk](docs/design/outreach-desk.md) · [Overlooked intel](docs/research/overlooked-intel.md) · [ICP tiering](docs/research/icp-tiering.md) · [Clay lane](docs/ops/clay-lane.md)
