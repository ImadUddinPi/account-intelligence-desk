// Our own dedicated tab, remembered by CDP target id (data/tab.json) so we never hijack the user's tabs.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { pause } from './human.js';
import { root, settings } from './settings.js';

const file = path.join(root, 'data', 'tab.json');

export async function targetId(context, page) {
  const s = await context.newCDPSession(page);
  const { targetInfo } = await s.send('Target.getTargetInfo');
  await s.detach().catch(() => {});
  return targetInfo.targetId;
}

export async function ownTab(context, url) {
  const saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).targetId : null;
  if (saved) {
    for (const p of context.pages()) {
      if ((await targetId(context, p).catch(() => null)) !== saved) continue;
      if (url && p.url() !== url) {
        await p.goto(url, { waitUntil: 'domcontentloaded' });
        await pause('read');
      }
      return p;
    }
  }
  const page = await context.newPage();
  await page.goto(url ?? settings.linkedin.jobsUrl, { waitUntil: 'domcontentloaded' });
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ targetId: await targetId(context, page) }));
  await pause('read');
  return page;
}
