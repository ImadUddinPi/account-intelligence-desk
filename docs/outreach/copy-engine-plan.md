# Copy engine plan

Status: **phases 0 to 6 built 2026-12-22; stopped at the two points that need the owner:** reading and approving the first
eleven accounts (3.3), and the new Focus order (1.4, decision 10). Results are in section 13.

This is a work order for whoever carries it out (a person or a model) and assumes they have not seen the review that
produced it. Read sections 1 to 4 before changing any file. It covers the outreach copy end to end: the facts a
message rests on, the list it offers, who gets which message, the words themselves, and what happens after a reply.

Rules that apply throughout (from the owner and `CLAUDE.md`):

- A person sends every message. The system drafts and checks; it never sends, never adds a note to an invitation.
- The owner has the last word on wording. Nothing written under this plan may be sent until the owner has approved
  it (item 3.4 makes that a recorded step).
- We are a new agency with no clients, no case studies and no results. Copy never implies any.
- Every fact in a message has a source, or it is not in the message.
- Only public company and event names go to outside services. Named people do not, unless the owner decides
  otherwise (section 12).
- No tests and no security work. No git commits unless asked. Land code under the deploy gate (`data/deploy.hold`),
  as in `docs/design/performance-plan.md` section 3.
- No named people in this file or any tracked file. Per-person notes stay under `data/`.

## 1. What the review measured

Taken on 2026-12-22 from the live data, read-only.

| What | Result |
| --- | --- |
| Messages sent from the desk, ever | **0** |
| People waiting for a first message | 285: 48 confirmed acceptances, 237 "probably accepted" |
| Of the 48 confirmed | 32 at event companies (18 of them at 10 Focus accounts), 16 from the owner's own network |
| How long the 48 have waited | median 23 days; 42 of them more than 14 days. The desk's own target is 48 hours |
| Written copy | 50 accounts, written 2026-12-03, rewritten 2026-12-15 as one message per role: 150 messages |
| Length of those messages | 317 to 500 characters, median 390; none under 250 |
| Accounts with copy that are still Focus | 33 of 50. Another 17 Focus accounts have no copy at all |
| The project's own checker (`scripts/copy-check.js`) | "50 files, 0 bad, 0 warnings" |
| Files that state weeks-to-the-show that are already wrong | 24 of 50 |
| Facts behind the copy marked verified | 34 of 284 (12%) |
| "Check before sending" items still open | 407, about 8 per account |
| Accounts on hold since 3 December awaiting a decision | 5 |
| A clean list that could be sent if someone says yes | none exists for any account |
| Names on the raw rival-sponsor lists | 1,609, straight from an answer engine; the page's noise filter removes 6 |
| Signals dated after the copy was written, at Focus accounts | 132, at 32 accounts. None is used in any message |
| People we hold a fact sheet for | 32; 1 of the 48 confirmed contacts |

### Findings

**C1. The copy has never been used, and the people it was written for have been waiting a month.** There is no reply
data. Every judgement below is therefore about readiness, not performance.

**C2. The checker passes copy that is not safe to send.** It checks shape, length and banned phrases. It does not
check whether a stated fact is verified, whether a countdown is still true, or whether the list a message promises
exists.

**C3. Time is frozen into the text.** Forty-five messages say "about N weeks out". The number was worked out on
15 December and is already wrong in 24 files. It gets more wrong every day a contact waits, and the text is still
offered after the show has passed.

**C4. Most facts are unverified, and some are known to be wrong.** 88% of the facts are marked unverified. One
message tells a managing director "you are hiring two exhibition sales managers" while the same file's notes say
those adverts closed on 20 November.

