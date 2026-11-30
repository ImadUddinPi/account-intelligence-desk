// Dump the open "Jobs filters" aside: sections in order with their controls.
export default async ({ page, log }) => {
  const lines = await page.evaluate(() => {
    const d = [...document.querySelectorAll('aside')].find((e) => getComputedStyle(e).position === 'fixed' && e.getBoundingClientRect().width > 0);
    if (!d) return ['NO ASIDE'];
    const out = ['ASIDE html head: ' + d.outerHTML.replace(/class="[^"]*"/g, '').slice(0, 300)];
    const seen = new Set();
    for (const e of d.querySelectorAll('h1,h2,h3,h4,legend,input,button,a,[role],p')) {
      if (e.tagName === 'P' && (e.children.length > 1 || (e.innerText || '').length > 40)) continue;
      const a = (n) => (e.getAttribute(n) ? ` ${n}=${JSON.stringify(e.getAttribute(n).slice(0, 70))}` : '');
      const text = e.tagName === 'INPUT' ? '' : (e.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 50);
      const line = `${e.tagName.toLowerCase()}${a('type')}${a('role')}${a('aria-label')}${a('aria-checked')}${a('placeholder')}${a('data-testid')}${a('componentkey')}${e.checked ? ' CHECKED' : ''}${e.disabled ? ' DISABLED' : ''} "${text}"`;
      if (e.tagName === 'P' && seen.has(text)) continue;
      seen.add(text);
      out.push(line);
    }
    for (const s of [...d.querySelectorAll('*')].filter((e) => /(auto|scroll)/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 20))
      out.push(`SCROLLABLE ${s.tagName.toLowerCase()} tid=${s.getAttribute('data-testid')} ck=${s.getAttribute('componentkey')} ${s.scrollHeight}/${s.clientHeight}`);
    return out;
  });
  for (const l of lines) log(l);
};
