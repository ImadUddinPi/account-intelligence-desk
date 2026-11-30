// On the current post-search page: open the first post's "..." menu, list its items, try "Copy link to post"
// with the clipboard intercepted. Read-only: Escape closes the menu if the item is not found.
export default async ({ page, log, h }) => {
  const card = page.locator('div[role="listitem"][componentkey^="update-card-focus"]').first();
  const btns = await card.locator('button').evaluateAll((bs) => bs.map((b) => (b.getAttribute('aria-label') || b.innerText || '').trim()).filter(Boolean));
  log('buttons:', JSON.stringify(btns));
  await page.evaluate(() => {
    window.__copied = [];
    const orig = navigator.clipboard?.writeText?.bind(navigator.clipboard);
    navigator.clipboard.writeText = (t) => { window.__copied.push(t); return Promise.resolve(); };
    document.addEventListener('copy', (e) => window.__copied.push('copyevent:' + (e.clipboardData?.getData('text/plain') || '')), true);
  });
  const menu = card.locator('button[aria-label^="Open control menu"]').first();
  if (!(await page.locator('[role="menuitem"]').count())) await h.humanClick(page, menu);
  await page.waitForTimeout(1500);
  const items = await page.locator('[role="menuitem"], div[popover]:popover-open').evaluateAll((els) => [...new Set(els.map((e) => (e.innerText || '').trim()).filter((t) => t && t.length < 300))]);
  log('menu items:', JSON.stringify(items));
  const copy = page.getByText(/copy link to post/i).first();
  if (await copy.count()) {
    await h.humanClick(page, copy);
    await page.waitForTimeout(1200);
  } else await page.keyboard.press('Escape');
  log('copied:', JSON.stringify(await page.evaluate(() => window.__copied)));
  return true;
};
