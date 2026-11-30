// Live walkthrough: exercises every control on the Jobs search page once and reports what worked.
// Run with the bridge up:  npm run walkthrough
// Leaves the search with all filters cleared. Never clicks Apply / Save / Follow / Dismiss.
import { writeFileSync } from 'node:fs';

export default async ({ page, h, log }) => {
  const t = Date.now();
  const li = await import(`../linkedin.js?t=${t}`);
  const { S, FILTERS } = await import(`../selectors.js?t=${t}`);
  const report = [];
  const step = async (name, fn) => {
    try {
      const detail = await fn();
      report.push({ name, ok: true, detail });
      log(`OK   ${name}${detail !== undefined ? ' -> ' + JSON.stringify(detail) : ''}`);
    } catch (e) {
      report.push({ name, ok: false, detail: e.message.split('\n')[0] });
      log(`FAIL ${name} -> ${e.message.split('\n')[0]}`);
      await page.keyboard.press('Escape').catch(() => {});
    }
    await h.pause('action');
  };

  // --- text boxes
  await step('open search by URL (keywords)', async () => {
    await li.openSearch(page, { keywords: 'revenue operations' });
    return { results: await li.resultCount(page), location: await li.currentLocation(page) };
  });
  await step('keyword box: type + Enter', async () => {
    await li.typeKeywords(page, 'GTM engineer');
    return { keywords: li.query(page).keywords, results: await li.resultCount(page) };
  });
  await step('keyword box: clear button present', async () => (await li.hittable(page.locator(S.keywordClear))) !== null);

  // --- location
  await step('location: popup + typeahead suggestions', async () => (await li.suggestLocations(page, 'London')).slice(0, 3));
  await step('location: distance slider', async () => {
    const pop = page.locator(S.locationPopup);
    await h.humanClick(page, pop.locator(S.locationClear));
    await li.closePopups(page);
    const p2 = await li.openLocation(page);
    await h.humanClick(page, p2.locator(S.distanceBtn));
    const slider = page.locator(`div[popover]:popover-open ${S.distanceSlider}`).first();
    await slider.waitFor({ timeout: 5000 });
    const before = await slider.inputValue();
    await slider.focus();
    await page.keyboard.press('ArrowRight');
    await h.pause('micro');
    const after = await slider.inputValue();
    const range = await slider.evaluate((e) => ({ min: e.min, max: e.max, step: e.step }));
    await page.keyboard.press('ArrowLeft');
    await h.humanClick(page, page.locator(`div[popover]:popover-open ${S.distanceBack}`).first());
    await li.closePopups(page);
    return { before, after, range };
  });
  await step('location: pick a suggestion (London Area, UK)', async () => {
    const picked = await li.setLocation(page, 'London', 'London Area');
    return { picked, shown: await li.currentLocation(page), geoId: li.query(page).geoId };
  });

  // --- pill dropdowns
  for (const name of S.pillNames) {
    await step(`pill dropdown: ${name}`, async () => {
      const pop = await li.openPill(page, name);
      if (!pop) return 'pill not shown';
      const opts = await pop.locator('input[aria-label]').evaluateAll((is) => is.map((i) => i.getAttribute('aria-label')));
      await li.closePopups(page);
      return opts.slice(0, 12);
    });
  }
  await step('company typeahead', async () => {
    const r = await li.addCompany(page, 'Microsoft');
    await li.closePopups(page); // probe only: do not apply
    return { suggestions: r.suggestions.slice(0, 4), picked: r.picked, checked: r.checked };
  });

  // --- side panel: every option individually
  await step('side panel: open + scroll', async () => {
    const aside = await li.openFilters(page);
    await h.humanScroll(page, aside.locator(S.asideScroll).first(), 700);
    return (await li.readFilters(page)).missing.length ? { missing: (await li.readFilters(page)).missing } : 'all controls present';
  });
  const all = [...FILTERS.datePosted, ...FILTERS.toggles, ...FILTERS.workplaceType, ...FILTERS.experienceLevel, ...FILTERS.employmentType];
  for (const label of all) {
    await step(`option on: ${label}`, async () => {
      const aside = await li.openFilters(page);
      if (!(await li.setOption(page, aside, label, true))) throw new Error('did not turn on');
      return true;
    });
  }
  await step('side panel: Reset clears everything', async () => {
    const aside = await li.openFilters(page);
    await h.humanClick(page, aside.locator(S.reset).first());
    await h.sleep(700);
    return { stillChecked: await aside.locator('input:checked').count() };
  });
  await step('side panel: close button', async () => {
    await li.closeFilters(page);
    return { open: await page.locator(S.aside).count() };
  });

  // --- applying a real combination end to end
  await step('apply combination (Past week + Remote + Full-time)', async () => {
    const r = await li.applyFilters(page, { datePosted: 'Past week', workplaceType: ['Remote'], employmentType: ['Full-time'] });
    const q = li.query(page);
    return { ...r, f_TPR: q.f_TPR, f_SAL: q.f_SAL, results: await li.resultCount(page) };
  });
  await step('read filters back', async () => {
    const f = await li.readFilters(page);
    await li.closeFilters(page);
    return f;
  });

  // --- results list, cards, detail pane, pagination
  await step('results: list cards', async () => {
    const cards = await li.listCards(page);
    return { rendered: cards.length, first: cards[0] };
  });
  await step('results: scroll list', async () => {
    const before = await page.locator(S.resultsList).evaluate((e) => e.scrollTop);
    await li.scrollResults(page, 900);
    return { before, after: await page.locator(S.resultsList).evaluate((e) => Math.round(e.scrollTop)) };
  });
  await step('results: open a card -> detail pane', async () => {
    await page.locator(S.resultsList).evaluate((e) => e.scrollTo({ top: 0, behavior: 'smooth' }));
    await h.pause('action');
    const jobId = await li.openCard(page, 1);
    return { jobId, ...(await li.readDetail(page)) };
  });
  await step('detail: expand description + scroll', async () => {
    const before = (await li.readDetail(page)).descriptionChars;
    await li.expandDescription(page);
    await h.humanScroll(page, page.locator(S.descriptionBox).first(), 600);
    return { before, after: (await li.readDetail(page)).descriptionChars };
  });
  await step('pagination: next page', async () => {
    const pg = await li.pages(page);
    if (pg.length < 2) return 'only one page of results';
    const moved = await li.goToNextPage(page);
    return { moved, pages: pg.length, firstCard: (await li.listCards(page))[0]?.title };
  });

  // --- leave things tidy
  await step('cleanup: clear all filters', async () => {
    const r = await li.resetFilters(page);
    return { ...r, results: await li.resultCount(page) };
  });

  const failed = report.filter((r) => !r.ok);
  log(`\n${report.length - failed.length}/${report.length} steps OK` + (failed.length ? ` — failed: ${failed.map((f) => f.name).join('; ')}` : ''));
  writeFileSync('data/walkthrough-report.json', JSON.stringify({ at: new Date().toISOString(), report }, null, 1));
};
