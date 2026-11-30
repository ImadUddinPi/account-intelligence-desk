// Driver for LinkedIn Jobs search: keywords, location, every filter, results list, pagination, detail pane.
// Only navigates, filters and reads. Never clicks Apply / Save / Follow / Dismiss.
import { S, FILTERS, SEARCH_URL } from './selectors.js';
import { pause, humanClick, humanType, humanScroll, sleep } from './human.js';

const OPEN_POPOVER = 'div[popover]:popover-open';

/** Of several matches, return the one actually on top at its own centre (skips hidden duplicate rows). */
export async function hittable(locator) {
  const n = await locator.count();
  for (let i = 0; i < n; i++) {
    const ok = await locator.nth(i).evaluate((e) => {
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height) return false;
      const t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return !!t && (e === t || e.contains(t) || t.contains(e));
    });
    if (ok) return locator.nth(i);
  }
  return null;
}

const settle = async (page, ms = 2500) => {
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await sleep(ms);
};

export const query = (page) => Object.fromEntries(new URL(page.url()).searchParams);

// ---------------------------------------------------------------- search + location
/** Open a search by URL. geoId/distance(miles) are optional. */
export async function openSearch(page, { keywords, geoId, distance, datePosted } = {}) {
  const u = new URL(SEARCH_URL);
  if (keywords) u.searchParams.set('keywords', keywords);
  if (geoId) u.searchParams.set('geoId', String(geoId));
  if (distance) u.searchParams.set('distance', Number(distance).toFixed(1));
  const tpr = { 'Past 24 hours': 'r86400', 'Past week': 'r604800', 'Past month': 'r2592000' }[datePosted];
  if (tpr) u.searchParams.set('f_TPR', tpr);
  await page.goto(u.toString(), { waitUntil: 'domcontentloaded' });
  await settle(page, 3000);
  await pause('read');
}

/** Type keywords into the header search box like a person and press Enter. */
export async function typeKeywords(page, keywords) {
  const box = await hittable(page.locator(S.keywordInput));
  await humanType(page, box, keywords);
  await page.keyboard.press('Enter');
  await settle(page, 3000);
  await pause('read');
}

export async function openLocation(page) {
  if (await page.locator(S.locationPopup).count()) return page.locator(S.locationPopup);
  await humanClick(page, await hittable(page.locator(S.locationBtn)));
  await page.locator(S.locationPopup).waitFor({ timeout: 8000 });
  return page.locator(S.locationPopup);
}

/** Type a location and return typeahead suggestions [{label, geoId}] without choosing one. */
export async function suggestLocations(page, text) {
  const pop = await openLocation(page);
  await humanType(page, pop.locator(S.locationText), text);
  await sleep(1800);
  return page.locator(S.locationSuggestions).evaluateAll((as) =>
    as.map((a) => ({ label: a.innerText.replace(/\s+/g, ' ').trim(), geoId: new URL(a.href).searchParams.get('geoId') })).filter((x) => x.geoId)
  );
}

/** Set location through the UI: type, then click the suggestion matching `pick` (or the first). */
export async function setLocation(page, text, pick) {
  const list = await suggestLocations(page, text);
  if (!list.length) throw new Error(`no location suggestions for "${text}"`);
  const want = (pick && list.find((l) => l.label.toLowerCase().includes(pick.toLowerCase()))) || list[0];
  await humanClick(page, page.locator(S.locationSuggestions).filter({ hasText: want.label }).first());
  await settle(page, 3000);
  return want;
}

export async function closePopups(page) {
  for (let i = 0; i < 3; i++) {
    if (!(await page.locator(OPEN_POPOVER).count())) break;
    await page.keyboard.press('Escape');
    await pause('micro');
  }
}

/** e.g. "Islamabad (40 km)" or "London Area, United Kingdom" (regions carry no distance). */
export const currentLocation = (page) =>
  page.locator('[aria-label^="Location "]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label').replace(/^Location /, '').trim()).find(Boolean) ?? null);

