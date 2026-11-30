// Look up geoIds from the location typeahead. args: { names: ["Pakistan", "Worldwide"] }
import * as li from '../../src/linkedin.js';

export default async ({ page, log, args }) => {
  await li.openSearch(page, { keywords: 'GTM' });
  const out = {};
  for (const n of args?.names ?? ['Pakistan', 'Worldwide']) {
    out[n] = await li.suggestLocations(page, n);
    log(n, JSON.stringify(out[n]));
    await li.closePopups(page);
  }
  return out;
};
