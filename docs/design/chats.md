# Chats: every conversation in one place

The owner asked for it on 29 December 2026: somebody had answered, and the desk had no page for that chat. Until then a conversation was shown only on Today, while something was due, and on a deal page.

## What is on the page
- **The list**: every chat of the inbox, newest first, found by name, company or words. "They wrote last" leaves out those whose label says the talk is over.
- **The chat**, with the labels of the desk on it, and the message under it, always in sight.
- **What is known** about their company, when there is one.

What can be written depends on who it is:

| Who | Under the chat |
| --- | --- |
| In a running talk | The drafted answer, with everything Today and Deals offer |
| Written to, no answer yet | The next message of the campaign and the day it is planned for |
| Anybody else, also people closed on the desk | An empty box and Send. Claude does not write there, and nothing is planned or counted |
| Asked not to be contacted | Nothing |

## Where the words come from
A chat is put together from two places (`src/inbox/chats.js`): `chat_messages`, the messages as they stand on LinkedIn, and `outreach_events`, what the desk wrote down about them, with the labels.

- The inbox list gives the last message of every chat. That needs no opening, so nothing is marked as read.
- The whole chat is read when the owner opens one that has only its last message here (`src/tasks/read-chat.js`), or presses "Read it on LinkedIn". It scrolls up to the first message, or to what was read before. An unread chat outside the campaign is not opened by itself: LinkedIn would mark it as read.
- The first time a chat is found by its name in the list. Its address is kept then, and the next time it is opened directly.

## Rules
- A message goes out only when the owner presses Send for it (`src/outreach/paste.js` with `chat`). Before that it is checked that the open chat has the kept address and the right name.
- Whole inboxes are kept only for the logins in `config/accounts.json` conversations.wholeInbox. For any other login only the people it holds are shown: a colleague's private chats stay out.
- Two chats under the same name are one here, because the list shows only names.
