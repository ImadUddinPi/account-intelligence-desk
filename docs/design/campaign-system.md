# Campaign system: the agreed design

Agreed in three question rounds on 2026-12-28 and confirmed by the owner the same day. Built on the branch `campaign-system`.
LinkedIn only; cold email runs in a separate project and is only checked for overlap.

## The problem
The same person appears on several pages with different buttons. Five status lists can disagree. There is no real campaign,
only a list of 50 companies. Accepted people wait without a message, and far more messages are written than are needed.

## The idea in one paragraph
A **campaign** picks companies. For each company we approach **one person at a time**, the most important first. **Today** shows
what needs the owner. A positive reply opens a **deal page**, where the deep work happens. Every company has **one status**.

## Campaign
- Holds: who it is for, one audience, one offer, the message steps, the login that sends, and its own results.
- A company is in one active campaign at a time. The Focus 50 is the first campaign.
- Companies outside the Focus 50 belong to a second campaign, Wider market, so every invitation has a campaign.
- The message steps are approved once, at the start. After that, pressing Send is the approval of each message.

## Who we approach
1. The decision-maker first, then the next most senior commercial person. A junior sponsorship seller only when nobody senior can
   be reached.
2. One open invitation or conversation per company.
3. The next person's turn comes after 14 days without an acceptance, or 7 days after the last follow-up without an answer.
4. After three people without an answer the company rests for 90 days.
5. If somebody at the company has already accepted, that person is the contact now.

## Messages
- Written the same working day a person accepts, for that person only. The 103 finished messages stay as reference.
- The house style is one private file, `data/message-style.md`: who we are, the owner's own messages as the voice, what the reader's day is
  like, one job per message, examples and the marks. `data/message-anchors.md` holds real messages and what became of them, and
  `data/ready-answers.md` what we say to common questions. Change a file and the next message changes.
- **First message, two kinds** (changed 2026-12-28): half only ask about something new at the show, half say why now, name two companies and
  offer the list. The writer keeps them even and Campaigns counts who answered and who wanted the list. Read it at 30 people each: if one
  brings at least 10 points more people who want the list, it gets four out of five first messages from then on. Before that neither our own numbers (2 answers from 5 questions, 0 from 4 offers) nor a simulated reader (which preferred the offers) decide it.
- **What is new at the show** is looked up before a message is written, once in two weeks per company, and found again on its page.
- Follow-up after 3 working days: one new thing in under 200 characters. The offer, if they have not had it; a question or a company with a
  reason if they have. A last note 7 days later asks for nothing.
- A running talk has its own kinds: answer, send the list, ask about it, offer the next step, nudge after 3 quiet working days, start again.
- **Three drafts on three reasons** are written and marked side by side. The best is shown, the others that would do are one click away.
- A part that comes from our own system because it is clearly better is marked, so the owner can see it.
- The pattern changes only when our own replies show something better.

### The check before the owner sees a message
1. **Must pass:** true, sourced, up to date, right person, right moment, no invented clients or results.
2. **Score out of 100:** specific to them, one idea, easy question, plain words, sounds human, different from what a colleague got.

A second AI that did not write the message scores it and quotes the words behind every lost point. Under 80 it is rewritten first.
The score is a judgement until enough real replies show whether it predicts anything. On 2026-12-28 it did not: it says how well a message
keeps to the guide. The marker is shown our own first messages and what they brought, so it can learn as they grow in number.
A message that passed is not replaced by a rewrite that did not.

## The free sample
What we promise is companies *with a reason to say yes now*, so a bare list of names is not enough. `src/campaigns/sample.js` builds it:
1. With a list from comparable shows: the first 24 companies are looked up one by one. Without one: companies are searched for in seven corners
   that fit the show.
2. Every reason has a page and a date the page itself shows (`src/accounts/page-date.js`: its code, its address, or a date next to the words).
   A program looks for the exact words; then a second reader compares our sentence with the page, puts it right or throws it out. A date from
   a search result is not proof. An audit on 2026-12-28 found that 19 of 54 months had not been proven before this rule.
