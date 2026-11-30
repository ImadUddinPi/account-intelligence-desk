// Reads the signed-in LinkedIn profile (the one that sends our invitations) so it can be reviewed the way a prospect
// sees it: headline, about, featured, activity, photo, banner, counts. Read-only: opens /in/me/ (your own profile; one
// page view), scrolls like a person and saves the visible text and a few facts to data/own-profile.json.
//   args: { ignoreQuiet: false }
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import { browser, rand } from '../net-browse.js';

export default async ({ page, h, log, args = {} }) => {
  const b = await browser('network');
  let stopped = null;
  try {
    await b.check(args);
    await b.open(page, h, 'https://www.linkedin.com/in/me/', 'other', 'own_profile');
    await h.pause('read');
    for (let i = 0; i < 8; i++) {
      await h.humanScroll(page, null, rand(500, 900));
      await h.sleep(rand(1500, 3500));
    }
    const data = await page.evaluate(() => {
      const main = document.querySelector('main') ?? document.body;
      const text = (sel) => (main.querySelector(sel)?.innerText ?? '').trim();
      const sections = [...main.querySelectorAll('section')].map((s) => (s.querySelector('h2')?.innerText ?? '').trim().split('\n')[0]).filter(Boolean);
      const imgs = [...main.querySelectorAll('img')].map((i) => ({ alt: i.alt ?? '', w: i.naturalWidth, src: (i.src ?? '').slice(0, 80) }));
      return {
        url: location.href.split('?')[0],
        name: text('h1'),
        sections,
        photo: imgs.some((i) => /profile photo|photo of|^$/.test(i.alt) && i.w >= 100 && /profile-displayphoto|displayphoto/.test(i.src)),
        images: imgs.slice(0, 12),
        banner: !!main.querySelector('img[alt*="background" i], img[alt*="banner" i], [class*="background-image"] img'),
        text: main.innerText.replace(/\n{3,}/g, '\n\n').slice(0, 22000),
      };
    });
    writeFileSync(path.join(root, 'data', 'own-profile.json'), JSON.stringify({ at: new Date().toISOString(), ...data }, null, 1));
    log(`own profile read: ${data.name || '(no name found)'}; sections: ${data.sections.join(', ') || 'none seen'}`);
    return { summary: `own profile saved (${data.sections.length} sections)` };
  } catch (e) {
    stopped = b.handle(e, log);
  }
  return { summary: `own profile audit: stopped (${stopped})` };
};
