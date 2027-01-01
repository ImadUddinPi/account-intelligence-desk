// Your LinkedIn conversations, list first: who wrote last, when, and the preview line, so the desk knows a message went
// out and a reply came in without a click from you. A conversation is opened only when the preview cannot settle what
// happened. It scrolls, opens conversations and reads. It never types in the message box and never clicks Send, a
// reaction or any other control. Runs in the system's own tab. Queued by src/control/lanes.js under the kind 'network';
// settings: config/accounts.json conversations. What a conversation means is decided in src/outreach/talks.js.
//   args: { mode: 'read' | 'list' | 'log', max?: rounds, ignoreQuiet? }
//   mode 'list' goes down to the oldest chat and notes who it is with and the last message, for the Chats page; it opens none.
//   mode 'log' only writes down what the page looks like and does on load (data/conversations-log.json); no events.
import path from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { root } from '../settings.js';
import * as logins from '../logins.js';
import { browser, fresh, Stop, Blocked, rand, chance } from '../net-browse.js';

const DAY = 86400000;
export function config() {
  const d = { enabled: false, everyMinutes: 180, afterPasteMinutes: [20, 40], fromHour: 8, toHour: 20, maxOpen: 8, maxRounds: 25, firstReadRounds: 90 };
  return { ...d, ...(JSON.parse(readFileSync(path.join(root, 'config', 'accounts.json'), 'utf8')).conversations ?? {}) };
}

const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const DAYS = 'sun mon tue wed thu fri sat'.split(' ');
/** the list's stamp ("9:41 AM", "Tue", "Dec 22", "Dec 22, 2025") -> { at, precision } */
export function parseStamp(s, now = new Date()) {
  const t = String(s ?? '').trim();
  const day = (d) => ({ at: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).toISOString(), precision: 'day' });
  let m = t.match(/^(\d{1,2}):(\d\d)\s*([ap]\.?m\.?)?$/i);
  if (m) {
    const h = m[3] ? (Number(m[1]) % 12) + (/^p/i.test(m[3]) ? 12 : 0) : Number(m[1]);
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, Number(m[2]));
    if (d - now > 5 * 60000) d.setDate(d.getDate() - 1);
    return { at: d.toISOString(), precision: 'time' };
  }
  if (/^(now|just now|today|\d+\s?(m|h|min|hr)s?)$/i.test(t)) return { at: now.toISOString(), precision: 'day' };
  if (/^yesterday$/i.test(t)) return day(new Date(now - DAY));
  const w = DAYS.indexOf(t.slice(0, 3).toLowerCase());
  if (w >= 0 && /^[a-z]+$/i.test(t)) return day(new Date(now - (((now.getDay() - w + 7) % 7) || 7) * DAY));
  m = t.match(/^([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,?\s+(20\d\d))?$/i);
  if (m && MONTHS.includes(m[1].toLowerCase())) {
    const d = new Date(Number(m[3] ?? now.getFullYear()), MONTHS.indexOf(m[1].toLowerCase()), Number(m[2]));
    if (!m[3] && d - now > DAY) d.setFullYear(d.getFullYear() - 1);
    return day(d);
  }
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(20)?(\d\d)$/);
  if (m) return day(new Date(2000 + Number(m[4]), Number(m[1]) - 1, Number(m[2])));
  return { at: null, precision: null };
}

/** "You: hi" · "Jane: hi" in the chat with Jane Doe (name) · "hi" · "You reacted 👍 to ..." · "You sent an attachment", which LinkedIn writes without the colon */
export function whoWrote(preview, name = null) {
  const t = String(preview ?? '').replace(/\s+/g, ' ').trim();
  if (/^(you|[^:]{2,40}) reacted\b/i.test(t)) return { by: 'note', snippet: t };
  if (/^you:\s*/i.test(t)) return { by: 'me', snippet: t.replace(/^you:\s*/i, '') };
  if (/^you (?:sent|shared) (?:an?|\d+) [a-z ]{3,40}\.?$/i.test(t)) return { by: 'me', snippet: t };
  const said = t.match(/^([^:]{1,40}):\s+(.+)$/); // their own name in front of their words is no part of them
  return { by: 'them', snippet: said && String(name ?? '').toLowerCase().startsWith(said[1].toLowerCase()) ? said[2] : t };
}

export const LIST = '.msg-conversations-container__conversations-list, ul[aria-label*="onversation"], [role="list"][aria-label*="onversation"]';
export const ITEM = 'li.msg-conversation-listitem, li[class*="msg-conversation-listitem"], li[class*="msg-conversations-container__convo-item"], [role="listitem"]';

