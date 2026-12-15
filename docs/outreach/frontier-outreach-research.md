# Frontier outreach operating systems: research findings

Researched 2026-12-03 via web search and page fetches. Only public company names were used in queries. Labels: **[opened]** = I fetched and read the page; **[search]** = seen only as a search-result snippet; **unverified** = not confirmed at a primary source. Dates are as stated on the page, or "undated" where none was shown.

## 0. Method and honesty notes

- No source found is an independent, controlled study of outbound. Most are vendor blogs. Performance numbers are marked as vendor claims.
- Ramp details come from secondary write-ups (Outbound Kitchen, Civic, Unify), not from Ramp's own engineering blog. I did not find a first-party Ramp post.
- Rippling, Lavender, Artisan, 11x, Amplemarket, Salesloft, Outreach, Apollo (beyond one A/B guide) and 30 Minutes to President's Club (beyond the Gong collaboration) yielded no detailed system write-up in my searches. Not covered, not "ruled out".
- Gong's multi-threading data is about deals after an opportunity exists, not cold outbound. Applying it to cold sequences is an inference.

## 1. The three best-documented, most frontier systems

### System A: Ramp, from "AI SDR" (OATs) to a rep-facing signal workspace plus permissioned agent layer

**What it is.** Ramp built an in-house automated outbound system (OATs, 2021) that produced about 30% of pipeline "for years", shut it down on 2025-12-02, and replaced it with Ramp Revenue (a daily rep workspace) and Growth MCP (a permissioned layer for AI tools over CRM, call and sequencing data). Humans approve outgoing messages.

**Mechanics**
1. Single warehouse data foundation: product, Salesforce, HubSpot, Zendesk, Outreach and ad data in Snowflake, modelled in dbt. [opened, Unify teardown, dated Oct 2026]
2. Tiering: Tier 1 accounts to human SDRs, Tiers 2-3 to automation (the old design); funnels were then merged and reps target more selectively. [opened, Civic 2026-08-18; Outbound Kitchen 2026-08-02]
3. Signal-triggered recommendations: in-person event attendance, offsite intent, webinar registrations, competitor activity, pricing page visits, new hires. Each account shows why it is in the list and the signal source, with a 90-day trend. [opened, Outbound Kitchen; Unify teardown]
4. Human review gate: the tool writes a first email draft; nothing is created until the rep reviews, and the sequence starts only after approval. [opened, Unify teardown]
5. Suppression: Growth MCP scans a rep's book for signals and excludes anyone already in a sequence. [opened, Outbound Kitchen]
6. Volume guardrail: a monthly cap on the share of total addressable market contacted, to avoid saturating the audience. [opened, Outbound Kitchen]
7. Experiment gates: new plays go to a small group first; low-effort tools ship broadly, tools that demand more of reps (e.g. AI copywriter) roll out in phases and must show incremental lift in reply rate and conversion before production; ideas ranked by expected impact, probability of success, effort. [opened, Outbound Kitchen; Civic]
8. Feedback loop: every Growth MCP tool call logs the AI's stated reason; Ramp groups logs to find workflows that work and promotes them into the central product. Leading metrics: positive reply rate first, then demo-booked conversion. [opened, Civic; Unify teardown]

**Evidence vs marketing**
- Evidence (as reported, secondary): OATs about 25% of pipeline in a 2022 case study and about 30% per Gene Lee; reasons for shutdown (commoditisation, buyer fatigue, complex multi-product sale); adoption figures (80%+ of sales workflows on Ramp Revenue by Feb 2026, 90%+ of GTM teams by Jul 2026; 300-400 reps building tools).
- Not evidence of outcome: adoption numbers are not pipeline results. Ramp has not published pipeline figures for the new system. The Civic article is marketing for its own product (Bryn); treat its product claims as unverified.

**Sources**
- https://newsletter.outbound.kitchen/p/why-ramp-shut-down-their-ai-sdr-program (2026-08-02) [opened]
- https://www.civic.com/field-notes/ramp-spent-four-years-rebuilding-outbound (2026-08-18) [opened]
- https://www.unifygtm.com/the-jump/ramp-teardown (dated Oct 2026) [opened]

### System B: Clay's own GTM engineering plus the "AI-native SDR team" pattern (Clay, Notion, Decagon)

**What it is.** Clay (the data/orchestration platform) documents its own plays, and a June 2026 Clay write-up describes how SDR leaders at Notion, Decagon and Clay run signal-led outbound with agents and human review.

