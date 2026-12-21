# Copy playbook: messages to event organisers (Focus 50)

**Changed 2026-12-15: one message per role, no sequence.** Each account has exactly one message each for the decision maker (`dm`), the champion and the influencer (`route`), 300 to 520 characters, built on that account's own signals and gap list, standing alone (no follow-ups; `cadence.followUpBusinessDays` is empty, so a sent contact closes as "no reply" after 7 business days). The old three-step copy is kept in each file as `sequences_v1` and `people_v1`. The three-step table below describes that earlier plan.

Written 2026-12-03 from published outbound research (sources below; most numbers are vendor data on their own users, so they show what goes with more replies, not proof of cause). Each account's copy lives in `data/copy/<slug>.json`, shows on its brief (`/accounts/brief?key=company/<slug>`) and feeds the outreach desk drafts. `node scripts/copy-check.js` checks every file. A person sends every message; nothing is sent by the system.

## What we are and aren't allowed to say
- We are a new agency: **no clients, no case studies, no results.** Never imply any ("organisers we work with", "what's working for others", percentages we achieved).
- What we genuinely have for every account: research on their show, and a **sponsor-gap list** (companies named on public pages as sponsors or exhibitors of their rival events that we couldn't find at theirs). That list is the give-first offer.
- Every fact in a message is in the file's `facts_used` with a source; anything not confirmed on the organiser's own page is marked unverified and listed under "check before sending".

## The sequence (three LinkedIn messages, then stop)
| Step | When | Job | Shape |
| --- | --- | --- | --- |
| 1 | within 48 h of acceptance | Start a conversation | One specific, dated observation about their show + one neutral question about how they do it today. 150–250 characters, no pitch, no link, no meeting ask |
| 2 | +4 business days | Give first | The gap list, concretely: about how many, which rival shows, 2–3 example names. Ask if they want it. Optionally a 20–30 second voice note saying the same, with the text line |
| 3 | +7 business days | New angle + easy out | A different fact (weeks to the show, a missing category, a hiring post, regulation) and a breakup line that makes "no" easy |

Champion (sponsorship, sales, partnerships, marketing) gets the first message at an account; the decision-maker follows after the champion replies or after four quiet business days (outreach desk hand-off rule). Anyone else on the team gets a "who looks after new sponsors and exhibitors?" sequence.

## Rules and why
1. **Hand-written to a short, named list.** YC's Aaron Epstein: 100 targeted emails beat 1,000 untargeted; founders' emails carry weight; scale only after manual works (Startup School talk, via transcript summaries: https://summify.io/discover/how-to-convert-customers-with-cold-emails-startup-school-7Kh_fp). Paul Graham: do sales yourself first (https://paulgraham.com/ds.html). LinkedIn: one-by-one InMails get about 15% more responses than bulk (https://www.linkedin.com/business/talent/blog/talent-strategy/these-inmails-get-best-response-rates).
2. **Open with a researched premise from the best source available.** Becc Holland's order: what they wrote > what they engaged with > how they describe themselves > company news; never schools or hobbies (https://www.persistiq.com/?p=1778; 30MPC x Gong: executives don't care about their alma mater, https://tactics.30mpc.com/hubfs/The%20Ultimate%20Cold%20Email%20Data%20Report-1.pdf). For organisers: their own show announcements, venue moves, new editions, "stands selling fast" posts, open sales roles.
3. **Observation → insight → one question, about 30 words.** Will Allred (Lavender): "saw the sales org grew like crazy this past year. How are you feeling about the team's email reply rates?" (https://lavender.ai/blog/how-to-approach-linkedin-dms).
4. **Very short.** LinkedIn single messages of 151–200 characters had the best reply rate (8.5% vs 6.8% baseline, Expandi H2 2026, https://expandi.io/state-of-linkedin-outreach-h2-2026/); InMails under 400 characters +22%, over 1,200 −11% (LinkedIn); LinkedIn advises 50–75 words (https://business.linkedin.com/sales-solutions/resources/improve-inmail-response-rates/keep-readability-in-mind); email under 100 words (30MPC x Gong), 20–39 words best in Hunter's data (https://hunter.io/blog/cold-email-word-count).
5. **Simple words, short sentences, phone-first.** 3rd–7th grade reading level 1.66x replies; no long sentences 1.57x (Lavender, https://www.lavender.ai/blog/6879935-lavender-best-practices).
6. **About them, in "you" language; don't pitch.** Pitching cuts replies by up to 57% (Gong Labs, 28M+ emails, https://www.gong.io/resources/labs/does-cold-email-even-work-any-more-heres-what-the-data-says/). "It's all about the reader" (Epstein).
7. **A concrete scene, not a label.** "Steal the structure, not the words": "a sponsor pulling out five weeks before the show", not "sales challenges" (30MPC, https://www.30mpc.com/newsletter/3-cold-emails-that-cut-through-the-noise-before-vs-after).
8. **A neutral question that shows a gap ("poke the bear").** Josh Braun: make them think about their current way without leading them (https://joshbraun.com/how-to-poke-the-bear/).
9. **Ask for interest, not a meeting; one question.** The interest CTA is Gong's best cold call to action; a specific-time ask did 15% cold vs 37% once a deal was live (https://www.gong.io/resources/labs/this-surprising-cold-email-cta-will-help-you-book-a-lot-more-meetings/). Zero or one question replies best (Lavender, https://www.lavender.ai/blog/cold-email-tone-tips).
10. **Offer something useful instead of a meeting.** "Data reports or audits: what they get even if they don't buy" (30MPC x Gong). Ours: the sponsor-gap list.
11. **No note on invitations; message 1 does the work.** Our standing rule. (Belkins' 11.5M-request study: no note 27.6% acceptance; https://belkins.io/blog/linkedin-outreach-study.)
12. **Three LinkedIn messages at most.** 3-message campaigns 9.8% replies vs 5.0% for 5+ (Expandi). Voice notes only as touch 2 or 3, 20–30 seconds, with a text line (lemlist, https://www.lemlist.com/blog/linkedin-voice-messages; Cognism, https://www.cognism.com/blog/linkedin-voice-notes).
13. **Follow-ups add something new; end with a breakup.** 1–2 sentence follow-ups do best; breakup wording nearly doubles replies (30MPC x Gong). Avoid "I never heard back" (−14%, Gong, https://www.gong.io/blog/cold-email-stats). Epstein: "Nobody owes you anything here."
14. **Email subject: under four words, lowercase, never blank** (30MPC x Gong); no numbers or buzzwords (Gong).
15. **No decks, no attachments, ask for their view.** Chris Baylis (Sponsorship Collective): proposals only when asked, 50–125 words (https://sponsorshipcollective.com/sponsorship-emails-that-convert/).

## Organiser pains we may reference (each sourced; use as a question, never as a lecture)
- Shows lose 25–35% of exhibitors a year (Map Your Show, Dec 2025, https://blog.mapyourshow.com/blog/reverse-exhibitor-churn).
- "Acquiring new sponsors is their biggest challenge" (Convene survey, 280+ respondents, 2018, https://www.pcma.org/convene-survey-event-sponsorships/); 45% of association organisers struggle to secure sponsorship (2023, https://www.meetingspotlight.com/research/eastside-rooms-survey-reveals-sponsorship-woes-associations).
- 62% of attendees register 8 weeks or less before the event, 21% under 2 weeks (Bear Analytics via PCMA, Nov 2025, https://www.pcma.org/using-ai-registration-data/).
- 72% of exhibitors scaling back show presence, 58% sponsorships; 64% of organisers say exhibitors want more ROI (EVOLIO 2024, https://cdn.asp.events/CLIENT_Lippman__27AF112E_5056_B733_4905CC1658AA5A58/sites/lippman-connects-2023/media/libraries/resources-1/Exhibit-Sales-Data-for-Evaluating-Your-Show-EVOLIO-ESR-Sept-24.pdf).
- UK organisers 31% smaller in 2022 than 2019; sales the second-hardest-hit function (Exhibition News, https://exhibitionnews.uk/talent-drain/).
- Organiser KPIs: attendees 87%, exhibitors 83%, exhibit revenue 78%, sponsorship revenue 76% (EVOLIO); new prospects "need more validation from multiple sources" and teams have limited bandwidth for new relationships (Lippman Connects / mdg, 2024).

## Anti-patterns (checked by `scripts/copy-check.js` where possible)
Pitching straight after acceptance; walls of text; more than one question; meeting times in the first touch; decks or links in message 1; generic praise; saying how we found them; personalisation that "proves a tool ran"; schools and hobbies; "I never heard back"; five or more messages; hype words; claims of clients or results; mentioning tools, scraping or AI.

## Unverified or conflicting (don't rely on them)
"Would it be crazy if" (attributed to Josh Braun; no source page found); voice-note lift claims of 30–40%; the ~30% interest-CTA figure (chart image only); Chris Baylis proposes giving a meeting time, which conflicts with Gong's cold-stage data (we follow Gong at the cold stage).