/** the conversation rows on screen */
export const readRows = (page) => page.evaluate(({ LIST, ITEM }) => {
  const box = document.querySelector(LIST);
  if (!box) return { found: false, rows: [], lists: [...document.querySelectorAll('ul, [role="list"]')].slice(0, 12).map((x) => `${x.className} | ${x.getAttribute('aria-label') ?? ''} | ${x.children.length}`) };
  const text = (el, sel) => el.querySelector(sel)?.innerText?.replace(/\s+/g, ' ').trim() ?? null;
  const rows = [...box.querySelectorAll(ITEM)].map((el, i) => {
    const lines = (el.innerText ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
    if (lines.length < 2) return null; // a placeholder that has not loaded
    const stamp = /^(\d{1,2}:\d\d(\s?[AP]M)?|yesterday|today|now|(mon|tue|wed|thu|fri|sat|sun)[a-z]*|[A-Z][a-z]{2,8}\.? \d{1,2}(, 20\d\d)?|\d{1,2}\/\d{1,2}\/\d{2,4})$/i;
    const when = text(el, '[class*="time-stamp"], time') ?? lines.find((l) => stamp.test(l)) ?? null;
    const name = text(el, '[class*="participant-names"], h3') ?? lines.find((l) => l !== when && !/^status is/i.test(l)) ?? null;
    const preview = text(el, '[class*="message-snippet"], [class*="snippet"]') ?? lines.filter((l) => l !== name && l !== when && !/^status is|^press return|^open the options/i.test(l)).at(-1) ?? null;
    const unread = !!el.querySelector('[class*="unread"], [aria-label*="unread" i]') || /unread/i.test(el.getAttribute('aria-label') ?? '');
    return { i, name, when, preview, unread, ad: /sponsored|linkedin offer/i.test(lines.join(' ')) };
  }).filter(Boolean);
  return { found: true, rows };
}, { LIST, ITEM });

/** the messages of the open conversation, oldest first, and whose conversation it is */
export const readThread = (page) => page.evaluate(() => {
  const main = document.querySelector('main') ?? document.body;
  const list = main.querySelector('[class*="msg-s-message-list-content"], [class*="msg-s-message-list"]');
  const link = [...main.querySelectorAll('[class*="msg-thread"] a[href*="/in/"], [class*="msg-title-bar"] a[href*="/in/"], [class*="msg-entity-lockup"] a[href*="/in/"]')][0]?.href ?? null;
  const box = main.querySelector('div[role="textbox"][contenteditable="true"]');
  const out = [];
  let day = null;
  let sender = null;
  let time = null;
  for (const li of list?.querySelectorAll('li') ?? []) {
    day = li.querySelector('[class*="time-heading"]')?.innerText?.trim() ?? day;
    const n = li.querySelector('[class*="message-group__name"], [class*="message-group__profile-link"]')?.innerText?.trim();
    if (n) sender = n;
    time = li.querySelector('[class*="message-group__timestamp"]')?.innerText?.replace(/[•·]/g, '').trim() ?? time;
    const body = li.querySelector('[class*="event-listitem__body"]')?.innerText?.trim();
    // a file that went with it: its name, where the page shows one
    const file = [...li.querySelectorAll('[class*="attachment"], a[download], [class*="file-name"]')].map((e) => (e.innerText || e.getAttribute('download') || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim()).find((x) => /\.[a-z0-9]{3,4}\b|\b(?:KB|MB)\b/i.test(x))?.slice(0, 160) ?? null;
    if (body || file) out.push({ sender, day, time, file, text: body || `[${file}]`, other: !!li.querySelector('[class*="event-listitem--other"]') || /event-listitem--other/.test(li.className) });
  }
  return { link, draft: box?.innerText?.trim() ?? null, messages: out };
});

const firstLine = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
/** what readThread saw, as messages: { by: me | them, text, file, at, precision }, oldest first */
export const asMessages = (t, name) => t.messages.map((m) => {
  const d = parseStamp(m.day);
  const c = parseStamp(m.time);
  const at = d.at && c.at && c.precision === 'time' ? new Date(new Date(d.at).setHours(new Date(c.at).getHours(), new Date(c.at).getMinutes(), 0, 0)).toISOString() : d.at;
  return { by: m.other || firstLine(m.sender) === firstLine(name) ? 'them' : 'me', text: m.text, file: m.file ?? null, at, precision: at && c.precision === 'time' ? 'time' : 'day' };
});

export default async ({ page, h, log, args = {} }) => {
  const cfg = config();
  const login = logins.must(args.__login, 'the conversations read');
  const mode = ['log', 'list'].includes(args.mode) ? args.mode : 'read';
  const [ps, talks, store, chats] = await Promise.all([fresh('people-store.js'), fresh('outreach/talks.js'), fresh('outreach/store.js'), fresh('inbox/chats.js')]);
  const addresses = []; // the chats that were opened, for the Chats page
  const b = await browser('network');
  const startedAt = new Date().toISOString();
  const last = store.lastRead(login);
  const baseline = !last;
  store.sync();
  const save = (rows, complete, stopped) => ps.db.prepare('INSERT INTO conversation_reads (started_at, finished_at, mode, rows, complete, stopped, login) VALUES (?,?,?,?,?,?,?)').run(startedAt, new Date().toISOString(), mode, rows, complete ? 1 : 0, stopped, login);
  const items = new Map();
  let stopped = null;
  let reached = false;
  const counts = {};
  let opened = 0;
  try {
    await b.check(args);
    if (await b.feedFirst(page, h, 0.25)) log('conversations: looked at the feed first');
    await b.open(page, h, `https://www.linkedin.com/messaging/${mode === 'list' ? 'compose/' : ''}`, 'other', 'conversations'); // beside a new message no conversation is open
    const first = await readRows(page);
    if (mode === 'log') {
      // what does the page do by itself when it opens? (LinkedIn may open the newest conversation, which clears its unread mark)
      await h.sleep(rand(8000, 12000));
      const later = await readRows(page);
      const thread = await readThread(page);
      const out = { at: startedAt, url: page.url(), found: first.found, lists: first.lists ?? null, rows: first.rows.length, unread_on_load: first.rows.filter((r) => r.unread).map((r) => r.name), unread_10s_later: later.rows.filter((r) => r.unread).map((r) => r.name),
        sample: later.rows.slice(0, 6).map((r) => ({ ...r, ...parseStamp(r.when), ...whoWrote(r.preview, r.name) })), opened_by_itself: { link: thread.link, messages: thread.messages.length, by_other: thread.messages.filter((m) => m.other).length, last: thread.messages.at(-1) ?? null, box_empty: !thread.draft } };
      writeFileSync(path.join(root, 'data', 'conversations-log.json'), JSON.stringify(out, null, 2));
      save(first.rows.length, false, 'log only');
      return { summary: `conversations (log only): ${first.rows.length} rows, ${out.unread_on_load.length} unread on load, ${out.unread_10s_later.length} ten seconds later, page opened ${thread.messages.length ? 'a conversation by itself' : 'no conversation'}. See data/conversations-log.json`, ...out };
    }
    if (!first.rows.length) throw new Error(`no conversation rows recognised${first.lists ? ` (lists on the page: ${first.lists.slice(0, 4).join(' ; ')})` : ''}`);
    // down the list until everything since the last full read has been seen; the first read goes to the end
    const until = last && mode !== 'list' ? new Date(new Date(last).getTime() - DAY) : null;
    const box = page.locator(LIST).first();
    const rounds = args.max ?? (baseline || mode === 'list' ? cfg.firstReadRounds : cfg.maxRounds);
    let still = 0;
    for (let round = 0; round < rounds; round++) {
      if (round) await b.check(args);
      const before = items.size;
      for (const r of (await readRows(page)).rows) {
        if (r.ad || !r.name) continue;
        const k = firstLine(r.name);
        if (!items.has(k) || items.get(k).preview !== r.preview) items.set(`${k}`, { ...r, ...parseStamp(r.when), ...whoWrote(r.preview, r.name) });
      }
      const dates = [...items.values()].map((x) => x.at).filter(Boolean).sort();
      if (until && dates.length && new Date(dates[0]) < until) { reached = true; break; }
      still = items.size === before ? still + 1 : 0;
      if (still >= 4) {
        // the end of the list, but only when it really is scrolled to its end. The box that scrolls holds the list; and rows
        // further down can be there already, so several rounds may bring nothing new before the end is reached
        reached = await box.evaluate((e) => { while (e && !(e.clientHeight > 100 && e.scrollHeight > e.clientHeight + 40)) e = e.parentElement; return !e || e.scrollTop + e.clientHeight >= e.scrollHeight - 80; });
        if (reached || still >= 14) break;
      }
      await h.humanScroll(page, box, rand(500, 1100));
      await h.sleep(rand(1200, 3200));
      const more = page.locator('main button:has-text("Load more conversations")').first();
      if (still && (await more.isVisible().catch(() => false))) {
        await h.humanClick(page, more);
        await h.sleep(rand(1800, 3500));
      }
      if (chance(0.1)) await h.pause('read');
    }
    // ---- what it means, one conversation at a time
    const who = talks.matcher(login);
    if (mode === 'list') { // only who there is: a row that was saved before belongs to the usual read
      let n = 0;
      for (const item of items.values()) {
        item.login = login;
        const was = talks.saved(login, item);
        if (was.row && !(was.same && was.row.snippet == null)) continue;
        talks.note(item, was.row?.person_key ?? who(item.name)?.key ?? null, was.row?.matched ?? undefined, !!was.row?.settled);
        n++;
      }
      talks.touched.clear();
      save(items.size, reached, reached ? null : 'did not reach the end');
      const s = `chats: ${items.size} in the inbox, ${n} new here${reached ? '' : ' (did not reach the end)'}`;
      log(s);
      return { summary: s, rows: items.size, complete: reached };
    }
    let unsettled = 0;
    const toOpen = [];
    for (const item of items.values()) {
      item.login = login;
      const m = who(item.name);
      if (!m) {
        talks.note(item, null); // the name is kept: they may turn out to be someone another login wants to write to
        continue;
      }
      if (m.ask) {
        if (talks.ask(item, m.ask)) counts['asked you who it was'] = (counts['asked you who it was'] ?? 0) + 1;
        continue;
      }
      if (!talks.keeps(m.key, login)) { // not on the desk, or held by another login: noted, never opened
        talks.note(item, m.key);
        continue;
      }
      const need = talks.needsOpening(m.key, item, { baseline });
      if (need === 'nothing') continue;
      if (need === 'open') toOpen.push({ item, key: m.key });
      else {
        const what = talks.settle(m.key, item, { baseline });
        counts[what] = (counts[what] ?? 0) + 1;
      }
    }
    // replies before the owner's own messages
    toOpen.sort((x, y) => (x.item.by === 'me') - (y.item.by === 'me'));
    if (toOpen.length) await h.humanScroll(page, box, -12000);
    for (const { item, key } of toOpen) {
      let messages = null;
      if (opened < cfg.maxOpen) {
        await b.check(args);
        try {
          messages = await openThread(item, key);
        } catch (e) {
          if (e instanceof Stop || e instanceof Blocked || /has been closed|Target closed/i.test(e.message)) throw e;
          log(`conversations: ${item.name} could not be read: ${e.message.split('\n')[0]}`);
        }
      }
      const what = talks.settle(key, item, { messages, baseline });
      for (const [name, list, url] of addresses.splice(0)) chats.keep(login, name, list, { url });
      counts[what] = (counts[what] ?? 0) + 1;
      if (/^not settled/.test(what)) unsettled++;
    }
    if (unsettled) stopped = `${unsettled} conversation(s) still to read`;
  } catch (e) {
    if (e instanceof Stop || e instanceof Blocked) stopped = b.handle(e, log);
    else {
      save(items.size, false, e.message.split('\n')[0]);
      throw e;
    }
  }

  async function openThread(item, key) {
    // find the row again: the list moves as it loads
    const rowOf = async () => {
      const r = (await readRows(page)).rows.find((x) => x.name === item.name);
      return r ? page.locator(LIST).first().locator(ITEM).nth(r.i) : null;
    };
    let el = await rowOf();
    for (let i = 0; !el && i < 12; i++) {
      await h.humanScroll(page, page.locator(LIST).first(), rand(500, 900));
      await h.sleep(rand(900, 2000));
      el = await rowOf();
    }
    if (!el) throw new Error('its row is no longer in the list');
    await b.clickTo(page, h, el, 'other', 'conversation', key);
    opened++;
    let t = await readThread(page);
    for (let i = 0; !t.messages.length && i < 5; i++) {
      await h.sleep(rand(1200, 2200));
      t = await readThread(page);
    }
    if (!t.messages.length) throw new Error('no messages recognised');
    // the conversation's own profile link settles who it is, when it shows the public address
    const slug = decodeURIComponent(t.link?.match(/\/in\/([^/?#]+)/)?.[1] ?? '').toLowerCase();
    if (slug && !/^aco/.test(slug) && `in/${slug}` !== key) throw new Error('the conversation belongs to someone else with this name');
    await h.pause('read');
    const messages = asMessages(t, item.name);
    addresses.push([item.name, messages, page.url()]);
    return messages;
  }

  // a conversation this login has with somebody another login holds moves or contests them (src/logins/owner.js)
  let moved = 0;
  for (const k of talks.touched) if (ps.owner.reconcile(k, `${login} conversations`)) moved++;
  talks.touched.clear();
  if (moved) counts['moved or contested between logins'] = moved;
  const complete = !stopped && reached && items.size > 0;
  save(items.size, complete, stopped ?? (reached ? null : 'did not reach the last read'));
  const what = Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ') || 'nothing new';
  const s = `conversations: ${items.size} rows, ${opened} opened, ${what}${complete ? '' : ` (not complete: ${stopped ?? 'did not reach the last read'})`}`;
  log(s);
  return { summary: s, rows: items.size, opened, counts, complete };
};
