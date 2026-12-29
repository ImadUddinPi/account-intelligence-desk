# Outreach desk: follow-up after an accepted invitation

**Since 2026-12-28 the pages, the labels, who is written to and who writes are described in `campaign-system.md`; it stands above this
file. Unchanged and described here: the records, the gate, how conversations are read, and pasting into the chat.**

**Design of 2026-12-24 (replaces what differs below).**

- **Who may be written to** is decided in one place, `src/outreach/gate.js`. First hold that applies: do not contact · a reply not classified yet · a colleague replied · not a confirmed connection · the account waits for the owner · reply check older than 36 hours (follow-ups only) · show window · five messages this round · monthly cap (first message only) · works elsewhere · own network · a colleague comes first.
- **Records** (`data/people.db`): `outreach` (person: stage, step, round, holds), `outreach_channel` (person and channel; also the message waiting in a chat box), `outreach_events` (the log; `source` says how we know: click, detected, inferred, manual, system), `outreach_suppress`, `outreach_referrals`, `conversations`, `conversation_reads`, `conversation_questions`.
- **A round:** first message, follow-up 1 after 4 working days, follow-up 2 after 5 more, closed as "no reply" after 7, back after 90 days. A show window stops the clock; the gap starts again when it ends.
- **Reading conversations** (`src/outreach/talks.js`): the list first. Our pasted text on top means sent. Their message on top means a reply. Our message with nothing pasted is opened: either they replied and the owner answered, or the owner wrote by hand. A name that fits two connections is asked, never guessed. The first read marks everyone the owner already talks to.
- **API:** `POST /api/outreach/act` actions `sent`, `unpaste`, `replied`, `interested`, `meeting`, `client`, `notnow` (until), `ooo` (until), `referral` (name), `wrongperson`, `dnc`, `skip`, `snooze`, `reopen`, `note`, `redraft`, `release` and `keep_paused` (account_key), `away` (until), `referral_done`, `comment_done`; `GET /api/outreach/gate?key=`, `GET /api/outreach/scorecard`, `POST /api/outreach/who`.
- Email is parked by the owner.

## Why

The system finds events companies and their people, and sends ~13 invitations a day without a note. An accepted
invitation that never gets a first message is a wasted invitation. The desk turns acceptances into
conversations, and it is the first stage of the agency's outbound pipeline. Email comes in a later stage and uses the
same contact record.

## Principles

- **A person sends every message.** The desk drafts, you edit, you press Send. Since 2026-12-29 that one press on Today
  or a deal page is enough: the browser of the login that holds the person sends it (`src/outreach/send.js`). No message
  goes out without that press.
- **One record per contact, many channels.** `outreach` holds the contact's stage, and `outreach_events` is an
  append-only log of what happened (drafted, sent, replied, ...), with channel, step and variant. Email later adds
  events with `channel = 'email'`. Nothing else changes.
- **Configuration, not code.** Cadence, the agency's offer, proof points and every template live in
  `config/outreach.json`, which is read fresh on each request.
- **Measured.** Every message records its template and variant, so reply rates per angle and per variant show which
  wording works.

## Best practice applied (sources: Belkins 2026 LinkedIn studies, Kondo, PhantomBuster, Salesflow; vendor data, treat as starting points)

- First message within 24–72 h of acceptance. The desk shows a due time (`cadence.firstWithinHours`, 48).
- Short. Under 300 characters gets more replies, so the drafts are linted for length.
- Opener: the reason for connecting plus one easy question. No pitch, no link.
- 2 follow-ups with growing gaps (4 and 7 business days), then the sequence closes as "no reply".
- One ask per message. The last follow-up offers an easy way out.
- A/B variants are picked least-used first, so they stay balanced, and are compared by reply rate.

## Flow

```
invite-tracker / network-inventory ──► connect_queue.state = accepted (or left_sent = probably accepted)
my_connections ∩ people at target companies ──► existing 1st-degree contacts
                         │  sync() (on every desk load; local, no LinkedIn pages)
                         ▼
outreach: to_message ──(you: Copy & open → Send → "Mark sent")──► waiting (step 1)
   waiting ──follow-up due──► to_message (step 2, 3) ──► … ──► closed: no reply
   any ──► replied ──► meeting ──► client          any ──► not now / skip (closed) / snoozed
```

Stages: `to_message`, `waiting`, `replied`, `meeting`, `client`, `closed` (with a reason). The people status follows:
sent → `contacted`, replied → `replied`, meeting → `meeting`, not now → `not now`.

## Drafting

**Account copy first (2026-12-03).** When the contact's company has written copy in `data/copy/<slug>.json`
(Focus 50; rules in `docs/outreach/copy-playbook.md`, checked by `node scripts/copy-check.js`), the draft comes from it:
a message written for that person, else the account's `dm` / `champion` / `route` sequence for the step. "Other
wording" falls back to the templates below. An account with `hold` shows a blocking check. The whole campaign is at
`/campaign` (and `/campaign.csv`), where each fact shows its source; each account's copy also shows on its brief.

