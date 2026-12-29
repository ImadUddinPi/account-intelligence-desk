# The lookout: replies within seconds

Until 29 December 2026 the inbox was read every three hours, between 8 and 20 o'clock. Replies were seen 1 to 103 minutes late that week, and once after a night of 15 hours. The owner asked for something more direct.

## How it works
LinkedIn keeps a line open to every page of its own that is open, and puts a new message into the inbox list by itself. So nothing has to be asked for: a second tab of the system's stays on `linkedin.com/messaging/compose/`. The whole list stands there, no conversation is open, and the list holds the whole last message, not only its beginning (measured on 29 December: 350 characters and more).

1. Every 3 seconds the list is compared with what was saved last (`login_conversations`). What came by between two looks is kept by an observer in the page, so two messages in a second are both seen.
2. A new message from somebody on the desk is written down from the list. The conversation is **not opened**: it stays unread, and nobody is shown "seen".
3. It pops up in Windows and on every open desk page, and the draft of an answer is started at once.
4. Your own messages from LinkedIn or the phone are written down the same way.

The conversation is opened, by the usual reading and within its hours, only when the list cannot tell everything: several unread messages came while nobody looked, or you sent a file.

| Part | File |
| --- | --- |
| The tab, and looking into it apart from any job | `src/broker.js` (`POST /lookout`) |
| What is compared, when it looks, what it does with news | `src/inbox/lookout.js` |
| What one row means | `src/outreach/talks.js` `live()` |
| What the pages ask every 4 seconds | `src/inbox/pulse.js` |

## Rules
- It never clicks and never types. The look runs in a world of its own beside the page's scripts.
- It goes on while jobs run: they have the other tab, and are never shown this one.
- From 08:00 to 24:00 (`config/accounts.json` conversations.lookout). At night, while paused and while resting the tab is closed. While it is open LinkedIn may show the owner as active.
- The page is loaded anew after 45 to 75 minutes, and when LinkedIn's line has been silent for 12 minutes.
- When LinkedIn asks to sign in or to prove something, it rests for 20 minutes and says so. It does nothing about it.
- The reading every three hours goes on as a safety net. A read after a message was put in a chat box is not needed while it looks.
- A message taken from the list has no paragraphs. They come back when the conversation is opened for an answer sent from the desk.

A change of the broker's part needs a restart and one click on Allow; everything else takes effect by itself.
