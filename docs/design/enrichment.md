# Enriching a list

On a deal page the line of the list to send has a button **Enrich** (key `e`). It opens a panel where the owner says for which companies, what to get, how deep to go and from where. The work runs in a process of its own (`scripts/enrich.js`); the list fills while it is looked at.

| Part | File |
| --- | --- |
| The choices, what a row still lacks, the estimate (shared by page and engine) | `src/desk/wants.js` |
| The panel, the progress line, what a row shows | `src/desk/enrich.js` |
| The order of the work, progress, stop, take back | `src/enrich/run.js` |
| People: what is asked, points in code, the choice | `src/enrich/people.js` |
| Websites, own questions, fit, first lines | `src/enrich/research.js` |
| Work emails | `src/enrich/email.js` |
| Sources | `src/enrich/clay.js` (with `src/tasks/clay-search.js`), `blitz.js`, `web.js`; what was asked before is kept in `data/enrich.db` (`keep.js`) |

## Rules
- **No Clay credits.** Only Clay's own search is asked, through the browser that is signed in; no table is made. The workspace is set in `data/enrich.json` (`{ "clay": { "workspace": 123 } }`, this machine only).
- **Blitz** (docs.blitz-api.ai) needs the owner's key, pasted in the panel and kept in `data/secrets.json`. It counts one record for each thing found. The person's LinkedIn address goes there, nothing else does.
- **Web search and model:** only names and web addresses of companies and shows are searched for, never a person's name.
- **Every value keeps its source.** An answer to an own question needs words that a program finds on the page it names; without them it is marked "not confirmed". A first line is read against its fact by a second reader.
- **Nothing is written over.** People, reasons and facts that are there stay, unless "Look again" is ticked. Before each run the list is copied to `data/assets/versions/`; **Take it back** restores it. The last five copies are kept.
- **Their file shows only what is ticked** under "What their file shows": as before, the reason and one person. Emails are off until the owner ticks them. **Save everything** gives the owner's own copy with every person, email and source.

## How sure an email is
No test mail is ever sent, so none is called verified.

| Shown as | Means |
| --- | --- |
| on a page | It stands on a public page, and by its letters it is theirs |
| Blitz | From Blitz, at an address of this company |
| likely | Built like at least three other addresses there, or the way nearly all of them are, as a page about the company says |
| a guess | Built like one or two others, or as a page says without a high share |

Names that do not say which part is used in an address (double names, other scripts, one letter) get none.

## How deep
| | Quick | Careful | Deep |
| --- | --- | --- | --- |
| People | the most points | Claude chooses among the best ten | the same |
| Email searches and pages per company | 1 and 0 | 2 and up to 4 | 3 and up to 8 |
| Own questions, reasons | not answered | five or six companies per question to Claude | two at a time |

Measured on 29 December 2026: 18 people of a tech list, 13 with an address (1 on a page, 10 likely, 2 a guess) from two searches each; six companies with three people each in 80 seconds; six companies with everything in 200 seconds.