3. The five to start with get why now, the job title that usually decides, and the first line we would send. No two of the five ask
   the same thing. The five are compared with their pages once more, and a line that still goes beyond its page is left out.
4. The deal page shows it, builds it for any show, and saves a spreadsheet to send.

It is built before it is asked for: one per run, open deals first, then running talks, then people about to get a follow-up. After 45 days
the reasons are stale and it is built again. "I couldn't see them on your page" is only said when names could be read on their page.

## One status per company
Not started, Invited, Accepted, Messaged, Replied, Deal. It ends as Won, Lost, Later or Do not contact.
The system sets it from what happened. Only the outcome of a deal is set by hand.

## Reply labels
The system suggests one and the owner confirms with a click.

| Label | What happens |
| --- | --- |
| Interested | The deal page opens and the campaign stops for that company |
| Question | Stays in Today until answered |
| Not now | Later, with a date (60 days if they gave none) |
| Wrong person | Moves to the person they name, or the next one |
| Away | Waits until two working days after their return |
| Not interested | Lost; only the owner can reopen it |
| Do not contact | That person never again; the company only if the owner reopens it |

## Deal page
- One per company. Opens on Interested, or with one click on any other reply.
- Holds the conversation, the research with sources on hover, the lists sent, notes, and the next step with a date.
- Steps: Talking, List sent, Offer made. Ends Won, Lost or Later. Later returns the company to a campaign on its date.
- Fees and percentages are agreed by the owner by hand and are never suggested.

## Screens
| Page | What it is for |
| --- | --- |
| Today | Replies, first messages, follow-ups due, deal steps due, and Decide |
| Chats | Every LinkedIn chat, on the desk or not, with the answer under it ([chats.md](chats.md)) |
| Campaigns | Audience, offer, steps and results |
| Deals | Companies in real conversation |
| Companies | Replaces Accounts, Companies and People |
| Signals | News, posts and jobs |
| System | Logins, limits and logs |

- **Order in Today:** replies, first messages, follow-ups, deal steps, Decide. Each row shows which login sends it.
- **Decide:** one click each, with a recommendation. Set aside after 5 working days, and still findable.
- **Hover:** every fact, score and status shows its source, date and link.
- **Results:** plain counts (invited, accepted, messaged, replied, deals, won). No percentages under 100 people messaged.

## Overlap with cold email
- Every company shows whether email also targets it, and one list shows all overlaps.
- Whoever contacted a company first keeps it. If nobody has, LinkedIn takes the Focus companies and email takes the rest.
- Read each morning from the email project's own files, because its sending tool gives no access to other software on the present plan. It knows
  only what those files record.
- We write a skip list its upload script can use. We never change the email project ourselves.

## Morning preparation
Each working day at 08:00 this laptop starts Claude to write and score messages, suggest reply labels and refresh the overlap list.
If the laptop is off, it runs when it next starts. Through the day it runs again, at most once an hour, when somebody new accepted or
answered, so that their message is ready the same day. Nothing is sent.

## Limits
- Invitations: unchanged, 90 in 7 days. They spread over more companies, since each gets one at a time.
- Messages: at most 12 first messages and follow-ups a day, unchanged. Replies are never limited.
- **Removed:** the monthly limit of 20 newly opened Focus companies. It would hold back people who have already accepted.

## Goal
3 to 4 paying clients. If 30 people are messaged and fewer than 3 reply, the first message changes. If 10 lists are sent and
nobody wants to talk, the list changes.

## Not now
- Earned independence (approve everything, then samples, then alone): a long-term plan.
- The second login stays off until the owner plans its work.
- Finding new companies: the next limit. A decision-maker is known at 287 companies today.

## Building order
1. One person at a time, decision-maker first, and no more advance writing.
2. Campaigns, the one status and deals underneath, with all history moved over.
3. Today, the reply labels and Decide.
4. The message writer and the score.
5. The other five pages.
6. The overlap check, then the morning preparation.
7. The owner tries it with real data, then one switch. The old pages go a week later.

Steps 2 to 6 are built beside the current pages, so the work due from 30 December carries on as it is.