`src/outreach/drafts.js` provides a pluggable drafter (`template` now; an LLM drafter can be added behind the same
`draft(ctx, step)` call).

- Context: first name (cleaned of credentials and emoji), company short name (from the stored company, or from
  "at X" in the headline), role, function, angle group, company type, why we connected.
- Angle groups follow `people-classify.js`:
  - `seller`: sponsorship, commercial;
  - `buyer`: audience, marketing;
  - `both`: portfolio, leadership;
  - `systems`: revops;
  - `route`: everyone else (ask who owns it).
  - At suppliers (agencies, production, tech, services), which don't sell sponsorships, every group except
    `systems` becomes `supplier` (winning new client projects), and `route` becomes `supplier_route`.
- Templates: `templates[group][step]` is a list of variants written as `{first}`-style placeholders. A placeholder
  left without a value fails the lint, so the draft is never shown with a blank.
- Lint: length, ends with a question (opener), no links in the opener, no unfilled placeholder.

## Several logins: the lock and the paste (2026-12-26)

- `gate()` asks the lock between logins before every other hold: `other_login` (another login holds the person, or has an unsettled conversation under the same name) and `contested` (two logins are in conversation with them). Neither can be forced, on the desk or by "Mark sent". A login a contested person wrote to last may still answer.
- `other_stale` is the one hold the owner may pass, by a confirmation that names the login: another login is linked to the person and its conversations were not read within `replyCheckStaleHours`.
- A paste is a work item of the holding login (`src/outreach/paste.js`, priority 10, source `paste`). It follows that login's pause, hold, cooldown and first run. The broker opens the chat, and `src/tasks/fill-chat.js` writes only into that tab, asks the gate once more, and records the paste itself. An item older than an hour is dropped.
- Pages never get a chat address. `list({ login })` answers for the login that looks; `lock` on a row means no buttons.
- When the holder changes, a waiting paste is cancelled and an open one closed; the event `draft_left` shows the reminder to delete the draft until it is answered with `draft_deleted`.

## Page

`/outreach`:

- Tabs: **To message** (first messages and due follow-ups, most overdue first), **Waiting**, **Conversations**,
  **Closed** and **Stats**.
- Each card shows:
  - who they are, the fit and angle, and why we connected;
  - the draft in an editable box with a character count and lint;
  - **Copy & open chat**, **Mark sent**, **Other wording**, **Replied**, **Meeting**, **Client**, **Not now**,
    **Snooze** and a note.
- Keys: `j`/`k` move, `o` copy & open, `s` mark sent, `n` other wording.
- The Operations page shows a count of the messages waiting.

## API

- `GET /api/outreach`: syncs, then returns the contacts with their drafts and the stats.
- `POST /api/outreach/act {key, action, text?, template?, variant?, note?, days?}`
  - Actions: `sent`, `replied`, `meeting`, `client`, `notnow`, `skip`, `snooze`, `reopen`, `note`, `redraft` (with `variant`).
- `GET /api/outreach/count`: the number to message, for the nav badge.
- `POST /api/outreach/fill {key, text?, login?, pass?, ...draft}` queues a paste, or only opens the chat without a text; `GET /api/outreach/paste?id=` waits for its result; `GET /api/outreach/gate?key=` answers without doing anything.
- `POST /api/outreach/overlap {key, action: give | release | different, login?}` settles an overlap between logins.
- Every `GET` takes `?login=`.

## Later stages (same record)

- Email: Clay enrichment, then a sequencer CSV with events of `channel = 'email'`.
- Timing signals from event dates, as a priority boost in the sort.
- An LLM drafter as a second `drafter`, if one is enabled in the config.

## Signal-led desk (2026-12-03; modelled on Ramp's rebuilt outbound, see docs/outreach/frontier-outreach-research.md)

Four parts, all local to the desk; nothing is ever sent by the system.

1. **Why now.** Each card shows the account's freshest dated signal (what happened, how many days ago, where it was read). Within a state, contacts at accounts with a signal in the last 14 days come first, then 45 days, then the rest.
2. **Draft with a reason.** Every draft carries `reason`: where the words came from (written account copy and the fact ids it uses, or the generic template) plus the signal behind the timing. Mark sent stores it in `outreach_events.reason`.
3. **Reply triage.** Replied (interested) · Not now (closed, `revisit_at` = +60 days, flagged "look again", never auto-messaged) · Wrong person (closed; the account's other contacts carry on) · Do not contact (row in `outreach_suppress`, person or whole company; never re-enters the desk, cannot be reopened). Each is logged with `reply_class`.
4. **Suppression and a monthly cap.** The one-conversation-per-account hand-off stays. New: `cadence.monthlyAccountCapPct` (starting guess 40) limits how many Focus accounts get a first message in a calendar month; beyond it, first messages show a "monthly cap" hold.

Not built yet (by decision): one-variable tests, and the "messaging that worked" feedback file; both wait for real logged replies.
