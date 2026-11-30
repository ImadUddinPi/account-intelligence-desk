// Open each filter pill, dump what appears, close it again without applying.
export default async ({ page, h, context }) => {
  for (const p of context.pages()) if (p.url().includes('linkedin.com/jobs') && p !== page) console.log('USER TAB URL:', p.url());
  console.log('OUR URL:', page.url());

  const newStuff = async (before) =>
    page.evaluate((before) => {
      const vis = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const all = [...document.querySelectorAll('input, button, [role], label')].filter(vis);
      const out = [];
      for (const el of all) {
        const r = el.getBoundingClientRect();
        const a = (n) => (el.getAttribute(n) ? ` ${n}=${JSON.stringify(el.getAttribute(n).slice(0, 80))}` : '');
        const line = `${el.tagName.toLowerCase()}${a('role')}${a('type')}${a('name')}${a('value')}${a('aria-label')}${a('aria-checked')}${a('data-testid')}${a('componentkey')}${a('placeholder')}${a('for')}${a('id')}${el.checked ? ' CHECKED' : ''} "${(el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60)}" @${Math.round(r.x)},${Math.round(r.y)}`;
        if (!before.includes(line)) out.push(line);
      }
      return out;
    }, before);
  const base = () =>
    page.evaluate(() => {
      const vis = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      return [...document.querySelectorAll('input, button, [role], label')].filter(vis).map((el) => {
        const r = el.getBoundingClientRect();
        const a = (n) => (el.getAttribute(n) ? ` ${n}=${JSON.stringify(el.getAttribute(n).slice(0, 80))}` : '');
        return `${el.tagName.toLowerCase()}${a('role')}${a('type')}${a('name')}${a('value')}${a('aria-label')}${a('aria-checked')}${a('data-testid')}${a('componentkey')}${a('placeholder')}${a('for')}${a('id')}${el.checked ? ' CHECKED' : ''} "${(el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60)}" @${Math.round(r.x)},${Math.round(r.y)}`;
      });
    });

  // Structure of the pill row
  console.log('PILL HTML:', await page.evaluate(() => {
    const b = [...document.querySelectorAll('[role=button]')].find((e) => e.innerText.trim() === 'Date posted');
    return b ? b.parentElement.outerHTML.replace(/class="[^"]*"/g, '').slice(0, 900) : 'none';
  }));

  for (const name of ['Date posted', 'Workplace type', 'Experience level', 'Employment type', 'Company']) {
    const before = await base();
    const pill = page.locator(`[role=button]:has([aria-label="Filter by ${name}"])`).first();
    await h.humanClick(page, pill);
    await page.waitForTimeout(1200);
    console.log(`\n=== ${name} popup`);
    for (const l of await newStuff(before)) console.log('  ', l);
    await page.keyboard.press('Escape');
    await h.pause('action');
  }

  // Location button
  const before = await base();
  const loc = page.locator('[role=button]').filter({ hasText: /\(\d+ km\)|\(\d+ mi\)/ }).first();
  console.log('\nloc button text:', await loc.innerText().catch(() => 'n/a'));
  await h.humanClick(page, loc);
  await page.waitForTimeout(1500);
  console.log('=== Location popup');
  for (const l of await newStuff(before)) console.log('  ', l);
  await page.keyboard.press('Escape');
  await h.pause('action');
  console.log('URL after:', page.url());
};
