// Puts a file into the open LinkedIn chat the way a person does it: LinkedIn's own Attach button, the file window that
// opens, our file, and then waiting until LinkedIn has taken it. It never presses Send or Enter.
//   attach(tab, file, { log, seconds }) -> { ok, why, already }
// LinkedIn takes XLSX files up to 20 MB on a computer (linkedin.com/help/linkedin/answer/a567264).
// The file window never shows: the browser hands it to us, for this one click. Where no button is found, the field behind it
// gets the file. When neither works the text still goes in, and the page says that the file is missing.
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

export const COMPOSER = 'div.msg-form__contenteditable[contenteditable="true"], div[role="textbox"][contenteditable="true"][aria-label*="essage"]';
const BUTTON = 'button[aria-label*="attach a file" i], button[title*="attach a file" i], button[aria-label*="attach" i]:not([aria-label*="image" i]):not([aria-label*="photo" i]):not([aria-label*="remove" i])';
const MAX = 20 * 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const plain = (t) => String(t ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** the part of the page that belongs to this chat box: its form, or the nearest block around it that has a file field or button */
async function formOf(tab) {
  const box = tab.locator(COMPOSER).first();
  for (const at of ['xpath=ancestor::form[1]', 'xpath=ancestor::*[.//input[@type="file"] or .//button[contains(translate(@aria-label,"ATCH","atch"),"attach")]][1]']) {
    const f = box.locator(at);
    if (await f.count().catch(() => 0)) return f.first();
  }
  return tab.locator('body');
}

export async function attach(tab, file, { log = () => {}, seconds = 45 } = {}) {
  const no = (why) => { log(`file not attached: ${why}`); return { ok: false, why }; };
  if (!existsSync(file)) return no('the file is not there');
  if (statSync(file).size > MAX) return no('it is larger than the 20 MB LinkedIn takes');
  const form = await formOf(tab);
  // LinkedIn may cut a long name short, so its beginning is what is looked for
  const stem = plain(path.basename(file, path.extname(file)));
  const shown = async () => {
    const t = plain(await form.innerText().catch(() => ''));
    if (t.includes(stem.slice(0, 22))) return true;
    return (await form.locator(`[title*="${stem.slice(0, 22)}" i], [aria-label*="${stem.slice(0, 22)}" i]`).count().catch(() => 0)) > 0;
  };
  if (await shown()) return { ok: true, already: true };

  let given = false;
  const button = form.locator(BUTTON).first();
  if (await button.isVisible().catch(() => false)) {
    const opens = tab.waitForEvent('filechooser', { timeout: 6000 }).catch(() => null);
    await button.click({ timeout: 4000 }).catch(() => {});
    const chooser = await opens;
    if (chooser) given = await chooser.setFiles(file).then(() => true, (e) => { log(`the file window did not take it: ${e.message.split('\n')[0]}`); return false; });
  }
  if (!given) {
    const fields = form.locator('input[type="file"]');
    for (let i = 0; !given && i < (await fields.count().catch(() => 0)); i++) {
      const f = fields.nth(i);
      const takes = (await f.getAttribute('accept').catch(() => '')) ?? '';
      if (takes && !/\*\/\*|xls|sheet|application/i.test(takes)) continue; // the one for pictures
      given = await f.setInputFiles(file, { timeout: 5000 }).then(() => true, () => false);
    }
  }
  if (!given) return no('LinkedIn shows no way to attach here');

  // taken when its name stands in the chat box and nothing is loading any more
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(500)) {
    const bad = plain(await tab.locator('[role="alert"], .artdeco-toast-item, .artdeco-inline-feedback--error').allInnerTexts().then((x) => x.join(' ')).catch(() => ''));
    if (/(?:couldn.t|could not|unable to|failed to) (?:upload|attach|add)|not supported|too large/.test(bad)) return no(`LinkedIn says: ${bad.slice(0, 120)}`);
    if (!(await shown())) continue;
    const loading = await form.locator('[role="progressbar"]:visible, progress:visible, [class*="upload"][class*="progress"]:visible').count().catch(() => 0);
    if (!loading) { await sleep(600); log('the file is in the chat box (not sent)'); return { ok: true }; }
  }
  return no((await shown()) ? 'it was still loading after a while' : 'it did not show up in the chat box');
}
