// Screenshot current state + describe whatever covers the All filters button.
export default async ({ page, log }) => {
  await page.screenshot({ path: 'data/state.png' });
  log(
    await page.evaluate(() => {
      const t = document.elementFromPoint(1192, 80);
      let e = t;
      const chain = [];
      for (let i = 0; i < 8 && e; i++, e = e.parentElement) {
        const r = e.getBoundingClientRect();
        chain.push(`${e.tagName.toLowerCase()} role=${e.getAttribute('role')} popover=${e.getAttribute('popover')} tid=${e.getAttribute('data-testid')} ck=${e.getAttribute('componentkey')} pos=${getComputedStyle(e).position} @${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)} btns=${[...e.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') || b.innerText.trim()).join('/')}`);
      }
      return chain.join('\n');
    })
  );
};
