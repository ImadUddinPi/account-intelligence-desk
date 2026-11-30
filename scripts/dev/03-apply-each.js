// Apply one option per filter, record the resulting URL params; then dump the All filters panel.
export default async ({ page, h, log }) => {
  const q = () => decodeURIComponent(page.url().split('?')[1] || '');
  const showResults = () => page.locator('a:has-text("Show results")').filter({ visible: true }).first();
  await page.keyboard.press('Escape');
  await h.pause('micro');
  log('start:', q());

  for (const [name, opt] of [['Date posted', 'Past 24 hours'], ['Workplace type', 'Remote'], ['Experience level', 'Manager'], ['Employment type', 'Full-time']]) {
    await h.humanClick(page, page.locator(`[role=button]:has([aria-label="Filter by ${name}"])`).first());
    await page.waitForTimeout(900);
    const input = page.locator(`input[aria-label="${opt}"]`).last();
    await h.humanClick(page, page.locator(`input[aria-label="${opt}"] + label`).last());
    await page.waitForTimeout(700);
    log(`\n[${name} = ${opt}] checked=${await input.isChecked()} href:`, decodeURIComponent((await showResults().getAttribute('href')).split('?')[1]));
    await h.humanClick(page, showResults());
    await page.waitForTimeout(3500);
    log('  url:', q());
    log('  pills:', await page.evaluate(() => [...document.querySelectorAll('[aria-label^="Filter by"]')].map((e) => `${e.innerText.trim()}${e.querySelector('input')?.checked ? '*' : ''}`).join(' | ')));
  }

  // All filters panel
  await h.humanClick(page, page.getByRole('button', { name: 'All filters' }).first());
  await page.waitForTimeout(2000);
  const dlg = await page.evaluate(() => {
    const d = [...document.querySelectorAll('[role=dialog], dialog')].find((e) => e.getBoundingClientRect().width > 0);
    if (!d) return { err: 'no dialog' };
    const items = [...d.querySelectorAll('h1,h2,h3,h4,legend,input,button,a,[role=switch],[role=textbox]')]
      .filter((e) => e.getBoundingClientRect().width > 0 || e.tagName === 'INPUT')
      .map((e) => {
        const a = (n) => (e.getAttribute(n) ? ` ${n}=${JSON.stringify(e.getAttribute(n).slice(0, 70))}` : '');
        return `${e.tagName.toLowerCase()}${a('type')}${a('role')}${a('aria-label')}${a('aria-checked')}${a('placeholder')}${a('data-testid')}${e.checked ? ' CHECKED' : ''} "${(e.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60)}"`;
      });
    const a = (n) => d.getAttribute(n);
    return { attrs: { tag: d.tagName, role: a('role'), label: a('aria-label'), labelledby: a('aria-labelledby'), testid: a('data-testid') }, items, scroll: [...d.querySelectorAll('*')].filter((e) => /(auto|scroll)/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 20).map((e) => `${e.tagName} tid=${e.getAttribute('data-testid')} ${e.scrollHeight}/${e.clientHeight}`) };
  });
  log('\n=== ALL FILTERS', JSON.stringify(dlg.attrs), 'scrollables:', JSON.stringify(dlg.scroll));
  for (const i of dlg.items ?? []) log('  ', i);
  await page.keyboard.press('Escape');
  await h.pause('action');
  log('dialog still open:', await page.evaluate(() => !![...document.querySelectorAll('[role=dialog], dialog')].find((e) => e.getBoundingClientRect().width > 0)));
};