// ---------------------------------------------------------------- filters (side panel)
export async function openFilters(page) {
  const aside = page.locator(S.aside);
  if (await aside.count()) return aside;
  await closePopups(page);
  const btn = await hittable(page.locator(S.allFiltersBtn));
  if (!btn) throw new Error('All filters button not reachable');
  await humanClick(page, btn);
  await aside.waitFor({ timeout: 8000 });
  await pause('micro');
  return aside;
}

export async function closeFilters(page) {
  const aside = page.locator(S.aside);
  if (!(await aside.count())) return;
  await humanClick(page, aside.locator(S.asideClose).first());
  await sleep(600);
}

/** Tick/untick one control inside a container by its aria-label. Returns the final state. */
export async function setOption(page, container, label, want = true) {
  const input = container.locator(S.option(label)).first();
  if (!(await input.count())) throw new Error(`filter option not found: ${label}`);
  if ((await input.isChecked()) === want) return want;
  await input.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await pause('micro');
  // the <input> itself is visually hidden; its wrapper / sibling label is the real click target
  for (const target of [input.locator('xpath=..'), input.locator('xpath=following-sibling::label[1]'), input.locator('xpath=../..')]) {
    if (!(await target.count())) continue;
    const box = await target.first().boundingBox();
    if (!box || !box.width) continue;
    await humanClick(page, target.first());
    await sleep(400);
    if ((await input.isChecked()) === want) return want;
  }
  return input.isChecked();
}

/** Read every filter's state from the side panel. */
export async function readFilters(page) {
  const aside = await openFilters(page);
  return aside.evaluate((d, F) => {
    const on = (l) => !!d.querySelector(`input[aria-label="${l}"]`)?.checked;
    const present = (l) => !!d.querySelector(`input[aria-label="${l}"]`);
    const pick = (arr) => arr.filter(on);
    return {
      datePosted: F.datePosted.find(on) ?? null,
      toggles: Object.fromEntries(F.toggles.map((t) => [t, on(t)])),
      workplaceType: pick(F.workplaceType),
      experienceLevel: pick(F.experienceLevel),
      employmentType: pick(F.employmentType),
      missing: [...F.datePosted, ...F.toggles, ...F.workplaceType, ...F.experienceLevel, ...F.employmentType].filter((l) => !present(l)),
    };
  }, FILTERS);
}

/**
 * Apply a full filter spec in one pass through the side panel, then "Show results".
 * spec: { datePosted, easyApply, under10Applicants, inMyNetwork, verified, workplaceType[], experienceLevel[], employmentType[] }
 * Anything omitted is cleared (the panel is reset first) so the result always equals the spec.
 */
export async function applyFilters(page, spec = {}) {
  const aside = await openFilters(page);
  const reset = aside.locator(S.reset).first();
  if (await reset.isEnabled()) {
    await humanClick(page, reset);
    await sleep(700);
  }
  const want = [];
  if (spec.datePosted) want.push(spec.datePosted);
  if (spec.easyApply) want.push('Easy Apply');
  if (spec.under10Applicants) want.push('Under 10 applicants');
  if (spec.inMyNetwork) want.push('In my network');
  if (spec.verified) want.push('Verified');
  want.push(...(spec.workplaceType ?? []), ...(spec.experienceLevel ?? []), ...(spec.employmentType ?? []));
  const failed = [];
  for (const label of want) if (!(await setOption(page, aside, label, true))) failed.push(label);
  await humanClick(page, aside.locator(S.showResults).first());
  await settle(page, 3500);
  if (await page.locator(S.aside).count()) await closeFilters(page);
  return { applied: want.filter((l) => !failed.includes(l)), failed };
}

export async function resetFilters(page) {
  return applyFilters(page, {});
}

// ---------------------------------------------------------------- filters (pill dropdowns)
export async function openPill(page, name) {
  await closePopups(page);
  const pill = await hittable(page.locator(S.pill(name)));
  if (!pill) return null; // LinkedIn hides a pill once that filter has a value, or when the row overflows
  await humanClick(page, pill);
  await sleep(900);
  return page.locator(OPEN_POPOVER).filter({ has: page.locator(S.reset) }).first();
}

