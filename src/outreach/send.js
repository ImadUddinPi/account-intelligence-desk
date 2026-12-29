// Sends one message in an open LinkedIn chat: the owner pressed Send on the desk, this presses it on LinkedIn. Once.
//   send(tab, { text, name, member, thread, file, knows, seen, stopped, pressing, log }) -> { state, why, theirs, attached }
//     state     sent      the text stands in the conversation
//               already   it stood there before, so nothing was pressed
//               not_sent  nothing went out, and our text is out of the chat box again; why says what stood in the way
//               unclear   Send was pressed, but the text was not seen in the conversation: the owner has to look
//     member, thread   the person's id at LinkedIn, or the address of the chat when only that is known
//     knows(t)  is this message of theirs on the desk? One that is not stops the sending once, so the owner can read it first;
//               seen is the one they were shown
//     stopped() did the owner stop it? asked right before the press; pressing() is called then
// It never presses twice and never tries again by itself.
import path from 'node:path';
import { attach, COMPOSER } from './attach.js';

const SEND = 'button.msg-form__send-button, button[type="submit"]:has-text("Send")';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
/** letters and digits only; a text without any (an emoji) is compared as it is */
export const plain = (t) => { const s = String(t ?? '').normalize('NFKC'); return s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase() || s.replace(/\s+/g, ''); };
const bare = (s) => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\([^)]*\)/g, ' ').split(/[,|]/)[0].replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
/** "Jane Doe, PMP", "Jane Doe (she/her)" and "Jane D." are the Jane Doe we mean */
export function sameName(a, b) {
  const [x, y] = [bare(a), bare(b)];
  if (!x || !y) return false;
  if (x === y) return true;
  const [p, q] = [x.split(' '), y.split(' ')];
  return p[0] === q[0] && p.length > 1 && q.length > 1 && (p.at(-1).length === 1 || q.at(-1).length === 1 ? p.at(-1)[0] === q.at(-1)[0] : p.includes(q.at(-1)) || q.includes(p.at(-1)));
}

/** what the open chat shows: to whom, what stands in the box, the messages on screen (oldest first) */
export const read = (tab) => tab.evaluate((COMPOSER) => {
  const seen = (e) => !!e?.offsetParent;
  const words = (e) => (e?.innerText ?? '').replace(/\u00a0/g, ' ').trim();
  const boxes = [...document.querySelectorAll(COMPOSER)].filter(seen);
  const form = boxes[0]?.closest('form');
  const main = document.querySelector('main') ?? document.body;
  const to = [...main.querySelectorAll('[class*="added-recipients"] .artdeco-pill__text, [class*="added-recipients"] [class*="pill__text"]')].map(words).filter(Boolean);
  const title = words(main.querySelector('[class*="msg-title-bar"] h2, [class*="msg-entity-lockup__entity-title"], [class*="msg-thread__link-to-profile"]')).split('\n')[0];
  const messages = [...main.querySelectorAll('li[class*="msg-s-message-list__event"]')].map((li) => {
    const body = li.querySelector('[class*="event-listitem__body"]');
    const file = words(li.querySelector('[class*="attachment"], a[download], [class*="file-name"]')).split('\n')[0];
    return { mine: !li.querySelector('[class*="event-listitem--other"]'), text: words(body) || (file ? `[${file}]` : ''), rest: words(li).replace(words(body), ' ').replace(/\s+/g, ' ') };
  }).filter((m) => m.text);
  const ids = [...new Set([...main.querySelectorAll('[class*="event-listitem--other"] a[href*="/in/ACo"]')].map((a) => a.href.match(/\/in\/(ACo[\w-]+)/)?.[1]).filter(Boolean))];
  // a file waiting in the form: its name stands in some small part of it, as text or as a label, outside the text box
  const FILE = /[^\n]{1,120}\.(?:xlsx?|csv|pdf|docx?|pptx?|zip|png|jpe?g|gif|mp4)\b/i;
  const files = [...new Set([...(form?.querySelectorAll('*') ?? [])].filter((e) => !boxes[0].contains(e)).flatMap((e) => [e.childElementCount ? '' : e.textContent, e.getAttribute('title'), e.getAttribute('aria-label')]).map((x) => x?.match(FILE)?.[0].trim()).filter(Boolean))];
  return { url: location.href, boxes: boxes.length, files, draft: words(boxes[0]), to: to.length ? to : title ? [title] : [], ids, messages, card: !!main.querySelector('[class*="msg-s-profile-card"]'), inmail: !!form?.querySelector('input[placeholder*="subject" i], input[name="subject"]'),
    says: [...document.querySelectorAll('[role="alert"], .artdeco-toast-item, .artdeco-inline-feedback--error')].filter(seen).map(words).filter(Boolean).join(' ').replace(/\s+/g, ' ').slice(0, 200) };
}, COMPOSER);

const FAILED = /(?:failed|unable|couldn.t|could not|wasn.t able) to (?:be )?(?:send|sent|deliver)|(?:couldn.t|could not) (?:be )?(?:send|sent|deliver)|not (?:sent|delivered)|try again/i;

