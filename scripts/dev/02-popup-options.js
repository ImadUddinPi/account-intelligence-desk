// For each filter pill: open, print each option's input type/state + its row text, plus trimmed popup HTML once.
export default async ({ page, h, log }) => {
  let printedHtml = false;
  for (const name of ['Date posted', 'Workplace type', 'Experience level', 'Employment type', 'Company']) {
    const pill = page.locator(`[role=button]:has([aria-label="Filter by ${name}"])`).first();
    await h.humanClick(page, pill);
    await page.waitForTimeout(1000);
    const info = await page.evaluate(() => {
      const reset = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Reset' && b.getBoundingClientRect().width > 0);
      if (!reset) return { err: 'no reset' };
      // climb to the popup container: first ancestor that contains label[for]
      let box = reset.parentElement;
      while (box && !box.querySelector('label[for]')) box = box.parentElement;
      const opts = [...box.querySelectorAll('label[for]')].map((l) => {
        const inp = document.getElementById(l.getAttribute('for'));
        let row = l;
        for (let i = 0; i < 4 && row.parentElement && !(row.innerText || '').trim(); i++) row = row.parentElement;
        return { type: inp?.type, name: inp?.name, value: inp?.value, checked: inp?.checked, text: (row.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60) };
      });
      const a = (n) => box.getAttribute(n);
      return {
        box: { tag: box.tagName, role: a('role'), popover: a('popover'), testid: a('data-testid'), componentkey: a('componentkey') },
        buttons: [...box.querySelectorAll('button')].map((b) => b.innerText.trim()),
        opts,
        html: box.outerHTML.replace(/class="[^"]*"/g, '').replace(/<svg.*?<\/svg>/g, '<svg/>').slice(0, 1800),
      };
    });
    log(`\n=== ${name}`, JSON.stringify(info.box), 'buttons:', JSON.stringify(info.buttons));
    for (const o of info.opts ?? []) log('  ', JSON.stringify(o));
    if (!printedHtml && info.html) {
      log('HTML:', info.html);
      printedHtml = true;
    }
    await page.keyboard.press('Escape');
    await h.pause('action');
  }
};