/** Filter by company via the Company pill: type a name, tick the matching suggestion, show results. */
export async function addCompany(page, name) {
  const pop = await openPill(page, 'Company');
  if (!pop) throw new Error('Company pill not available');
  await humanType(page, pop.locator(S.companyTypeahead), name);
  const options = page.locator(S.companyOptions);
  await options.first().waitFor({ timeout: 8000 });
  await pause('micro');
  const labels = await options.evaluateAll((os) => os.map((o) => o.innerText.replace(/\s+/g, ' ').trim()));
  const i = Math.max(0, labels.findIndex((l) => l.toLowerCase().startsWith(name.toLowerCase())));
  await humanClick(page, options.nth(i));
  await sleep(900);
  const checked = await pop.locator('input[type=checkbox]:checked').evaluateAll((is) => is.map((x) => x.getAttribute('aria-label')));
  return { pop, suggestions: labels, picked: labels[i], checked };
}

/** Apply whatever is ticked in an open pill dropdown. */
export async function showPillResults(page, pop) {
  await humanClick(page, pop.locator(S.showResults).first());
  await settle(page, 3500);
}

// ---------------------------------------------------------------- results
/** "34", "99+", or "0"; null if the counter has not rendered. */
export async function resultCount(page) {
  const read = () =>
    page.evaluate(() => {
      for (const p of document.querySelectorAll('p')) {
        const m = !p.children.length && p.innerText.trim().match(/^([\d,]+\+?)\s+results?$/);
        if (m) return m[1];
      }
      return null;
    });
  for (let i = 0; i < 10; i++) {
    const v = await read();
    if (v !== null) return v;
    await sleep(700);
  }
  return null;
}

/** Cards currently rendered in the list, each with LinkedIn's job id (read from the card wrapper, no click needed). */
export async function listCards(page) {
  return page.locator(S.card).evaluateAll((els) =>
    els
      .filter((e) => e.getBoundingClientRect().height > 60)
      .map((e, i) => {
        const ps = [...e.querySelectorAll('p')].map((p) => (p.querySelector('span[aria-hidden]')?.innerText ?? p.innerText).replace(/\s+/g, ' ').trim()).filter((s) => s && s !== '·');
        const wrap = e.closest('[componentkey^="job-card-component-ref-"]');
        const posted = ps.find((s) => /\bago$|^just now$/i.test(s)) ?? null;
        return {
          index: i,
          jobId: wrap ? wrap.getAttribute('componentkey').replace('job-card-component-ref-', '') : null,
          title: (ps[0] ?? '').replace(/\s*\(Verified job\)\s*$/i, ''),
          company: ps[1] ?? null,
          location: ps[2] ?? null,
          posted,
          lines: ps.slice(1),
        };
      })
  );
}

/** Scroll the lazy list to the bottom in uneven steps so every card on the page is rendered. */
export async function loadAllCards(page) {
  const list = page.locator(S.resultsList);
  for (let i = 0; i < 12; i++) {
    const { top, max } = await list.evaluate((e) => ({ top: e.scrollTop, max: e.scrollHeight - e.clientHeight }));
    if (top >= max - 5) break;
    await humanScroll(page, list, 500 + Math.random() * 700);
  }
}

/** Open the card with this job id and wait until the detail pane shows that job. */
export async function openCardById(page, jobId) {
  const card = page.locator(`[componentkey="job-card-component-ref-${jobId}"] div[role=button]`).first();
  if (!(await card.count())) return false;
  await card.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  await pause('micro');
  await humanClick(page, card);
  const shown = await page
    .waitForFunction(
      ({ sel, id, box }) => [...document.querySelectorAll(sel)].some((a) => a.innerText.trim() && a.href.includes(`/jobs/view/${id}`)) && (document.querySelector(box)?.innerText.length ?? 0) > 0,
      { sel: S.detailTitleLink, id: jobId, box: S.descriptionBox },
      { timeout: 12000 }
    )
    .then(() => true)
    .catch(() => false);
  return shown;
}

export async function scrollResults(page, px = 1400) {
  await humanScroll(page, page.locator(S.resultsList), px);
}

