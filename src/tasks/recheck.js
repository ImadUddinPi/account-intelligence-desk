// Short re-run of the steps that were fixed after the first walkthrough.
export default async ({ page, h, log }) => {
  const t = Date.now();
  const li = await import(`../linkedin.js?t=${t}`);
  const step = async (name, fn) => {
    try {
      log(`OK   ${name} -> ${JSON.stringify(await fn())}`);
    } catch (e) {
      log(`FAIL ${name} -> ${e.message.split('\n')[0]}`);
      await page.keyboard.press('Escape').catch(() => {});
    }
    await h.pause('action');
  };

  await step('open search (keywords + geoId London Area)', async () => {
    await li.openSearch(page, { keywords: 'GTM engineer', geoId: 90009496 });
    return { results: await li.resultCount(page), location: await li.currentLocation(page) };
  });
  await step('pill dropdown: Workplace type', async () => {
    const pop = await li.openPill(page, 'Workplace type');
    const opts = await pop.locator('input[aria-label]').evaluateAll((is) => is.map((i) => i.getAttribute('aria-label')));
    await li.closePopups(page);
    return opts;
  });
  await step('company: typeahead pick + show results', async () => {
    const r = await li.addCompany(page, 'Salesforce');
    await li.showPillResults(page, r.pop);
    return { picked: r.picked, checked: r.checked, results: await li.resultCount(page), query: li.query(page) };
  });
  await step('results: open a card -> detail pane', async () => {
    const cards = await li.listCards(page);
    const jobId = await li.openCard(page, Math.min(1, cards.length - 1));
    return { cards: cards.length, jobId, ...(await li.readDetail(page)) };
  });
  await step('detail: expand description', async () => {
    const before = (await li.readDetail(page)).descriptionChars;
    await li.expandDescription(page);
    return { before, after: (await li.readDetail(page)).descriptionChars };
  });
  await step('cleanup: back to an unfiltered search', async () => {
    await li.openSearch(page, { keywords: 'GTM engineer', geoId: 90009496 });
    return { results: await li.resultCount(page), filters: await li.readFilters(page) };
  });
  await step('pagination: next page', async () => {
    await li.closeFilters(page);
    const moved = await li.goToNextPage(page);
    return { moved, pages: (await li.pages(page)).length, firstCard: (await li.listCards(page))[0]?.title };
  });
};
