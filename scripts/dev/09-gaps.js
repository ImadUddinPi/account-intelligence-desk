// Investigate blanks from the walkthrough: location label, result count text, Workplace pill popup, company typeahead.
export default async ({ page, h, log }) => {
  const li = await import(`../../src/linkedin.js?t=${Date.now()}`);
  await li.openSearch(page, { keywords: 'GTM engineer', geoId: 90009496 });
  log('url', decodeURIComponent(page.url()));
  log('location-ish:', await page.evaluate(() => [...document.querySelectorAll('[aria-label^="Location"]')].map((e) => `${e.tagName} aria="${e.getAttribute('aria-label')}" text="${e.innerText.trim()}" w=${Math.round(e.getBoundingClientRect().width)}`)));
  log('count-ish:', await page.evaluate(() => [...document.querySelectorAll('p,span,h1,h2,div')].filter((e) => !e.children.length && /result/i.test(e.innerText) && e.innerText.length < 60).map((e) => `${e.tagName} "${e.innerText.trim()}"`)));

  for (const name of ['Workplace type', 'Company']) {
    const pill = await li.hittable(page.locator(`[role=button]:has([aria-label="Filter by ${name}"])`));
    log(`\n${name} pill hittable:`, !!pill, 'copies:', await page.locator(`[role=button]:has([aria-label="Filter by ${name}"])`).count());
    if (!pill) continue;
    await h.humanClick(page, pill);
    await page.waitForTimeout(1000);
    log('popovers:', await page.evaluate(() => [...document.querySelectorAll('div[popover]')].map((e) => `open=${e.matches(':popover-open')} w=${Math.round(e.getBoundingClientRect().width)} inputs=${[...e.querySelectorAll('input')].map((i) => i.getAttribute('aria-label') || i.placeholder).join('/')}`)));
    if (name === 'Company') {
      await h.humanType(page, page.locator('div[popover]:popover-open input[placeholder="Add a company"]'), 'Microsoft');
      await page.waitForTimeout(2200);
      log('after typing:', await page.evaluate(() => {
        const p = [...document.querySelectorAll('div[popover]')].filter((e) => e.matches(':popover-open'));
        return p.map((e) => e.outerHTML.replace(/class="[^"]*"/g, '').replace(/<svg.*?<\/svg>/g, '').replace(/style="[^"]*"/g, '').slice(0, 1500));
      }));
    }
    await li.closePopups(page);
    await page.keyboard.press('Escape');
    await h.pause('action');
  }
};
