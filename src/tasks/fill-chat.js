// Opens the chat the owner asked for and, with a text, puts the drafted message into its box. It types the text and stops
// there: it never presses Enter or clicks Send. The owner sends.
// args: { key, text?, pass?, draft, asked_at }. Queued by src/outreach/paste.js for the login that holds the person. It
// works only in the tab the broker opened for this job (`tab`) and looks at no other, so an older chat that is still open,
// or the system's own tab, can never get the message.
import { fresh } from '../net-browse.js';

const COMPOSER = 'div.msg-form__contenteditable[contenteditable="true"], div[role="textbox"][contenteditable="true"][aria-label*="essage"]';
const TOO_OLD_MINUTES = 60;

export default async function run({ tab, log, args }) {
  const { key, text = null, pass = null, draft = {}, asked_at, __login: login } = args;
  if (!tab) throw new Error('needs the tab opened for it');
  const [store, ps, cs, pace, { lock }] = await Promise.all([fresh('outreach/store.js'), fresh('people-store.js'), fresh('company-store.js'), fresh('pacing.js'), fresh('outreach/gate.js')]);
  cs.countView(1, login);
  const leave = async (why) => {
    log(why);
    await tab.close().catch(() => {});
    return { summary: why, pasted: false };
  };
  if (asked_at && Date.now() - new Date(asked_at) > TOO_OLD_MINUTES * 60000) return leave('asked for more than an hour ago: ask again');
  // it may have waited behind other work: is it still allowed?
  const g = text ? await store.gateFor(key, login, pass) : { hold: lock(ps.owner.locker()(key, login)) };
  if (g.hold ?? g.confirm) return leave(`on hold: ${(g.hold ?? g.confirm).text}`);
  await tab.waitForLoadState('domcontentloaded', { timeout: 30000 }).catch(() => {});
  const blocked = await pace.blockedPage(tab);
  if (blocked) {
    pace.startCooldown(blocked, login);
    log(blocked);
    return { summary: blocked, pasted: false };
  }
  if (!text) return { summary: 'chat opened', pasted: false };
  const keep = (pasted, summary) => {
    log(pasted ? 'message pasted into the chat box (not sent)' : summary);
    store.recordPaste(key, { ...draft, text, login, pasted }); // not pasted: it is on the clipboard, the owner may do it by hand
    return { summary, pasted };
  };
  const box = tab.locator(COMPOSER).first();
  for (const end = Date.now() + 25000; Date.now() < end; await new Promise((r) => setTimeout(r, 700))) {
    if (!(await box.isVisible().catch(() => false))) continue;
    await box.click();
    await tab.waitForTimeout(400 + Math.random() * 500);
    if ((await box.innerText().catch(() => '')).trim()) return keep(false, 'chat box not empty, nothing pasted');
    await tab.keyboard.insertText(text);
    return keep(true, 'pasted');
  }
  return keep(false, 'no chat box found');
}
