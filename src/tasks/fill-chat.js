// Puts a drafted message into the LinkedIn chat box the owner just opened with "Copy & open chat" (outreach page).
// It types the text into the composer and stops there: it never presses Enter or clicks Send. The owner sends.
// args: { url, text }. Finds the newest open tab on that chat (or the person's profile when there is no chat link).
export default async function run({ context, log, args }) {
  const { url, text } = args;
  if (!text || !/^https:\/\/www\.linkedin\.com\//.test(url ?? '')) throw new Error('needs a linkedin.com url and a text');
  // the chat must be on this person (or any chat, when LinkedIn redirected the compose link) and its box must be empty
  const want = (u) => u && (/linkedin\.com\/messaging\//.test(u) || u.split('?')[0] === url.split('?')[0]);
  const COMPOSER = 'div.msg-form__contenteditable[contenteditable="true"], div[role="textbox"][contenteditable="true"][aria-label*="essage"]';
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    const pages = context.pages().filter((p) => want(p.url())).reverse();
    for (const p of pages) {
      const box = p.locator(COMPOSER).first();
      if (!(await box.isVisible().catch(() => false))) continue;
      await box.click();
      await p.waitForTimeout(400 + Math.random() * 500);
      const existing = (await box.innerText().catch(() => '')).trim();
      if (existing) {
        log('the chat box already has text; left it alone');
        return { summary: 'chat box not empty, nothing pasted', pasted: false };
      }
      await p.keyboard.insertText(text);
      log('message pasted into the chat box (not sent)');
      return { summary: 'pasted', pasted: true };
    }
    await new Promise((r) => setTimeout(r, 700));
  }
  log('no chat box found on an open LinkedIn tab');
  return { summary: 'no chat box found', pasted: false };
}