**C5. The store's "next event" is often not the account's event.** `src/accounts/need.js:77` takes the earliest
future date of any kind. In four of five accounts checked that was not the account's show: another organiser's
event (a "Precast Show" a week before the account's own expo), an awards night, a side event, or a date that is
not the show's at all. That date drives the weeks shown on the campaign page and the timing part of the need score.

**C6. The messages promise a list that is not ready.** 106 of 150 messages say "I have" or "I made" a list, and 95
end with "Reply list" or "Reply yes". Every file's own note says the list is "ready once the noise is removed and
each name is checked". If a contact replied yes today there would be nothing to send. The names quoted in the
messages ("Virgin Active shows at rival wellbeing events") rest on one answer-engine sentence
(`scripts/competitor-sponsors.js`), with no page that shows the name.

**C7. People get the wrong message, or a message at all when they should not.**
- 16 confirmed contacts are the owner's own network, not event companies. The desk drafts event questions for them:
  a gym founder would be asked which is harder to fill, sponsor packages or exhibitor space.
- The message is chosen by job function, not by the role the rest of the system uses. Two decision-makers and four
  influencers would get the champion message; a marketing director would be told "here are 22 companies to go and
  sell stands to"; two delegate-relations managers would get a sponsor list.
- 7 of the 10 Focus accounts with someone waiting have two or more people waiting. At 4 of them, two colleagues
  would receive the identical text.
- Only 4 of the 32 headlines name the account; 2 clearly name another employer. The desk does not look.

**C8. The messages share one skeleton.** Greeting, date and countdown, "I have about N", three to six brand names,
"I could not find them at X", "Want it? Reply list". Each reads acceptably alone. Side by side, or forwarded
between colleagues, they read as produced in bulk, which the playbook itself lists as an anti-pattern
("personalisation that proves a tool ran").

**C9. The copy contradicts the playbook it cites.** The playbook's evidence favours 150 to 200 characters, one
neutral question and no pitch in the first message, and three messages over one. The current copy is 390
characters, opens with the offer, and has no follow-up (`cadence.followUpBusinessDays` is empty). The desk's own lint
flags 17 of the drafts it would show ("end the first message with one easy question") because the lint still
enforces the old rules.

**C10. The research that arrived since is not reaching the copy.** Sponsor names added to or removed from an
account's site, new sales adverts, price changes and new editions have all been recorded since 3 December. The
copy is a fixed file. The one piece of code meant to bring a fresh signal into a draft (`hookOf()` in
`src/outreach/drafts.js:55`) reads `cfg.hooks`, which does not exist in `config/outreach.json`, so it never fires.

**C11. Nothing is known about the person beyond a headline.** No tenure, no "about", no recent post. The copy
cannot say anything only that person would recognise.

**C12. The fallback templates break the playbook's rules and are never checked.** `buyer.3` offers "what is working
for other event teams" (implies clients). `both.2` asks for 15 minutes and claims "a pattern across organisers".
Three "insights" are stated as fact with no source.

**C13. Two things outside the copy decide whether a good message works.** The sending profile said nothing about
events when it was read on 24 November (`docs/research/profile-audit-sending-profile.md`); whether the fixes were
made is not recorded. And the offer is undecided (`docs/offer/offer-options.md`), so there is no agreed answer to
the first question a reply will bring.

## 2. The standard: what a message must pass

"Perfect" is defined here so it can be checked. A message may be shown for sending only when all ten hold.

| # | Test | Checked by |
| --- | --- | --- |
| 1 | **True.** Every fact it states is a claim that was seen at its source, with the words that prove it | machine + owner |
| 2 | **Current.** No claim it uses has expired; any countdown is worked out on the day | machine |
| 3 | **Theirs.** It opens with one thing only this organiser would recognise, from their own page or post | writer + owner |
| 4 | **Deliverable.** Anything it offers exists as a file that can be sent within minutes | machine |
| 5 | **Right person.** They work there; the message fits their role; no colleague has the same text | machine |
| 6 | **Right moment.** Not in the four weeks before their show or the two weeks after it | machine |
| 7 | **Short.** At most 320 characters as sent; 400 is the hard limit. No sentence over 25 words | machine |
| 8 | **One ask, easy to answer,** phrased the way a person would say it. Ends with the question | machine + owner |
| 9 | **Honest about us.** No clients, results, tools or method; nothing that implies a track record | machine |
| 10 | **Approved.** The owner has read and approved this text for this account | recorded |

The length in test 7 is a recommendation from the playbook's own sources (best replies at 151–200 characters; a
drop past 400). An offer with two named examples does not fit in 200, so 320 is the working target. The owner can
change the number in `config/outreach.json`; the checker reads it from there.

### Shape of a first message (recommended; the owner decides)

1. One observation about their show, from their own page or post. No countdown unless it matters.
2. What exists for it: the list, in one clause, with two names from it.
3. One question a busy person can answer with a word.

Left out on purpose: "Reply list" keywords, the word "free", prices, more than two brand names, "here is who to
call", "I could not find" repeated, a greeting line that varies between messages.

Three illustrations of the shape, built only from facts already in the files. **They are not ready to send:** each
fact still has to pass tests 1 and 2.

