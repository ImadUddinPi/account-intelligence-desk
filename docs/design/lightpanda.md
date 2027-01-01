# Moving LinkedIn work to Lightpanda

Proposal of 2027-01-01, built and switched on the next day at the owner's word. Going back: put the former `browser` entry back in `data/logins.json` (copy in `data/backups/logins.before-lightpanda.json`) and sign that browser in.

## Where it stands, 2027-01-02

| Stage | State |
|---|---|
| 0. Lasting | cut short at the owner's word: the 48 hours were not waited for |
| 1. Reading, compared | passed for the chat list (same chats as the records), connections, sent invitations, two profiles, one small company's people. Person posts, company search and post search not tried |
| 2. Reading, live | switched on; days of running not yet seen |
| 3. Invitations | dry runs found More, then Invite with the right name, 3 of 3. No real invitation seen yet |
| 4. Send | not tried. It goes only on the owner's press |

What had to be made up for (`src/lightpanda.js`): a list that scrolls elsewhere is scrolled by script; a click whose point is not on the element is given to the element itself; an icon-only "More" has no size and is taken only beside the person's own Follow or Message button. Stylesheets are loaded, without them a list shows only its first rows. The sign-in page is the exception: with them its fields cannot be used.

## What was measured (Lightpanda 1.0.11)

| Finding | How it was seen |
|---|---|
| Cookies copied from another browser get the session ended, there as well | twice, after requests from Lightpanda |
| A sign-in of its own works, and survives a restart through `--cookie-jar` | once: feed, then the chat list; again after a restart |
| The chat list is read by the existing row reader, but only 10 rows have content; the rest stay placeholders and the wheel loads none | own session, stylesheets not loaded |
| With `--load-resources stylesheet` the sign-in fields have no size and take no focus | sign-in page |
| With stylesheets, copied cookies: the chat list had other class names and no rows | one job. Which of the two caused it is not known |
| Broker, relay and a job run through to reading the page | that same job |
| It names itself (`Lightpanda/1.0`) and fetches no images | request headers on a local server |
| `Page.setWebLifecycleState` is missing | local probe. The broker already ignores the error |
| `/json/version` answers, so the present endpoint lookup finds it | local |

One sign-in and three page loads are not a record of stability. That LinkedIn keeps accepting this client is **unverified**.

## Not known yet

- How long the session lasts, and whether it lasts under a day's normal number of pages.
- Whether scrolling loads more rows. Without stylesheets it cannot tell which box scrolls.
- Whether mouse clicks land where `src/human.js` aims, on signed-in pages.
- Whether Connect, the invitation dialog and Send work.
- Memory use of one server held for a day.

## Memory, as estimates

| What | About |
|---|---|
| Lightpanda, one signed-in chat list page, peak | 390 MB |
| Brave headless, blank tab | 220 MB |
| Brave headless, plus a signed-out LinkedIn page | 460 MB |

The pages are not the same, so this is rough. With Brave open anyway for the desk, one LinkedIn tab adds something like 250 to 450 MB (signed in: unverified), so **Lightpanda is not expected to save memory here**.

## Rules for the design

1. One session belongs to one client. Cookies are never copied between browsers for LinkedIn. `brave-agent sync-lightpanda` copies all of Brave's cookies, so the system keeps its session in its own file, which the sync never writes.
2. Lightpanda says who it is. No changed user agent, no proxy that rewrites requests.
3. A sign-out, code or check stops the login. No automatic sign-in and no automatic switch to the other browser.
4. An action counts only when the page shows it happened (an invitation as pending, a message in the thread). Otherwise it is recorded as unconfirmed, never as sent.
5. One login, one browser at a time.

## Changes in the code

| Where | Change |
|---|---|
| `data/logins.json` | `"browser": { "attach": "lightpanda", "program": "/usr/bin/lightpanda", "port": 9342, "jar": "~/.local/share/linkedin-desk/L1.json" }` |
| `src/logins.js` | accept that form; the jar takes the place of `userDataDir` |
| `src/cdp-endpoint.js` | ask the named port; there is no `DevToolsActivePort` |
| `src/logins/worker.js` | start and watch `lightpanda serve --cookie <jar> --cookie-jar <jar>`; "running" is the port answering, not `SingletonLock` |
| `src/broker.js` | hold one browser context for its lifetime and close it on exit and now and then, since the jar is written only then |
| sign-in | `scripts/sign-in.js`, run by hand: asks for the password, and for a code if LinkedIn wants one. A picture check cannot be shown: that login goes back to Brave |
| jobs | only where a stage shows a need: scroll by script where the wheel finds nothing to scroll; click by event where an element has no size |

Pacing, limits, counters, queue and the desk stay as they are. They do not depend on the browser. Brave keeps showing the desk.

## Stages

Stage 0 runs as `scripts/dev/lightpanda-soak.mjs`, from a user timer at five daytime hours. It stops itself at a sign-out.

Each stage passes before the next starts. Any sign-out or check ends the trial, and `data/logins.json` goes back to Brave.

| Stage | What runs on Lightpanda | Passes when |
|---|---|---|
| 0. Lasting | one read of the chat list every 3 hours, system otherwise on hold | still signed in after 48 hours |
| 1. Reading, compared | each read task once, on a copy of the data | rows and fields match Brave's last reading of the same pages, scrolling included |
| 2. Reading, live | chats, accepted invitations, profiles, people searches, at today's limits | 3 days, no sign-out, no task reading empty |
| 3. Invitations | 3 a day, then the normal plan | each one shows as pending on LinkedIn's own sent list |
| 4. Send | one message the owner presses, without a file, then with one | it is in the thread, once |

## Recommendation

Go stage by stage, with Brave kept ready. The gain is a system that needs no browser window of its own; a memory saving is not expected. The cost is a client LinkedIn can tell apart at a glance, on an account that matters, and pages that may differ from what the tasks were written against. Stage 0 costs little and answers the largest question first.

Not proposed: reading in one browser and acting in the other. It would keep two sessions of one account working side by side, which is one more thing for LinkedIn to notice and for the counters to miss.
