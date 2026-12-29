// Reads one LinkedIn chat the owner opened on the Chats page, from its first message on, and keeps it (src/inbox/chats.js).
// Queued by chats.read(), only for the one chat that was clicked. It opens it as a person would, scrolls up and reads:
// LinkedIn then counts the chat as read. It never types and never clicks Send.
// args: { chat: '<login>:<name in the list>' }
import { browser, fresh, rand } from '../net-browse.js';
import { LIST, ITEM, readRows, readThread, asMessages } from './read-conversations.js';
import { sameName } from '../outreach/send.js';

const LINES = '[class*="msg-s-message-list__event"]';
const titleOf = (page) => page.evaluate(() => { const m = document.querySelector('main') ?? document.body; return (m.querySelector('[class*="msg-title-bar"] h2, [class*="msg-entity-lockup__entity-title"], [class*="msg-thread__link-to-profile"]')?.innerText ?? '').split('\n')[0].trim(); });

export default async ({ page, h, log, args }) => {
  const [chats, talks, { threadKey }, { humanScroll }] = await Promise.all([fresh('inbox/chats.js'), fresh('outreach/talks.js'), fresh('people-store.js'), fresh('human.js')]);
  const id = args.chat;
  const t = await chats.target(id);
  const login = id.split(':')[0];
  const wanted = id.slice(login.length + 1);
  const b = await browser('network');
  await b.check(args);
  if (t?.url) await b.open(page, h, t.url, 'other', 'conversation', t.key ?? null);
  else { // its address is learned the first time: it is looked for in the list, on the page where no conversation is open
    await b.open(page, h, 'https://www.linkedin.com/messaging/compose/', 'other', 'conversations');
    const box = page.locator(LIST).first();
    let at = null;
    for (let i = 0, still = 0, n = 0; !at && i < 70 && still < 5; i++) {
      const rows = (await readRows(page)).rows;
      at = rows.find((r) => threadKey(r.name) === wanted) ?? null;
      if (at) break;
      still = rows.length === n ? still + 1 : 0;
      n = rows.length;
      await h.humanScroll(page, box, rand(600, 1300));
      await h.sleep(rand(700, 1600));
      const more = page.locator('main button:has-text("Load more conversations")').first();
      if (still && (await more.isVisible().catch(() => false))) { await h.humanClick(page, more); await h.sleep(rand(1500, 2800)); }
      if (i % 5 === 4) await b.check(args);
    }
    if (!at) throw new Error('it was not found in your LinkedIn inbox');
    await b.clickTo(page, h, box.locator(ITEM).nth(at.i), 'other', 'conversation', t?.key ?? null);
  }
  let v = await readThread(page);
  for (let i = 0; !v.messages.length && i < 10; i++) { await h.sleep(rand(700, 1300)); v = await readThread(page); }
  if (!v.messages.length) throw new Error('LinkedIn shows no messages there');
  const title = await titleOf(page);
  const name = t?.name ?? title;
  if (title && threadKey(title) !== wanted && !sameName(title, name)) throw new Error(`LinkedIn opened the chat with ${title} instead`);
  // up to its beginning, or to what was read before: LinkedIn loads the older ones while one scrolls
  for (let i = 0, still = 0; i < 25 && still < 2; i++) {
    const n = v.messages.length;
    if (chats.holds(id, asMessages(v, name)[0])) break;
    const line = page.locator(LINES).first();
    if (!(await line.isVisible().catch(() => false)) && !(await line.count())) break;
    await humanScroll(page, page.locator('[class*="msg-s-message-list"]').first(), -rand(1500, 2600));
    await h.sleep(rand(700, 1500));
    v = await readThread(page);
    still = v.messages.length === n ? still + 1 : 0;
    if (i % 6 === 5) await b.check(args);
  }
  const messages = asMessages(v, name);
  const last = messages.at(-1);
  const item = { login, name, by: last.by, at: last.at, precision: last.precision, snippet: last.text.replace(/\s+/g, ' ').trim(), unread: false };
  const was = talks.saved(login, item);
  const key = was.row?.person_key ?? talks.matcher(login)(name)?.key ?? null;
  // somebody on the desk: what the desk did not know yet is written down there too
  if (key && !was.same && talks.keeps(key, login) && talks.needsOpening(key, item) === 'open') log(`the desk: ${talks.settle(key, item, { messages })}`);
  else if (!was.same) talks.note(item, key, was.row?.matched ?? undefined, !!was.row?.settled);
  talks.touched.clear();
  const n = chats.keep(login, name, messages, { url: page.url() });
  log(`${name}: ${n} messages`);
  return { summary: `chat read: ${n} messages` };
};