| Account, role | Now | Shape to aim for |
| --- | --- | --- |
| Mind Body Spirit Festival, champion | 398 characters: date, countdown, "about 30 wellbeing brands to go and sell to", three rival shows, four brands, "Each has the show where it was seen. Want it? Reply list." | "{first}, the 50th at Olympia next May looks like the year to bring in brands that have never taken a stand at MBS. I listed the ones exhibiting at WELLNERGY and the IHCAN Summit that I couldn't see on your list, Les Mills UK and YuLife among them. Shall I send it over?" (about 270) |
| Responsible Packaging Expo, decision-maker | 418 characters: move to Olympia, 84% rebook, "the other 16% plus a bigger hall", regulation, four brands, "I have about 22. Want the list? Reply yes." | "{first}, with RPE moving to Olympia there is more floor to sell than the 84% who rebook will fill. I listed the compliance and reuse firms exhibiting at Packaging Innovations and UKPackaging Expo that I couldn't see at RPE. Ecosurety and Valpak are two. Want me to send it?" (about 275) |
| Canadian Concrete Expo, champion | 392 characters: dates, countdown, three sponsor slots with prices, "about 14 suppliers", four brands, "Some are US firms. Want it? Reply list." | "{first}, I saw the Forming, Shoring & Scaffolding Pavilion is still open to a sponsor for February. I listed suppliers who exhibited at World of Concrete this year and weren't at CCE, Dayton Superior and Bekaert among them. Useful if I send it over?" (about 250) |

## 3. The shape to build

```
research store ──► claims (seen at source, dated, with an expiry) ──┐
signals ─────────► hooks (best opening observation, ranked) ───────┤
rival pages ─────► the list (each name evidenced, checked absent) ──┼──► copy per account
people, roles ───► who gets which message ─────────────────────────┘      (role variants, alternates, delivery note)
                                                                              │
                         one rule set ◄── checker ◄──────────────────────────┤
                                                                              ▼
                 owner approves ──► desk shows it ──► owner sends ──► reply ──► what worked
```

Four things are new: claims with an expiry, a list that really exists, one rule set shared by every checker, and a
recorded approval.

## 4. Order of work

| Phase | What | Why first |
| --- | --- | --- |
| 0 | Stop the wrong drafts | Small, and prevents a bad message going out today |
| 1 | Claims: verify, date, expire | Nothing else can be trusted without it |
| 2 | The list, as a file that can be sent | The copy promises it |
| 3 | Rewrite the copy to the standard, the first ten accounts first | The 18 people at those accounts have waited longest |
| 4 | Signals become hooks; person facts from pages we already open | Keeps copy current after the rewrite |
| 5 | The desk for sending and learning | First replies will arrive during phase 3 |
| 6 | Upkeep and coverage | The Focus list keeps changing |

"The first ten" are the 10 Focus accounts that have a confirmed contact waiting. Do phases 1 to 3 for those ten
before touching the other forty. A list of them is one query: confirmed desk contacts joined to `accounts` where
`tier = 'focus'`.

## 5. Phase 0: stop the wrong drafts

All in `src/outreach/`, loaded fresh by the desk, so these apply as soon as the deploy gate is lifted.

### 0.1 Only event contacts get event copy

`store.js list()` (line 173): read `connect_queue.scope` for each contact. When it is `network`, or the contact has
no company that is in `accounts`, set `draft = null` and `audience = 'network'`. In `src/outreach.html`, show these
under a separate tab ("Own network") and leave them out of the count in the nav badge. They are 16 of the 48
confirmed and 90 of the 237 others.

### 0.2 Check the person works there

`src/accounts/allocator.js` already exports `affiliation(person, account)` (line 53), which reads the headline and
returns `match`, `other` or `unknown`. In `list()`, when it returns `other`, set
`hold = 'their headline names another employer: check before writing'` and do not offer account copy. Show
`unknown` as a small note, not a hold (26 of 32 confirmed contacts are `unknown`; item 4.3 improves that).

### 0.3 Choose the message by role, not by function

`drafts.js seqOf()` (line 99) maps a function group to `dm`, `champion` or `route`. Replace it with a table that
uses the same role the ladder and the allocator use (fit), then the function:

| Fit (from `people-classify.js`) | Function | Message |
| --- | --- | --- |
| Decision-maker | leadership, portfolio, any | `dm` |
| any other | sponsorship, commercial | `champion` |
| any | marketing | `marketing` (new: partner and brand angle; never "sell stands") |
| any | audience | `route`, until a delegate-side message exists |
| any | operations, content, other | `route` |

