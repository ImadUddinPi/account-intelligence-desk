// Which LinkedIn industry does each industryCompanyVertical id select? Opens a company search per id and reads
// the filter pill text (paced like a person: pauses and a scroll between pages).
export default async ({ page, log, h, args }) => {
  const ids = args?.ids ?? ['80', '1862', '98', '30', '28', '31', '126', '33', '39', '2194', '82', '90'];
  const out = {};
  for (const id of ids) {
    const u = new URL('https://www.linkedin.com/search/results/companies/');
    u.searchParams.set('keywords', args?.q ?? 'events');
    u.searchParams.set('industryCompanyVertical', JSON.stringify([id]));
    await page.goto(u.toString(), { waitUntil: 'domcontentloaded' });
    await h.sleep(4000 + Math.random() * 4000);
    await page.mouse.wheel(0, 300 + Math.random() * 500);
    await h.sleep(1500 + Math.random() * 3000);
    const r = await page.evaluate(() => {
      const t = document.querySelector('main')?.innerText ?? '';
      const lines = t.split('\n').map((s) => s.trim()).filter(Boolean);
      const i = lines.indexOf('Companies');
      return { pills: lines.slice(i + 1, i + 5), total: (t.match(/([\d,]+)\s+results?/) ?? [])[1] ?? null };
    });
    out[id] = r;
    log(`${id}: ${r.pills.join(' | ')} — ${r.total ?? 0} results`);
    await h.sleep(8000 + Math.random() * 15000);
  }
  return out;
};
