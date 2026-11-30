// Can we get a job id from a card without clicking? And what structured fields does the detail pane have?
export default async ({ page, log }) => {
  const r = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('[componentkey="SearchResultsMainContent"] div[role=button]')].filter((e) => e.getBoundingClientRect().height > 60);
    const c = cards[2] || cards[0];
    const out = { cards: cards.length };
    // 1) any attribute anywhere in/around the card containing a long number
    const attrs = [];
    let n = c.parentElement?.parentElement || c;
    for (const e of [n, ...n.querySelectorAll('*')]) for (const a of e.attributes) if (/\d{9,}/.test(a.value)) attrs.push(`${e.tagName}.${a.name}=${a.value.slice(0, 120)}`);
    out.attrs = attrs.slice(0, 10);
    // 2) react fiber props
    const fk = Object.keys(c).find((k) => k.startsWith('__reactFiber') || k.startsWith('__reactProps'));
    out.reactKeys = Object.keys(c).filter((k) => k.startsWith('__'));
    const found = [];
    if (fk) {
      let f = c[Object.keys(c).find((k) => k.startsWith('__reactFiber'))];
      for (let d = 0; f && d < 25; d++, f = f.return) {
        let s = '';
        try { s = JSON.stringify(f.memoizedProps, (k, v) => (k === 'children' || typeof v === 'function' ? undefined : v)) || ''; } catch { s = ''; }
        const m = s.match(/.{0,60}\d{10}.{0,40}/g);
        if (m) found.push(`depth ${d}: ${m.slice(0, 3).join(' || ')}`);
      }
    }
    out.fiber = found.slice(0, 6);
    // 3) all card tracking-ish attributes
    out.cardOuter = c.parentElement.parentElement.outerHTML.replace(/class="[^"]*"/g, '').replace(/<svg.*?<\/svg>/g, '').slice(0, 500);
    return out;
  });
  log(JSON.stringify(r, null, 1));

  const d = await page.evaluate(() => {
    const link = [...document.querySelectorAll('a[href*="/jobs/view/"]')].find((a) => a.innerText.trim());
    if (!link) return 'no detail';
    // header block: climb until it contains the Save button
    let hdr = link;
    while (hdr && !hdr.querySelector('button[aria-label="Save the job"]')) hdr = hdr.parentElement;
    const leaf = [...hdr.querySelectorAll('p, span, a, button')].filter((e) => !e.children.length && e.innerText.trim()).map((e) => `${e.tagName.toLowerCase()}${e.getAttribute('aria-label') ? `[${e.getAttribute('aria-label')}]` : ''}: ${e.innerText.trim().slice(0, 90)}`);
    const apply = [...hdr.querySelectorAll('a,button')].filter((e) => /apply/i.test(e.getAttribute('aria-label') || e.innerText)).map((e) => `${e.tagName} aria=${e.getAttribute('aria-label')} href=${(e.getAttribute('href') || '').slice(0, 80)}`);
    const box = document.querySelector('[data-testid="expandable-text-box"]');
    const company = [...document.querySelectorAll('a[href*="/company/"]')].map((a) => a.href)[0];
    return { leaf, apply, company, descLen: box.innerText.length, descTextContentLen: box.textContent.length, descHead: box.innerText.slice(0, 150), allBoxes: document.querySelectorAll('[data-testid="expandable-text-box"]').length };
  });
  log(JSON.stringify(d, null, 1));
};