**Mechanics**
1. Signal sources are first-party and operational: Notion triages product-usage signals (account additions, database creation, engagement warmth) each morning; Decagon builds its own signal layer via Clay's MCP from Claude (account news, AI hires, leadership changes, competitor mentions). [opened, Clay 2026-06-11]
2. Clay's own plays: job postings scanned by LLM agents for real GTM roles, trial sign-ups scored (trigger: 2+ sign-ups from one company with A/B-grade decision-makers), Gong transcripts and support conversations as personalisation context. [opened, Clay 2026-04-12]
3. One shell sequence, each email personalised with account context, persona-level pain, contextual proof and a persona-specific CTA. [opened, Clay 2026-06-11]
4. Human review: templated copy only to hand-raisers; every other email is human-reviewed before sending. [opened, Clay 2026-06-11]
5. Feedback loop: Decagon keeps a Slack channel for "outbound messaging that works" and feeds winners back into prompts as context; positioning changes from product marketing are pushed into prompts; hallucinated or wrong-signal errors are fixed immediately. [opened]
6. Embedded engineer: a Notion engineer sat with the SDR team for a quarter and built signal logic from listening to calls. [opened]
7. Success metric: outbound dials to meetings to pipeline (Decagon); SDRs measured on pipeline leading to closed-won, not meetings. Clay's leader calls the phone the leading indicator and emails the notes for the call. [opened]
8. Experimentation: stated as "the core operating model, not a one-time build"; no cadence or numbers given. [opened, Clay 2026-04-12]

**Evidence vs marketing.** Both pages are first-party content from the vendor. No conversion rates or A/B results are reported (the June article says so explicitly). Headcount numbers (Notion 5 to 30 BDRs, Decagon 3 to 12, Clay 0 to 16) are reported facts about team size, not results. A July 2026 DevCommX post (search result only) argues Clay's published playbook suits teams new to signals and is too coarse for experienced operators: [search].

**Sources**
- https://clay.com/blog/inside-clays-gtm-engineering-lab (2026-04-12) [opened]
- https://clay.com/blog/ai-sdr-team (2026-06-11) [opened]
- https://www.devcommx.com/blogs/clay-gtm-playbook-operator-adaptation (July 2026) [search only]

### System C: Vercel Lead Agent (research, qualify, draft for human review)

**What it is.** An internal agent that researches and qualifies every inbound lead and drafts a reply for a human; open-source reference template (vercel-labs/lead-agent, per search result). It is inbound, not outbound, but it is the best-documented human-in-the-loop agent design found.

**Mechanics**
1. Built by shadowing: three engineers shadowed a top SDR for about six weeks (from June 2025) and recorded the workflow. [opened, BuildBetter 2026-10-22, secondary]
2. Research step uses deep research over LinkedIn, BuiltWith, the company site, CRM and Slack. [opened, BuildBetter]
3. Qualify, draft reply, route support questions away from sales. [opened]
4. Prompt simplification: first prompt about 125 lines grew to about 1,000, then was rebuilt as 14 rules. [opened, BuildBetter citing Tunguz]
5. QA: a manager reviews output in Slack; a second "watcher" agent checks rule breaches; one SDR stays as agent QA. [opened]
6. Rollout gate: about six weeks of confidence-building before cutting inbound SDRs from 10 to 1 (the other nine moved to outbound). [opened, Tunguz 2025-11-30]
7. Success criterion: lead-to-opportunity conversion held flat versus human SDRs; speed (any-hour response). [opened, Tunguz]
8. Resourcing: one part-time GTM engineer, roughly 25-30% of their time. [opened, Tunguz]

