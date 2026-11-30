// Probe: distance options, location typeahead suggestions, job detail pane structure.
export default async ({ page, h, log }) => {
  const fresh = async (fn) => {
    await page.evaluate(() => document.querySelectorAll('*').forEach((e) => e.setAttribute('data-ljr-old', '1')));
    await fn();
    await page.waitForTimeout(1200);
    const out = await page.evaluate(() =>
      [...document.querySelectorAll('*:not([data-ljr-old])')]
        .filter((e) => e.getBoundingClientRect().width > 0 && (e.matches('input,button,a,[role],label,li,p') ))
        .map((e) => {
          const a = (n) => (e.getAttribute(n) ? ` ${n}=${JSON.stringify(e.getAttribute(n).slice(0, 110))}` : '');
          return `${e.tagName.toLowerCase()}${a('role')}${a('type')}${a('aria-label')}${a('aria-checked')}${a('aria-selected')}${a('href')}${e.checked ? ' CHECKED' : ''} "${(e.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 50)}"`;
        })
    );
    await page.evaluate(() => document.querySelectorAll('[data-ljr-old]').forEach((e) => e.removeAttribute('data-ljr-old')));
    return out;
  };

  await h.humanClick(page, page.locator('[role=button]:has([aria-label^="Location "])').last());
  await page.waitForTimeout(1000);
  const pop = page.locator('div[popover]:has([componentkey="LocationTypeahead_TextEditor"])');
  log('popup count', await pop.count());
  log('=== distance click ->');
  for (const l of await fresh(() => h.humanClick(page, pop.locator('button:has-text("Within")')))) log('  ', l);
  await page.keyboard.press('Escape');
  await h.pause('action');
  log('popup still open:', await pop.count());
  if (!(await pop.count())) {
    await h.humanClick(page, page.locator('[role=button]:has([aria-label^="Location "])').last());
    await page.waitForTimeout(1000);
  }
  log('=== type "London" ->');
  await h.humanType(page, pop.locator('[role=textbox]'), 'London');
  await page.waitForTimeout(2000);
  log(await page.evaluate(() => [...document.querySelectorAll('#semanticSearchBoxLocationList a, #semanticSearchBoxLocationList [role=option], #semanticSearchBoxLocationList p')].map((e) => `${e.tagName.toLowerCase()} "${e.innerText.replace(/\s+/g, ' ').trim()}" ${decodeURIComponent(e.getAttribute('href') || '').replace(/^.*\?/, '')}`)));
  await page.keyboard.press('Escape');
  await h.pause('micro');
  await page.keyboard.press('Escape');
  await h.pause('action');
  log('popup closed:', !(await pop.count()), 'url:', decodeURIComponent(page.url()));

  // detail pane
  const detail = await page.evaluate(() => {
    const cols = [...document.querySelectorAll('[data-testid="lazy-column"]')].filter((e) => e.getAttribute('componentkey') !== 'SearchResultsMainContent' && e.getBoundingClientRect().height > 400);
    const d = cols[0];
    if (!d) return ['no detail'];
    const out = [`DETAIL ck=${d.getAttribute('componentkey')} ${d.scrollHeight}/${d.clientHeight}`];
    for (const e of d.querySelectorAll('h1,h2,h3,a[href],button,[data-testid],[componentkey]')) {
      if (e.getBoundingClientRect().width === 0) continue;
      const a = (n) => (e.getAttribute(n) ? ` ${n}=${JSON.stringify(e.getAttribute(n).slice(0, 90))}` : '');
      if (!e.matches('h1,h2,h3,a,button') && !e.getAttribute('data-testid') && /^(auto-component-|[0-9a-f]{8}-)/.test(e.getAttribute('componentkey') || '')) continue;
      out.push(`${e.tagName.toLowerCase()}${a('aria-label')}${a('data-testid')}${a('componentkey')}${a('href')} "${(e.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 70)}"`);
    }
    return out;
  });
  for (const l of detail) log(l);
};