The first matching row wins, so a decision-maker who also runs sales (a sales director) gets `dm`. Pass `fit` into
`contextOf()`; it is already on the row the desk builds.

### 0.4 One open contact per role per account

`list()` already holds a decision-maker while a champion is unanswered (lines 237–245). Extend it: when two
contacts at one account would get the same message, the better-ranked one is open and the other is held with
"after <first contact> replies, or 7 business days". The order is the ladder's (state, slot, score).

### 0.5 One rule set

The same checks live in three places that disagree: `drafts.js lint()` (line 76), `scripts/copy-check.js`, and a
copy of the lint inside `src/outreach.html` (lines 251–267). Create `src/outreach/rules.js` exporting
`check(text, ctx)` that returns `[{ level, msg }]`, with no Node imports so the page can load it too (serve it at
`/outreach-rules.js` the way `web.js` serves `/nav.js`). All three call it. Limits come from `config/outreach.json`
`lint`. First version: the existing checks, with "ends with a question" kept and "more than one ask" corrected to
fire on two question marks, not three. Phases 1 to 3 add to it.

### 0.6 The fallback templates go through the same checks

`scripts/copy-check.js` also loads `config/outreach.json` and runs every template through `check()`. Fix what it
finds (finding C12): remove the three unsourced `insights` and the step 2 and 3 templates that use them or imply
clients; keep only step 1 questions. Remove the dead `{hook}` handling in `drafts.js` (lines 55–58, 122–127), which
phase 4 replaces.

### Result to confirm

Reload the desk. Expected: 16 confirmed contacts move to "Own network"; no two open contacts at one account show
the same text (4 accounts do today); the 17 lint warnings on written copy are gone or are real.

## 6. Phase 1: claims

### 1.1 A claim, not a "fact used"

In each `data/copy/<slug>.json`, `facts_used` becomes `claims`. One entry:

```json
{
  "id": "c1",
  "kind": "date",
  "says": "Birmingham Business Expo runs on 13 and 14 January 2027",
  "source": "https://example.org/shows",
  "evidence": "13 - 14 January 2027 · NEC Birmingham",
  "seen_at": "2026-12-22",
  "verified_at": "2026-12-22",
  "verified_by": "fetch",
  "expires_on": "2027-01-13"
}
```

- `kind` is one of `date`, `venue`, `count`, `price`, `status` (something that is true for now: "stands still on
  sale", "role advertised"), `name_at_event` (a company seen at a rival show), `quote`, `derived` (arithmetic on
  other claims).
- `source` is the page where a person can see it. Never a path to our own dossier.
- `evidence` is the words on that page.
- `verified_by` is `fetch` (item 1.2 found the evidence on the page) or `owner` (the owner looked and confirmed).
- `expires_on` by kind: `date` and `venue` on the event's start; `status` 14 days after `seen_at`; `price` and
  `count` 60 days; `name_at_event` 180 days; `derived` as its inputs.

Keep `facts_used` readable for old files; the campaign page (`src/outreach/campaign.js:83`) shows `claims` when present.

### 1.2 Verify against the page

New `scripts/verify-copy.js [slug ...]`. For each claim with a `source`: fetch the page (plain `fetch`, with the
Firecrawl fallback `src/accounts/pagechange.js` already uses for pages that need rendering), reduce it to text with
the helpers in that file (`strip`, `lines` and `names`, lines 42–59; they are private today, so move them into a
small shared module, `src/accounts/html-text.js`, and import them in both places), and look for the evidence: the date in any common form, the number,
the name, or the quoted words. Found: set `verified_at`, `verified_by: 'fetch'`, and store the sentence it was found
in as `evidence`. Not found: leave it unverified and write why (`page did not load`, `not on the page`). Claims
whose source is not a web page are listed for the owner.

Do not reuse `scripts/verify-claims.js` for this: it asks an answer engine whether a claim is true, which is the
method that produced the unverified claims in the first place.

Run it for the first ten. Work through what it could not confirm: find the right page, or drop the claim and every
sentence that depends on it. The 407 open "check before sending" notes are the worklist; each one ends as a
verified claim, a dropped claim, or a question for the owner.

### 1.3 No frozen countdowns

