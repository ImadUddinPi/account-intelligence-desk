# The Deals page

One deal, everything about it, arranged by the room there is. `src/desk/deals.html` fills the parts, `src/desk/deals.css` arranges them, `src/desk/flags.js` draws the flags, `src/desk/talk.js` writes the conversation (shared with Today).

## The idea
- **Nothing disappears, it folds.** Every part has a full form and a small form. A big screen shows the full forms side by side, a small one shows the small forms and puts the rest one click away.
- **The page decides from its own size**, not from the device: container queries on `.desk`, by width and by height. A laptop is short before it is narrow, so height counts as much as width.
- **Each part decides again from the room it got.** A list row, a message and the timeline look at their own column, so the same row fits a wide middle column and a narrow tab.
- **One loud thing: the flags.** A reply is labelled with a signal flag from the International Code of Signals, chosen by what the flag means at sea. Everything around them stays quiet.
- **The page itself never scrolls**, only its parts do.

## The layouts (`.stage` in deals.css)
| Room of the page | What stands where |
| --- | --- |
| 1660 or wider, 770 or taller (24 inch monitor) | conversation, next message, what is known over notes: three columns, all at once |
| 1660 or wider, shorter | conversation, next message, and the rest as tabs |
| 900 to 1660, 860 or taller (half of the monitor) | conversation over next message, the rest as tabs |
| 900 to 1660, shorter (14 inch laptop) | conversation, and next message, facts and notes as tabs |
| under 900 | one column, everything as tabs |

**The list is not on the page** (the owner, 29 December 2026: it did not fit there). A line under the next message says how many companies it has and how far an enrichment is, with Open, Enrich and Save. It opens across the whole window (`l`), where all its columns have room; Escape closes it.

The layout says which parts are tabs through the `--side` property; `fit()` in deals.html reads it, so there is one place to change.

## What folds
| Part | With room | Without |
| --- | --- | --- |
| Labelling a reply | all flags with their names on a mast, one click | one small tag that opens the menu |
| A label that was given | the flag flying beside the message | the flag as a small badge on the message |
| What happened so far | a line with names, dates and the time between | dots and flags in one row; the oldest go first |
| The list | columns with a head, and where a company was seen | rows stacked in two columns, then one |
| Other deals | name, next step, date, flag | name, date, flag; then the strip moves sideways |

## The flags
| Label | Flag | Meaning at sea |
| --- | --- | --- |
| Interested | C | Affirmative |
| Question | K | I wish to communicate with you |
| Not now | X | Stop carrying out your intentions and watch for my signals |
| Wrong person, or somebody else named | U | You are running into danger |
| Away | M | My vessel is stopped |
| Not interested | N | Negative |
| Do not contact | D | Keep clear of me |

## Keys
`c` copies the conversation, `v` opens the whole sheet, `l` opens and closes the list, `/` opens it to find something, `f` labels the last reply, `j` and `k` go to the next and the previous deal.
