// Reset filters via aside, then probe: location popup (+distance), result card structure, detail pane.
export default async ({ page, h, log }) => {
  const aside = page.locator('aside[aria-hidden="false"]');
  if (await aside.count()) {
    await h.humanClick(page, aside.locator('button:has-text("Reset")'));
    await page.waitForTimeout(800);
    log('after reset checked:', await aside.locator('input:checked').count(), 'aside open:', await aside.count());
    if (await aside.count()) {
      await h.humanClick(page, aside.locator('a:has-text("Show results")'));
      await page.waitForTimeout(3500);
    }
  }
  log('url:', decodeURIComponent(page.url()));
  log('aside open after:', await page.locator('aside[aria-hidden="false"]').count());

  // ---- location
  const loc = page.locator('[role=button]').filter({ hasText: /\(\d+ (km|mi)\)/ }).last();
  log('loc html:', (await loc.evaluate((e) => e.outerHTML.replace(/class="[^"]*"/g, '').replace(/<svg.*?<\/svg>/g, ''))).slice(0, 400));
  await h.humanClick(page, loc);
  await page.waitForTimeout(1200);
  const tb = page.locator('[role=textbox][aria-label="Location"]');
  log('textbox html:', (await tb.evaluate((e) => e.outerHTML.replace(/class="[^"]*"/g, ''))).slice(0, 500));
  const pop = await tb.evaluate((e) => {
    let b = e;
    while (b && !b.querySelector('button[aria-label="Clear location"]')) b = b.parentElement;
    for (let i = 0; i < 3; i++) if (b.parentElement && b.parentElement.getBoundingClientRect().width < 600) b = b.parentElement;
    return b.outerHTML.replace(/class="[^"]*"/g, '').replace(/<svg.*?<\/svg>/g, '<svg/>').slice(0, 1500);
  });
  log('popup html:', pop);
  // distance dropdown
  await h.humanClick(page, page.locator('button:has-text("Within")').last());
  await page.waitForTimeout(1000);
  log('distance options:', await page.evaluate(() => [...document.querySelectorAll('[role=option],[role=menuitem],[role=menuitemradio],[role=radio],li')].filter((e) => e.getBoundingClientRect().width > 0 && /km|mi/.test(e.innerText) && e.innerText.length < 30).map((e) => `${e.tagName.toLowerCase()}[${e.getAttribute('role')}] "${e.innerText.trim()}" sel=${e.getAttribute('aria-selected') || e.getAttribute('aria-checked')}`)));
  await page.keyboard.press('Escape');
  await h.pause('micro');
  await page.keyboard.press('Escape');
  await h.pause('action');

  // ---- cards
  const cards = await page.evaluate(() => {
    const col = document.querySelector('[componentkey="SearchResultsMainContent"]');
    if (!col) return { err: 'no list' };
    const cs = [...col.querySelectorAll('[role=button]')].filter((e) => e.querySelector('a[href*="/jobs/"], p') && e.getBoundingClientRect().height > 60);
    const c = cs[1] || cs[0];
    return { count: cs.length, total: (document.body.innerText.match(/[\d,]+\+? results?/) || [])[0], html: c ? c.outerHTML.replace(/class="[^"]*"/g, '').replace(/<svg.*?<\/svg>/g, '<svg/>').replace(/style="[^"]*"/g, '').slice(0, 2600) : null, parentAttrs: c ? [...c.parentElement.attributes].map((a) => `${a.name}=${a.value.slice(0, 60)}`) : null };
  });
  log('CARDS', cards.count, cards.total, JSON.stringify(cards.parentAttrs));
  log(cards.html);
};
