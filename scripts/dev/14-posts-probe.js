// Explore LinkedIn's post (content) search page: URL params, result containers, text, author, links.
import { writeFileSync } from 'node:fs';

export default async ({ page, log, h, args }) => {
  const u = new URL('https://www.linkedin.com/search/results/content/');
  u.searchParams.set('keywords', args?.q ?? '"GTM engineer" "meetings booked"');
  u.searchParams.set('datePosted', '"past-month"');
  u.searchParams.set('sortBy', '"relevance"');
  await page.goto(u.toString(), { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(6000);
  await h.pause('read');
  for (let i = 0; i < 3; i++) {
    await page.mouse.wheel(0, 900 + Math.random() * 600);
    await page.waitForTimeout(1500 + Math.random() * 1500);
  }
  const info = await page.evaluate(() => {
    const attrs = new Map();
    for (const el of document.querySelectorAll('[data-urn],[data-id],[data-view-name],[componentkey],[data-testid]')) {
      for (const a of ['data-view-name', 'data-testid']) {
        const v = el.getAttribute(a);
        if (v) attrs.set(a + '=' + v, (attrs.get(a + '=' + v) ?? 0) + 1);
      }
      const urn = el.getAttribute('data-urn') || el.getAttribute('data-id');
      if (urn) attrs.set('urn:' + urn.split(':').slice(0, 3).join(':'), (attrs.get('urn:' + urn.split(':').slice(0, 3).join(':')) ?? 0) + 1);
    }
    const links = [...document.querySelectorAll('a[href*="/feed/update/"], a[href*="/posts/"]')].slice(0, 10).map((a) => a.href);
    return {
      url: location.href,
      title: document.title,
      attrs: [...attrs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60),
      links,
      bodyStart: document.body.innerText.slice(0, 3000),
    };
  });
  writeFileSync('data/posts-probe.html', await page.content());
  log(JSON.stringify(info, null, 1));
  return { ok: true };
};