Stored text never contains "N weeks". Where a countdown earns its place, the text carries the token `{weeks_out}`.
`drafts.js fill()` replaces it from the account's event date on the day the draft is shown: "about 7 weeks out",
"next week", or nothing when the show is more than 26 weeks away. `rules.js` flags any literal
`\b\d+ weeks? (away|out|to go)\b` in stored text.

### 1.4 The account's own event

Add to each copy file an explicit `event`, chosen by the writer and pointing at a verified claim:

```json
"event": { "name": "Canadian Concrete Expo", "starts_on": "2027-02-10", "ends_on": "2027-02-11", "city": "Toronto", "claim": "c1" }
```

And fix the source of the wrong dates (finding C5). In `src/accounts/need.js`, replace the pick at line 77 with a
function `primaryEdition(company, editions)` that prefers, in order: an edition whose name contains the company's
or event's own name; then one read from the company's own website (`source = 'web'`); and never one whose name
contains another organisation's show, "tickets", "awards" or "early bird". Use the same function in
`src/outreach/campaign.js:43` and `src/accounts/brief.js`. This changes the timing part of the need score for the
accounts where the wrong event was being used, so some ranks will move. Say so in the changelog and show the owner
the before and after ranks of the Focus list.

### 1.5 Expiry and moment in the rules

`rules.js` gains, given the copy file and today's date:

- a `bad` for any used claim that is unverified, or past `expires_on`;
- a `bad` "too close to the show" when `event.starts_on` is within 28 days, and "just after the show" for 14 days
  after `ends_on` (test 6). The desk shows the date the hold lifts. The owner can override per account with
  `"moment_ok": "reason"` in the file;
- a `warn` for any number, price or capitalised name in the text that appears in no used claim and is not the
  account's or the person's own name ("says something no claim covers").

### 1.6 The five holds

List the five accounts on hold, each with its question, for the owner to decide (section 12). Until decided they
stay held.

## 7. Phase 2: the list

### 2.1 Build it

New `scripts/build-gap-list.js <slug>`. Input: `data/dossiers/<slug>.competitors.json` (and the tiers in
`<slug>.icp.json` where it exists). For each candidate name, at most 40 per account:

1. **Seen at the rival.** Fetch the rival event's sponsor or exhibitor page: the citation URLs already stored with
   each rival, then a search for "<rival event> exhibitors" or "sponsors" limited to that event's own site. Find the
   name on the page. Keep the URL and the words around it. No page showing the name: the candidate is dropped.
2. **Not already theirs.** Check the name against the organisations we hold for the account (`orgs` in
   `accounts.db`) and against the account's own sponsor and exhibitor pages (the pages `pagechange.js` already
   snapshots). Found: dropped, and recorded as "already with them".