export async function send(tab, { text, name, member = null, thread = null, file = null, knows = () => true, seen = null, stopped = () => false, pressing = () => {}, log = () => {}, seconds = 30 }) {
  const no = (why, more = {}) => { log(`not sent: ${why}`); return { state: 'not_sent', why, ...more }; };
  const box = tab.locator(COMPOSER).first();
  if (!(await box.waitFor({ state: 'visible', timeout: 25000 }).then(() => true, () => false))) return no('LinkedIn shows no chat box for them');
  // the conversation loads after the box: until it stands still, or LinkedIn shows the card of somebody never written to
  let at = await read(tab);
  const heard = () => at.messages.filter((m) => !m.mine).map((m) => m.text);
  for (let i = 0, still = 0; i < 16 && still < (at.messages.length || at.card ? 2 : 8); i++) {
    await sleep(600);
    const now = await read(tab);
    still = now.messages.length === at.messages.length && now.to.join() === at.to.join() ? still + 1 : 0;
    at = now;
  }

  // to the right person, and only to them
  if (at.boxes !== 1) return no('more than one chat is open there');
  if (at.to.length !== 1 || !sameName(at.to[0], name)) return no(`the open chat is with ${at.to.join(' and ') || 'nobody LinkedIn names'}, not with ${name}`);
  const asked = new URL(at.url).searchParams.get('recipient');
  const here = decodeURIComponent(at.url.match(/\/messaging\/thread\/([^/?#]+)/)?.[1] ?? '');
  if (thread ? here !== thread : asked ? asked !== member : !member || !at.ids.includes(member)) return no(`LinkedIn opened another chat than the one with ${name}`);
  if (member && at.ids.length && !at.ids.includes(member)) return no('the conversation there belongs to somebody else with this name');
  if (at.inmail) return no('LinkedIn offers only an InMail to them, so you are not connected');

  // is there anything to do, and has something changed?
  const want = plain(text);
  const theirLast = at.messages.findLastIndex((m) => !m.mine);
  if (at.messages.some((m, i) => m.mine && i > theirLast && plain(m.text) === want)) return log('it stood in the conversation already'), { state: 'already', heard: heard() };
  const since = at.messages.slice(at.messages.findLastIndex((m) => m.mine) + 1).filter((m) => !knows(m.text));
  const theirs = since.map((m) => m.text).join('\n\n');
  if (since.length && plain(theirs) !== plain(seen)) return no('they wrote something you have not seen here yet', { theirs });
  const old = plain(at.draft);
  const ours = old && at.messages.some((m) => m.mine && plain(m.text) === old); // left over from a message that went out
  if (old && old !== want && !ours) return no(`another text is still in their chat box: "${at.draft.slice(0, 90)}${at.draft.length > 90 ? '...' : ''}"`);

  const wanted = file ? path.basename(file, path.extname(file)).slice(0, 22).toLowerCase() : null;
  const other = at.files.find((f) => !wanted || !f.toLowerCase().includes(wanted));
  if (other) return no(`a file is still in their chat box: ${other.slice(0, 80)}. Take it out on LinkedIn first`);

  let attached = false;
  const clear = async () => {
    await box.click({ timeout: 3000 }).catch(() => {});
    await tab.keyboard.press('Control+A');
    await tab.keyboard.press('Backspace');
    await sleep(300);
  };
  if (file) {
    const a = await attach(tab, file, { log });
    if (!a.ok) return no(`the list could not be attached: ${a.why}`);
    attached = true;
  }
  await box.click();
  await sleep(rand(400, 900));
  if (old) await clear(); // also when it is this text: typed anew, LinkedIn knows that something stands there
  await tab.keyboard.insertText(text);
  await sleep(rand(1200, 2600)); // a look at it, as a person would
  const giveUp = async (why) => {
    await clear();
    if (attached) await tab.locator('form:has(div[contenteditable="true"])').first().locator('button[aria-label*="remove" i], button[aria-label*="delete" i], button[aria-label*="cancel" i]').first().click({ timeout: 2500 }).catch(() => {});
    if (attached) await sleep(500);
    const left = attached ? (await read(tab).catch(() => null))?.files ?? [] : [];
    return no(left.length ? `${why}. The list is still in their chat box: take it out on LinkedIn` : why); // the next try stops on it too
  };
  const ready = await read(tab);
  if (plain(ready.draft) !== want) return giveUp('the text did not go into the chat box as it was written');
  if (ready.to.join() !== at.to.join()) return giveUp('the chat changed while the text went in');
  const button = tab.locator(SEND).first();
  const has = await button.isVisible().catch(() => false);
  for (let i = 0; has && i < 12 && !(await button.isEnabled().catch(() => false)); i++) await sleep(400);
  if (has && !(await button.isEnabled().catch(() => false))) return giveUp('LinkedIn keeps its Send button switched off');
  if (stopped()) return giveUp('stopped by you');

  pressing();
  const before = ready.messages.filter((m) => m.mine && plain(m.text) === want).length;
  if (has) await button.click({ timeout: 5000 }).catch((e) => log(`Send: ${e.message.split('\n')[0]}`));
  else await tab.keyboard.press('Enter'); // this account sends with Enter and shows no button
  log('Send pressed');

  // sent when it stands in the conversation
  let last = null;
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(700)) {
    last = (await read(tab).catch(() => null)) ?? last; // the page may be changing its address right now
    const mine = last?.messages.filter((m) => m.mine && plain(m.text) === want) ?? [];
    if (mine.length <= before) continue;
    await sleep(1500);
    const sure = (await read(tab).catch(() => null))?.messages.findLast((m) => m.mine && plain(m.text) === want) ?? mine.at(-1);
    if (FAILED.test(sure.rest)) return { state: 'unclear', why: 'LinkedIn marks it as not delivered', attached };
    log('it stands in the conversation');
    return { state: 'sent', attached, heard: heard() };
  }
  if (last && plain(last.draft) === want) return giveUp(`LinkedIn did not take it${last.says ? `: ${last.says}` : ''}`);
  return { state: 'unclear', why: `it was not seen in the conversation${last?.says ? `. LinkedIn says: ${last.says}` : ''}`, attached };
}