/** Click the nth rendered card and wait for the detail pane to switch. Returns the job id. */
export async function openCard(page, index) {
  const cards = page.locator(S.card);
  const idxs = await cards.evaluateAll((els) => els.map((e, i) => (e.getBoundingClientRect().height > 60 ? i : -1)).filter((i) => i >= 0));
  const before = query(page).currentJobId;
  await humanClick(page, cards.nth(idxs[index]));
  await page.waitForFunction((b) => new URL(location.href).searchParams.get('currentJobId') !== b, before, { timeout: 8000 }).catch(() => {});
  await pause('read');
  return query(page).currentJobId ?? null;
}

export async function pages(page) {
  return page.locator(S.pageButtons).evaluateAll((bs) => bs.map((b) => ({ n: Number(b.innerText.trim()), current: b.getAttribute('aria-current') === 'true' || b.getAttribute('aria-current') === 'page' })));
}

export async function goToNextPage(page) {
  await page.locator(S.resultsList).evaluate((e) => e.scrollTo({ top: e.scrollHeight, behavior: 'smooth' }));
  await pause('action');
  const next = page.locator(S.nextPage).first();
  if (!(await next.count()) || !(await next.isEnabled())) return false;
  await humanClick(page, next);
  await settle(page, 3000);
  await page.locator(S.card).first().waitFor({ timeout: 10000 }).catch(() => {});
  return true;
}

// ---------------------------------------------------------------- detail pane
export async function expandDescription(page) {
  const btn = page.locator(S.expandBtn).first();
  if (await btn.count()) await humanClick(page, btn);
}

/** Everything the detail pane offers for the open job, including the full description text. */
export async function readDetail(page) {
  return page.evaluate(
    ({ S, F }) => {
      const t = (el) => (el ? el.innerText.replace(/\s+/g, ' ').trim() : null);
      const link = [...document.querySelectorAll(S.detailTitleLink)].find((a) => a.innerText.trim());
      if (!link) return null;
      let hdr = link;
      while (hdr.parentElement && !hdr.querySelector('button[aria-label="Save the job"], button[aria-label^="Unsave"]')) hdr = hdr.parentElement;
      const facts = [...hdr.querySelectorAll('span, p')].filter((e) => !e.children.length && e.innerText.trim()).map((e) => e.innerText.trim());
      const applyEl = [...hdr.querySelectorAll('a, button')].find((e) => /apply/i.test(e.getAttribute('aria-label') || ''));
      const desc = document.querySelector(S.descriptionBox);
      const companyA = hdr.querySelector('a[href*="/company/"]');
      let applyUrl = null;
      if (applyEl?.href) {
        try {
          applyUrl = new URL(applyEl.href).searchParams.get('url') ?? applyEl.href;
        } catch {
          applyUrl = applyEl.href;
        }
      }
      return {
        jobId: (link.href.match(/\/jobs\/view\/(\d+)/) || [])[1] ?? null,
        title: t(link),
        url: link.href.split('?')[0],
        company: (document.querySelector(S.detailCompany)?.getAttribute('aria-label') || '').replace(/^Company, |\.$/g, '') || t(companyA),
        companyUrl: companyA ? companyA.href.replace(/\/life\/?$/, '/') : null,
        location: facts.find((f) => !/applicant|clicked apply|review time|ago$|promoted|reposted/i.test(f) && f !== t(link) && f !== t(companyA)) ?? null,
        applicants: facts.find((f) => /applicant|clicked apply/i.test(f)) ?? null,
        workplaceType: facts.find((f) => F.workplaceType.includes(f)) ?? null,
        employmentType: facts.find((f) => F.employmentType.includes(f)) ?? null,
        easyApply: /easy apply/i.test(applyEl?.getAttribute('aria-label') || ''),
        applyUrl,
        description: desc ? desc.innerText.replace(/\n{3,}/g, '\n\n').replace(/\s*…\s*more\s*$/, '').trim() : null,
        descriptionChars: desc ? desc.innerText.length : 0,
      };
    },
    { S: { detailTitleLink: S.detailTitleLink, descriptionBox: S.descriptionBox, detailCompany: S.detailCompany }, F: FILTERS }
  );
}