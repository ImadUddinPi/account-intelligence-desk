// Explore a company's "People" tab: header (associated members), the person cards and their links, the
// employee search box, "Show more results", and the same page after typing a title keyword.
//   args: { url: 'https://www.linkedin.com/company/<slug>/', keyword: 'director' }
import { writeFileSync } from 'node:fs';

const grab = (page) =>
  page.evaluate(() => {
    const main = document.querySelector('main') ?? document.body;
    const prof = [...main.querySelectorAll('a[href*="/in/"]')];
    const cards = [];
    const seen = new Set();
    for (const a of prof) {
      const href = a.href.split('?')[0];
      if (seen.has(href)) continue;
      seen.add(href);
      let card = a;
      for (let el = a.parentElement; el && el !== main; el = el.parentElement) {
        const ids = new Set([...el.querySelectorAll('a[href*="/in/"]')].map((x) => x.href.split('?')[0]));
        if (ids.size > 1) break;
        card = el;
      }
      cards.push({ href, tag: card.tagName, cls: String(card.className).slice(0, 80), text: card.innerText.slice(0, 400) });
    }
    const inputs = [...document.querySelectorAll('input')].map((i) => ({ id: i.id, type: i.type, ph: i.placeholder, aria: i.getAttribute('aria-label') }));
    const buttons = [...document.querySelectorAll('button, [role=button]')].map((b) => (b.getAttribute('aria-label') || b.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 70)).filter(Boolean);
    const members = (main.innerText.match(/[\d,.]+[KM]?\s+(?:associated )?members?/i) ?? [])[0];
    const hidden = (main.innerText.match(/LinkedIn Member/g) ?? []).length;
    const tabs = [...main.querySelectorAll('a[href*="/company/"]')].map((a) => `${a.innerText.trim()} -> ${a.href}`).slice(0, 25);
    return { url: location.href, members, hidden, n: cards.length, cards: cards.slice(0, 14), inputs, buttons: buttons.slice(0, 90), tabs, body: main.innerText.slice(0, 3500) };
  });

export default async ({ page, log, h, args }) => {
  const base = (args?.url ?? 'https://www.linkedin.com/company/the-event-production-company/').replace(/\/?$/, '/');
  await page.goto(base + 'people/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(5500 + Math.random() * 2000);
  for (let i = 0; i < 4; i++) {
    await h.humanScroll(page, null, 500 + Math.random() * 500);
    await page.waitForTimeout(1200 + Math.random() * 1500);
  }
  const a = await grab(page);
  writeFileSync('data/people-probe.html', await page.content());
  log(JSON.stringify(a, null, 1));

  // "Show more results" once
  const more = page.locator('main button:has-text("Show more results")').first();
  if (await more.count()) {
    await h.humanClick(page, more);
    await page.waitForTimeout(3500);
    const b = await grab(page);
    log(`after show more: ${b.n} cards (was ${a.n}), hidden ${b.hidden}`);
  } else log('no "Show more results" button');

  // type a keyword in the employee search box
  const box = page.locator('main input[placeholder*="earch"], main input[type="search"], main input[aria-label*="earch"]').first();
  if (await box.count()) {
    await page.mouse.wheel(0, -5000);
    await page.waitForTimeout(1500);
    await h.humanType(page, box, args?.keyword ?? 'director');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(5000);
    await h.humanScroll(page, null, 900);
    const c = await grab(page);
    writeFileSync('data/people-probe-kw.html', await page.content());
    log('KEYWORD ' + JSON.stringify({ url: c.url, members: c.members, n: c.n, hidden: c.hidden, cards: c.cards.slice(0, 6) }, null, 1));
  } else log('no employee search box found');
  return { ok: true };
};
