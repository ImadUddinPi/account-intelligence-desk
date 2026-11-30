// Explore LinkedIn's company search results and a company "About" page: result cards, links, filter pills,
// pagination, and the About fields (website, industry, size, HQ, specialties).
import { writeFileSync } from 'node:fs';

export default async ({ page, log, h, args }) => {
  const u = new URL('https://www.linkedin.com/search/results/companies/');
  u.searchParams.set('keywords', args?.q ?? 'conference organiser');
  u.searchParams.set('companyHqGeo', JSON.stringify([args?.geo ?? '101165590']));
  if (args?.industry !== null) u.searchParams.set('industryCompanyVertical', JSON.stringify([args?.industry ?? '110']));
  await page.goto(u.toString(), { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(5000 + Math.random() * 2000);
  await h.pause('read');
  for (let i = 0; i < 3; i++) {
    await page.mouse.wheel(0, 500 + Math.random() * 500);
    await page.waitForTimeout(1200 + Math.random() * 1500);
  }
  const info = await page.evaluate(() => {
    const attrs = new Map();
    for (const el of document.querySelectorAll('[data-view-name],[componentkey],[data-testid],[data-chameleon-result-urn]')) {
      for (const a of ['data-view-name', 'data-testid']) {
        const v = el.getAttribute(a);
        if (v) attrs.set(a + '=' + v, (attrs.get(a + '=' + v) ?? 0) + 1);
      }
      const ck = el.getAttribute('componentkey');
      if (ck) attrs.set('ck=' + ck.replace(/[0-9a-f-]{8,}|\d{4,}/gi, '#').slice(0, 60), (attrs.get('ck=' + ck.replace(/[0-9a-f-]{8,}|\d{4,}/gi, '#').slice(0, 60)) ?? 0) + 1);
    }
    const companyLinks = [...document.querySelectorAll('a[href*="/company/"]')].slice(0, 30).map((a) => ({ href: a.href, text: a.innerText.trim().slice(0, 80) }));
    const listItems = [...document.querySelectorAll('[role="listitem"], li')].filter((li) => li.querySelector('a[href*="/company/"]')).slice(0, 4).map((li) => ({ tag: li.tagName, role: li.getAttribute('role'), ck: li.getAttribute('componentkey'), cls: li.className?.toString().slice(0, 80), text: li.innerText.slice(0, 600) }));
    const buttons = [...document.querySelectorAll('button, [role=button]')].map((b) => (b.getAttribute('aria-label') || b.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60)).filter(Boolean).slice(0, 80);
    return { url: location.href, title: document.title, attrs: [...attrs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 50), companyLinks, listItems, buttons, bodyStart: document.body.innerText.slice(0, 2500) };
  });
  writeFileSync('data/companies-probe.html', await page.content());
  log(JSON.stringify(info, null, 1));

  // one About page
  const first = info.companyLinks.find((l) => /\/company\/[^/]+\/?$/.test(l.href.split('?')[0]))?.href.split('?')[0];
  if (first && args?.about !== false) {
    await h.pause('read');
    await page.goto(first.replace(/\/?$/, '/about/'), { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(5000 + Math.random() * 2000);
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(2000);
    const about = await page.evaluate(() => ({
      url: location.href,
      dts: [...document.querySelectorAll('dt')].map((d) => [d.innerText.trim(), d.nextElementSibling?.innerText.trim().slice(0, 200)]),
      ext: [...document.querySelectorAll('a[href]')].map((a) => a.href).filter((h) => !/linkedin\.com|^javascript/.test(h)).slice(0, 20),
      body: document.querySelector('main')?.innerText.slice(0, 3000),
    }));
    writeFileSync('data/company-about-probe.html', await page.content());
    log(JSON.stringify(about, null, 1));
  }
  return { ok: true };
};
