// Phase 0 probe (docs/design/account-assets-spec.md §13): how a company's Posts and Jobs tabs look in the current
// LinkedIn layout. Read-only: opens 2–3 pages of one company, scrolls, records structure to data/probe-company.json.
//   args: { company: 'company/<slug>' }
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../../src/settings.js';
import { browser, rand } from '../../src/net-browse.js';

export default async ({ page, h, log, args = {} }) => {
  const b = await browser('assets');
  await b.check(args);
  const home = `https://www.linkedin.com/${args.company}/`;
  const out = { company: args.company, at: new Date().toISOString() };
  const probe = () => page.evaluate(() => {
    const main = document.querySelector('main') ?? document.body;
    const sels = ['div[role="listitem"]', '[componentkey^="update-card"]', '[data-urn^="urn:li:activity"]', '.feed-shared-update-v2', 'article', '[data-id^="urn:li:activity"]',
      'a[href*="/jobs/view/"]', 'a[href*="/posts/"]', 'a[href*="/feed/update/"]', '[data-testid="expandable-text-box"]', 'button[aria-label^="Open control menu"]'];
    const counts = Object.fromEntries(sels.map((s) => [s, main.querySelectorAll(s).length]));
    const cards = [...main.querySelectorAll('div[role="listitem"], [data-urn^="urn:li:activity"], .feed-shared-update-v2')].slice(0, 3).map((e) => ({
      tag: e.tagName, attrs: [...e.attributes].map((a) => `${a.name}=${a.value.slice(0, 60)}`).slice(0, 6), text: e.innerText.slice(0, 700),
      companyLinks: [...e.querySelectorAll('a[href*="/company/"]')].map((a) => a.href.split('?')[0]).slice(0, 8),
    }));
    const jobs = [...main.querySelectorAll('a[href*="/jobs/view/"]')].slice(0, 8).map((a) => ({ href: a.href.split('?')[0], text: a.innerText.trim().slice(0, 140) }));
    return { url: location.href, title: document.title, counts, cards, jobs, mainText: main.innerText.slice(0, 2500) };
  });
  await b.open(page, h, home + 'posts/?feedView=all', 'other', 'company_posts', args.company);
  await h.sleep(rand(2500, 5000));
  for (let i = 0; i < 3; i++) {
    await h.humanScroll(page, null, rand(700, 1300));
    await h.sleep(rand(1500, 3000));
  }
  out.posts = await probe();
  log(`posts: ${JSON.stringify(out.posts.counts)}`);
  await h.sleep(rand(6000, 15000));
  await b.open(page, h, home + 'jobs/', 'other', 'company_jobs', args.company);
  await h.sleep(rand(2500, 5000));
  await h.humanScroll(page, null, rand(500, 1000));
  out.jobs = await probe();
  log(`jobs: ${out.jobs.url} links ${out.jobs.counts['a[href*="/jobs/view/"]']}`);
  writeFileSync(path.join(root, 'data', 'probe-company.json'), JSON.stringify(out, null, 2));
  return { summary: `probe ${args.company}: posts ${out.posts.counts['div[role="listitem"]']} listitems, jobs links ${out.jobs.counts['a[href*="/jobs/view/"]']}` };
};