3. **A real, relevant company.** Drop single common words, people, and the categories each file's notes already
   call poor fits (stand builders, the organiser's own suppliers).

Only public company and event names are sent to the search service, as the rule requires.

Output, under a new `data/assets/`:

- `<slug>.gap.json`: every candidate with its verdict and evidence.
- `<slug>.gap.md`: the thing to send. A title, one line on how it was made ("Taken from the public sponsor and
  exhibitor pages of A, B and C, linked below, and checked against your <year> list on <date>. Some may have signed
  since."), then a table: company, seen at (event and year), source link, what they sell.
- `<slug>.gap.csv`: the same rows.

### 2.2 The copy can only promise what was built

Each copy file's `asset` becomes `{ "file": "data/assets/<slug>.gap.md", "n": 27, "built_at": "...", "top": [...] }`,
written by the script. `top` is the names seen at two or more rival shows first. Rules:

- a `bad` when a message offers a list and `asset.file` does not exist or `n` is under 8;
- a `bad` when a company named in a message is not in `asset.top`;
- "about N" in text is the token `{n_list}`, filled from `asset.n` rounded down to the nearest five.

Where a list comes out under 8 names, the account's message cannot offer one. Write it around its best hook
instead (phase 4), or hold the account.

### 2.3 What to send when they say yes

Each copy file gains `delivery`: two or three sentences to send with the list, ending in one question that starts
a conversation about their selling, not about us. It is written and approved with the rest of the account's copy,
so a yes can be answered in minutes. The desk shows it, with the path of the file, when a contact is marked
"Replied".

## 8. Phase 3: rewrite the copy

### 3.1 The file

`data/copy/<slug>.json`, version 3. The current content moves under `v2` (as `sequences_v1` was kept before).

```json
{
  "version": 3,
  "company_key": "company/…", "name": "…",
  "event": { … },
  "claims": [ … ],
  "asset": { … },
  "messages": {
    "dm":        [ { "id": "dm-a", "text": "…", "uses": ["c1", "c4"] }, { "id": "dm-b", "text": "…", "uses": ["c2", "c4"] } ],
    "champion":  [ { "id": "ch-a", … }, { "id": "ch-b", … } ],
    "marketing": [ { "id": "mk-a", … } ],
    "route":     [ { "id": "rt-a", … } ]
  },
  "follow_up": { "text": "…", "uses": [ … ] },
  "delivery":  { "text": "…", "uses": [ … ] },
  "people":    [ { "person_key": "in/…", "text": "…", "uses": [ … ] } ],
  "approved":  { "by": null, "at": null, "ids": [] },
  "hold": null
}
```

- Each role has two alternates that open with **different observations**, so two colleagues never read the same
  message. `dm` and `champion` need two; `marketing` and `route` need one.
- `follow_up` is written only if the owner restores a follow-up (section 12).
- `drafts.js fromCopy()` (line 103) reads `messages` when `version` is 3: a line in `people` for this person first;
  otherwise the role's alternates, the first for the first open contact in that role and the second for the next.
  "Other wording" on the desk cycles the account's alternates before falling back to templates.

### 3.2 How each account is written

For one account, in this order:

1. **The pack.** Extend `scripts/dev/account-pack.js` into `scripts/copy-pack.js <slug>`: verified claims only, the
   event, the ranked hooks (phase 4; until then the signals with their dates and sources), the list summary and its
   top names, and the people on the desk for this account with role, fit, affiliation and headline. Nothing
   unverified appears in the pack, so nothing unverified can be written from it.
2. **Pick the observation.** One per alternate. Preference: something they wrote or changed themselves (a post, a
   page change, an advert), then a fact about this edition (new venue, anniversary, first edition, a named pavilion
   or tier), then timing. Never a generic industry statistic as the opener.
3. **Write to the shape in section 2.** Read it aloud. If a sentence would sound odd said to the person across a
   table, rewrite it.
4. **Check.** `node scripts/copy-check.js <slug>` must show no `bad` and no `warn`.
5. **Record what the owner must decide** for this account in a short `notes` list in the file: anything about tone,
   a relationship to be careful with, a claim only the owner can confirm.

Voice, for every message: plain words; second person; British spelling for UK and Irish accounts, American for US
ones; no exclamation marks, dashes or emoji; one greeting style across all messages (the owner picks it once).

### 3.3 The first ten, then the rest

Write the first ten accounts and stop. The owner reads them together, approves or edits, and the first messages go
out. What the owner changes is the best guide to the other accounts: record the changes in
`docs/outreach/what-worked.md` (item 5.3) before writing more. Then the remaining Focus accounts, those with
contacts waiting first.

The 17 accounts with copy that are no longer Focus keep their `v2` copy and are not rewritten unless they return.
The 17 Focus accounts with no copy join the queue (item 6.1).

### 3.4 Approval is recorded

`approved.ids` lists the message ids the owner approved, with who and when. `rules.js` returns a `bad` "not
approved yet" for any message whose id is not listed, or whose text changed after `approved.at`. The desk gets one
button per draft, "Approve this wording", which writes the id (new `POST /api/outreach/approve`). Editing a draft in
the desk before sending does not need re-approval: the owner is the one editing.

### 3.5 Fallback templates

For event contacts at accounts with no written copy (Watch accounts, mostly): one honest question per role, checked
by the same rules, and nothing else. No offer, because no list was built for them. A Watch account that gets a
confirmed contact joins the copy queue.

### 3.6 Bring the playbook into line

`docs/outreach/copy-playbook.md` currently describes three designs at once. Rewrite its top section to state the
current one: the standard in section 2 of this plan, the file version, and the cadence the owner chose. Keep the
sources and the pains list. `src/outreach/campaign.js:119` still says "Three short LinkedIn messages per role";
make it describe what is there.

## 9. Phase 4: signals become hooks, and person facts

### 4.1 A hook ranker

New `src/outreach/hooks.js`, exporting `hooksFor(companyKey)`: up to three candidate opening observations, best
first, each `{ kind, says, source, evidence, at, expires_on }`. Candidates come from the research store:

| Source | Hook | Strength |
| --- | --- | --- |
| `change.sponsor_added`, `change.sponsor_removed` | a named sponsor appeared on, or left, their page | highest: specific, dated, theirs |
| `hiring.sponsorship`, `hiring.commercial` with advert text | they are recruiting for the job we help with | high, for 30 days |
| `event.launch`, a new city or venue | a first edition or a move: no rebook base | high |
| `change.pricing`, `prospectus_urls`, `prices` | packages published or changed | medium |
| `urgency.inventory_left`, `urgency.extended_deadline`, `momentum.sold_out` with a date | what is selling and what is not | medium, for 14 days |
| `registry.new_owner`, `registry.officer_change` | who decides has changed | medium; decision-makers only |
| the event date | the selling window | low: everyone can see it |

Leave out `urgency.delegates` and undated `urgency.selling`: they are the "register now" and "become a sponsor"
lines every event site carries (284 and 108 of the 681 signals).

A hook becomes a claim when the writer uses it, and is verified the same way.

### 4.2 Copy that knows when it is out of date

In `src/control/lanes.js`, once a day: for each account with approved copy, compute `hooksFor()`. When the best
hook is newer than `written_at` and stronger than the one the copy opens with, or when a claim the copy uses has
expired, add the account to a "copy to refresh" list (kept in the control `kv`, shown on the campaign page and in
the morning digest). The system never rewrites approved copy by itself.

### 4.3 Person facts from pages the system already opens

The invitation task is already on the person's profile (`src/tasks/connect-people.js sendOne()`, line 97; the top
card is read at line 114),
and the acceptance check opens profiles too. While there, and without one extra click, scroll or page view, read
three things from the page text: the first lines of the About section, the first Experience entry (title,
employer, dates), and the most recent activity line if it is on the page. Store them in a new table in `people.db`:

```sql
CREATE TABLE IF NOT EXISTS person_notes (person_key TEXT, k TEXT, v TEXT, seen_at TEXT, PRIMARY KEY (person_key, k));
```

Uses: the Experience employer settles `affiliation` (item 0.2) for the 26 of 32 whose headline says nothing; the
start date and the recent line give the writer something only that person would recognise. A line written for a
person goes in `people` in the copy file, is a claim like any other, and is used only when it is professional,
recent and about their work.

This reads nothing the task does not already load, and changes nothing the task does on LinkedIn.

## 10. Phase 5: the desk, for sending and for learning

### 5.1 The card shows why it can be trusted

Under each draft: the claims it uses, each with its source link, when it was verified and when it expires; the
list ("27 names, built 22 Dec", linked); the role and affiliation checks. A claim the machine could not verify gets
a "I checked this" button that records `verified_by: 'owner'` (new `POST /api/outreach/claim`).

### 5.2 Order of the backlog

Confirmed contacts at Focus accounts first, longest-waiting first; then confirmed contacts at other event
companies; "probably accepted" contacts stay collapsed until the acceptance check confirms them. A person who
accepted a month ago gets the same message as one who accepted yesterday: nothing in the copy refers to the
invitation.

### 5.3 What was sent, what was changed, what came back

The desk already stores the text sent and whether the owner edited it (`src/outreach.html:324-326`). Add:

- at "Mark sent": the message id, the hook kind, and the claims used, in `outreach_events.reason` as JSON;
- at "Replied": an optional box for the reply's words, stored locally with the event;
- `scripts/outreach-report.js`: a section "Your edits" listing, for edited messages, the draft and what was sent;
- `docs/outreach/what-worked.md`: kept by hand after each weekly read of the report. Three short lists: openings
  that got a reply, wording the owner keeps removing, replies worth learning from. The writer reads this file
  before writing any account (step 3.2).

At this volume no wording test will reach a significant result (the research in
`docs/outreach/frontier-outreach-research.md` puts the floor near 100 sends per version). Read replies one by one
instead, and change one thing at a time.

### 5.4 Replies

Add `docs/outreach/reply-playbook.md`, drafted for the owner's approval: for each kind of reply the desk already
records (interested, not now, wrong person, do not contact) and the two it will certainly get ("who are you?" and
"what does it cost?"), what to send and what happens next. The last one needs the offer (section 12).

## 11. Phase 6: upkeep

- **6.1 The queue.** The campaign page lists, in order: Focus accounts with a confirmed contact and no approved
  copy; accounts whose copy needs a refresh (4.2); Focus accounts with no copy. That is the writer's worklist.
- **6.2 The checker as the gate.** `package.json`: `"copy:check": "node scripts/copy-check.js"`. It prints one line
  per account: pass, or what fails. The campaign page shows the same verdict per account.
- **6.3 After the show.** When an account's `event.ends_on` passes, its copy is marked for rewrite for the next
  edition and its messages stay held until that is done.

## 12. Decisions for the owner

1. **One message, or a follow-up.** The playbook's own source reports 9.8% replies for three-message sequences
   against 6.3% for one. Recommended: one follow-up, five business days later, that gives three names from the list
   with where each was seen and asks nothing. It is a config change (`cadence.followUpBusinessDays: [5]`) plus one
   `follow_up` text per account.
2. **The shape and length in section 2,** including dropping "Reply list", "free" and prices from first messages.
3. **Greeting:** "Hi Name," or "Name," everywhere.
4. **The sending profile.** Were the fixes in `docs/research/profile-audit-sending-profile.md` made? If so, one
   read of the profile with the existing audit task records the new state. If not, they come before the first send:
   the profile is the first thing a recipient opens.
5. **The offer.** A reply will ask what this costs. `docs/offer/offer-options.md` leans to a price per qualified
   meeting; it is still undecided.
6. **The five accounts on hold** (run by a large organiser; possibly not running; three that supply events and do
   not organise them): keep, drop, or move out of Focus.
7. **The 16 confirmed contacts from your own network:** leave them off this desk, as item 0.1 does?
8. **Named people and outside services.** `scripts/person-facts.js` sent named contacts to a search service for 32
   people in November. The standing rule says company and event names only. This plan does not extend that script.
   Say if it should be retired, or allowed for named commercial contacts.
9. **Who verifies.** The machine confirms what it can find on a page. The rest needs a person to look. Is that the
   owner at the desk (item 5.1), or should unverifiable claims simply be dropped?
10. **The need score will move** for accounts whose "next event" was wrong (item 1.4). Review the new Focus order
    before it takes effect.

## 13. Results (fill in as each phase lands)

| Figure | Before (2026-12-22) | After phase 0 | After phase 3, first eleven | Later |
| --- | --- | --- | --- | --- |
| Confirmed event contacts waiting, median days | 23 | 25 | 25 (nothing sent yet) | |
| Contacts who would get copy written for another audience | 16 | 0 | 0 | |
| Focus accounts where two waiting colleagues would get identical text | 4 | 0 | 0 | |
| Claims verified at source, first eleven accounts | not counted per account; 12% overall | | 100 of 100 | |
| Messages with a frozen countdown | 45 | 45, blocked | 0 in the new copy; older files stay blocked | |
| Accounts with a list that can be sent | 0 | 0 | 8 (23 to 40 companies each) | |
| Median characters, first messages | 390 | 390 | 195 (longest 279) | |
| Messages approved by the owner | 0 | 0 | 0 of 80, waiting | |
| Messages sent / replies / positive replies | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | |

**What differs from the plan**
- Eleven accounts were written, not ten. Two of them (shows in Lagos and Malaysia) are on hold: outside NA/EU/AU.
- Three accounts have no list (a summit with no comparable public sponsor list, an agency, and one of the two on hold).
  Their messages ask a question and offer nothing.
- Lists are built from pages chosen by hand per account, not from the stored rival research, whose links were mostly
  list-seller sites. The choice of pages is in `data/assets/<slug>.sources.json`.
- "event.launch" hooks rank low, not high: most stored lines with "inaugural" or "first edition" are about something else.
- Reading a profile for the current job (4.3) has been checked on sample text only. It first runs on a real profile with
  the next invitation or acceptance check.

**Focus order with the corrected event dates** (`config/accounts.json` `timing.ownShowOnly`, still off)

| Account | Rank now | Rank after | Score | Reason |
| --- | --- | --- | --- | --- |
| P World | 33 | 21 | 46 to 49 | its own show is June 2027 |
| COGES EVENTS | 22 | 36 | 48 to 44 | no dated show of its own found |
| fairtrade Messe | 37 | 51 | 44 to 40 | no dated show of its own found |
| Parcel+Post Expo | 44 | 58 | 42 to 38 | no dated show of its own found |
| Automotive Packaging Summit | 57 | 75 | 39 to 36 | its own show is October 2027 |

No other score changes. By a dry run, one account would leave Focus because of the switch (Automotive Packaging Summit) and
ChangeNOW would come in.
