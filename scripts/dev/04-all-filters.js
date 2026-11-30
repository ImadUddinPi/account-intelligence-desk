// Open "All filters", find the panel (pre-rendered or fresh), dump its sections and controls, then close.
export default async ({ page, h, log }) => {
  await page.keyboard.press('Escape');
  const btn = page.locator('button:has-text("All filters")').first();
  log('btn html:', (await btn.evaluate((e) => e.outerHTML.replace(/class="[^"]*"/g, ''))).slice(0, 400));
  log('btn box:', JSON.stringify(await btn.boundingBox()));
  const overlays = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('dialog, [role=dialog], [popover], [aria-modal]')].map((e) => {
        const r = e.getBoundingClientRect();
        return `${e.tagName.toLowerCase()} open=${e.open} role=${e.getAttribute('role')} popover=${e.getAttribute('popover')} tid=${e.getAttribute('data-testid')} label=${e.getAttribute('aria-label')} @${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)} text="${(e.innerText || '').replace(/\s+/g, ' ').slice(0, 50)}"`;
      })
    );
  log('overlays before:', JSON.stringify(await overlays(), null, 1));
  await h.humanClick(page, btn);
  await page.waitForTimeout(3000);
  log('overlays after:', JSON.stringify(await overlays(), null, 1));
  const lines = await page.evaluate(() => {
    const d = [...document.querySelectorAll('dialog, [role=dialog], [popover], [aria-modal]')].filter((e) => e.getBoundingClientRect().height > 200).pop();
    if (!d) return ['NO PANEL'];
    const out = [];
    for (const e of d.querySelectorAll('h1,h2,h3,h4,legend,input,button,a,[role=textbox],[role=switch],[role=slider]')) {
      const r = e.getBoundingClientRect();
      const a = (n) => (e.getAttribute(n) ? ` ${n}=${JSON.stringify(e.getAttribute(n).slice(0, 70))}` : '');
      out.push(`${e.tagName.toLowerCase()}${a('type')}${a('role')}${a('aria-label')}${a('placeholder')}${a('data-testid')}${e.checked ? ' CHECKED' : ''}${e.disabled ? ' DISABLED' : ''} "${e.tagName === 'INPUT' ? '' : (e.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60)}" y=${Math.round(r.y)}`);
    }
    for (const s of [...d.querySelectorAll('*'), d].filter((e) => /(auto|scroll)/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 20))
      out.push(`SCROLLABLE ${s.tagName.toLowerCase()} tid=${s.getAttribute('data-testid')} ck=${s.getAttribute('componentkey')} ${s.scrollHeight}/${s.clientHeight}`);
    return out;
  });
  for (const l of lines) log('  ', l);
  await page.keyboard.press('Escape');
  await h.pause('action');
  log('overlays closed:', JSON.stringify(await overlays()));
};
