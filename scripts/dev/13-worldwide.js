// Check which "anywhere" locations LinkedIn accepts and whether the Remote filter sticks.
import * as li from '../../src/linkedin.js';

export default async ({ page, log, args }) => {
  const out = {};
  for (const [name, geoId] of Object.entries(args?.geos ?? { worldwide: 92000000, emea: 91000007, eu: 91000000, apac: 91000003, us: 103644278 })) {
    await li.openSearch(page, { keywords: 'GTM engineer', geoId, datePosted: 'Past 24 hours' });
    const f = await li.applyFilters(page, { datePosted: 'Past 24 hours', workplaceType: ['Remote'] });
    out[name] = { location: await li.currentLocation(page), count: await li.resultCount(page), failed: f.failed, url: page.url() };
    log(name, JSON.stringify(out[name]));
  }
  for (const n of args?.names ?? ['Worldwide', 'Remote', 'Anywhere', 'EMEA', 'Asia']) {
    out['suggest:' + n] = await li.suggestLocations(page, n);
    log(n, JSON.stringify(out['suggest:' + n]));
    await li.closePopups(page);
  }
  return out;
};