**Evidence vs marketing.** Sources conflict: cost is about $5,000 per year with "32x" return (Vercel's own claim) versus about $1,000 per year (Tunguz) per BuildBetter; headcount outcome described three different ways. All are second-hand summaries of a podcast and press; the exact figures are unverified. No feedback loop or A/B method is documented.

**Sources**
- https://www.tomtunguz.com/vercel-ai-sales-agents-jeanne-grosser/index.md (2025-11-30) [opened]
- https://blog.buildbetter.ai/vercel-internal-ai-agents-explained/ (2026-10-22) [opened]
- https://saastr.com/top-5-learnings-from-vercels-coo-10-sdrs-down-to-1-a-5k-a-year-lead-agent-and-93-of-support-cases-handled-by-ai [search only]

### Also seen, not selected
- Unify (signal, research agent, draft, human approval, send; a "play" = signal trigger + audience filter + enrichment chain + sequence + measurement loop). https://unifygtm.com/explore/outbound-automation-crm-human-loop (updated 2026-11-02) [opened]. Its "+73% replies from signal plays" and customer ROI claims are vendor-reported and unverified. The page itself describes no closed feedback loop.
- Common Room (RoomieAI Activate drafts per-prospect messages, automated or human-reviewed; Prospector ranks accounts). Product pages only [search]; a reported Zoom acquisition (July 2026) is from a third-party newsletter, unverified.

## 2. Topic-by-topic evidence for our components

| Component | Best evidence found | Strength |
|---|---|---|
| Signal timing | Faster is better, funding window shortest. One 12-person team: same-day 18%, 24-48h 9%, 72h+ 4% [search, dev.to]. Another self-reported experiment 18% vs 3-4% batch. Recruiterflow: funding 24-48h, leadership change 2-4 weeks. | Weak: anecdote and vendor; no rigorous decay study found. Test by signal type ourselves. |
| Multi-threading | Gong with 30MPC, 1M+ executive cycles: won $50K-$250K deals involve at least 10 stakeholders; win rate drops about 6% when evaluation starts with an executive; executive around third touchpoint +5%; win champion first. https://www.gong.io/blog/when-and-how-to-multi-thread-when-selling-to-executives (2026-02-13) [opened] | Moderate, but about live deals, not cold outreach. |
| Sequence cadence (LinkedIn) | Expandi, 13.2M requests, 6.7M messages, May 2025-Apr 2026: 3 messages best (9.8% reply) vs 1 (6.3%), 2 (6.8%), 4 (7.9%), 5+ (5.0%); second message highest per-recipient reply (8.8%); morning requests accepted about 32-37% vs 23-24% evening; observational only. https://expandi.io/state-of-linkedin-outreach-h2-2026/ [opened, undated, data to Apr-Jun 2026] | Moderate (large, observational, vendor). |
| Connection note vs none | Belkins/Expandi 2025 data (updated 2026-06-29): no note 27.6% acceptance, 5.3% reply; note 25.3% acceptance, 8.2% reply; note acts as "soft filter". https://belkins.io/blog/linkedin-outreach-study.md [opened]. Expandi H2 2026: connection-note reply about 3.0% vs message reply about 10.4% [search snippet]. | Moderate. Conflicting on whether notes lift replies, consistent that acceptance is similar. |
| Follow-up after acceptance | HeyReach advice: within about 3 hours [search snippet, cxtoday page returned 403, not opened]. Expandi: no inter-step delay benchmark. | Weak. |
| Voice notes | Vendor claims 1.5-3x vs text, VP+ 5-8% vs 2-3% [search, vendors]; requires 1st-degree connection. No independent study found. | Weak / marketing. |
| Reply triage | Positive/referral/objection/unsubscribe classes, each with owner, action and stop rule; ambiguous replies to a human; log originating signal and play on the record; wrong-person and do-not-contact into suppression [search, Instantly, Reply.io, Explorium]. Ramp's OATs ranked replies High/Medium/Low [opened]. | Moderate on design, none on accuracy. |
| Experiments | Unify guide (opened): under about 100 per cell do not run quantitative A/B, pool 3-6 weekly cycles or review qualitatively; 100-400 use Bayesian/sequential on downstream metric; over 400 fixed-horizon; one variable; judge on positive replies or meetings; about 9-point minimum detectable lift at 100 per cell (5% baseline). https://www.unifygtm.com/explore/how-to-ab-test-outbound-small-sample-sizes [opened] | Methodologically sound (standard power maths), vendor-hosted. |
| AI vs human copy | HeyReach/Expandi within-account comparison (118 campaigns, 73 accounts): human-written beat AI on acceptance by about 12%, reply about equal; cross-account AI advantage attributed to selection bias. [opened, Expandi] | Moderate, small sample. |
| Benchmarks | HeyReach 96,051 campaigns, 12 months: median acceptance 20.75%, median reply (replies per conversation started) 22.22% (published 2026-09-17). https://www.heyreach.io/blog/linkedin-outreach-benchmark-report-2026 [opened]. Denominators differ between vendors; do not compare raw. 10.7% of campaigns with accepted connections got zero replies. | Moderate; check denominator. |

## 3. Industry consensus (3 or more independent sources)

1. **A named signal and a reason beat a static list.** Ramp (account shows signal and source), Clay (reps must understand each signal), Unify (signal trigger), Common Room (signal capture), Notion/Decagon (usage and news signals).
2. **Agents research and draft; a human approves or sends.** Ramp (rep approves before sequence), Clay (non-hand-raiser emails human-reviewed), Unify (approval gate), Vercel (manager QA plus watcher), Common Room (optional review).
3. **Short sequences; the post-acceptance message does the work.** Expandi (3 best), Belkins (connection note not what drives replies), SmartReach and Salesrobot (per search snippets: note replies falling, message replies stable). Sources are vendor-origin but use different datasets.
4. **Human operators are embedded with the engineering/ops builder.** Notion (quarter embedded), Vercel (6 weeks shadowing), Ramp (growth engineering spread into GTM org).
5. **Log the reason and route outcomes back.** Ramp (tool logs with reasons, promote winners), Decagon (winning-messaging channel into prompts), reply-triage guides (write signal and play back to the record).
6. **Measure on positive replies or meetings, not raw replies.** Ramp (positive reply rate first), Unify A/B guide, reply-triage guides, Decagon (meetings to pipeline).
7. **Cap volume to protect the audience.** Ramp (monthly TAM contact cap), HeyReach (acceptance falls at high volume), Unify ("volume outbound" criticism).
8. **One variable at a time, pre-set sample, no early peeking.** Apollo, Unify, Instantly, Tomba (search snippets, with Unify page opened).

## 4. Notable disagreements and gaps

- **Connection notes:** Belkins says notes give higher reply but slightly lower acceptance; Expandi data says note replies are small relative to message replies; the user's rule is no notes. No direct controlled evidence either way.
- **Sample size to test:** from about 100 per variant (Instantly 2025) to 1,000-2,000 per variant (Instantly 2026, AISDR) to 400-600 (Unify). Our desk cannot reach any of these per account tier; use Unify's pooled/qualitative route.
- **Cadence length:** 3 messages best on LinkedIn (Expandi) vs 5-12 touches over weeks across email (Martal, secondhand) vs 7 touches over a quarter (a vendor framework). Channel and denominator differ.
- **Signal decay window:** 24-48h (Recruiterflow, anecdotes) vs 2-3 weeks (Indie Hackers commenter). No rigorous data.
- **Full automation vs human gate:** Ramp's OATs auto-sent and plateaued; Vercel automates inbound with sampled QA. Outbound-to-cold buyers is where Ramp reverted to human approval.
- **Executive-first vs champion-first:** Gong data says champion first (exec first -6% win rate); Landbase and others advise 5-10 contacts in big deals; Abmatic says economic buyer last (weak, fragmentary snippet).
- **Gaps with no good evidence:** voice-note effect (only vendor claims), LinkedIn inter-step timing, reply-to-research feedback automation accuracy, event-organiser or PE-specific outbound benchmarks.

## 5. Recommendation (model on System A, Ramp, with Clay's feedback-channel habit)

Model the desk on Ramp's rebuilt design, because it is the only documented system that reverted from automation to a human-approved, signal-with-reason model after measuring a plateau, which matches our rule that a human sends every message.

Mapping:
- **Signal-triggered timing:** each dossier signal carries a date, source and "why now"; the daily queue ranks accounts by fresh signals, with a 90-day trend. Treat timing windows as hypotheses by signal type (unverified decay data).
- **Multi-threading:** champion first, decision-maker later, route-to-right-person on a wrong-person reply (Gong: exec-first hurts). This is an inference from deal data, not cold-outreach data.
- **Cadence:** connection with no note, then at most 3 short messages (Expandi), first within hours of acceptance (HeyReach advice, weak). Suppress anyone already in sequence; cap monthly share of the account list contacted.
- **Voice notes:** an optional manual step after acceptance, tested as an experiment; no reliable evidence.
- **Reply triage:** classes with owner and stop rule; ambiguous replies to the human; wrong-person and do-not-contact into suppression.
- **Experiments:** small cohort first, one variable, positive reply as primary metric; at our volume pool 3-6 weeks or review qualitatively (Unify bands) instead of significance tests.
- **Feedback loop:** log the reason for every draft and outcome; keep a "messaging that worked" file feeding the drafting prompt (Decagon); write reply outcomes back to the dated dossier.
- **AI with human in the loop:** agents research, draft and rank; human approves and sends. Add Vercel's watcher check for rule breaches.

## 6. All URLs actually opened

https://clay.com/blog/inside-clays-gtm-engineering-lab ; https://clay.com/blog/ai-sdr-team ; https://unifygtm.com/explore/outbound-automation-crm-human-loop ; https://www.unifygtm.com/explore/how-to-ab-test-outbound-small-sample-sizes ; https://www.unifygtm.com/the-jump/ramp-teardown ; https://newsletter.outbound.kitchen/p/why-ramp-shut-down-their-ai-sdr-program ; https://www.civic.com/field-notes/ramp-spent-four-years-rebuilding-outbound ; https://www.tomtunguz.com/vercel-ai-sales-agents-jeanne-grosser/index.md ; https://blog.buildbetter.ai/vercel-internal-ai-agents-explained/ ; https://expandi.io/state-of-linkedin-outreach-h2-2026/ ; https://www.heyreach.io/blog/linkedin-outreach-benchmark-report-2026 ; https://belkins.io/blog/linkedin-outreach-study.md ; https://www.gong.io/blog/when-and-how-to-multi-thread-when-selling-to-executives

Fetch failed: https://www.cxtoday.com/marketing-sales-technology/linkedin-outreach-follow-up-first-three-hours/ (HTTP 403).
