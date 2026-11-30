// node scripts/probe.js [url] [outName]
// Dumps the interactive elements + scrollable containers of the page in our tab to data/<outName>.json
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { connect } from '../src/browser.js';
import { ownTab } from '../src/tab.js';
import { root } from '../src/settings.js';

const url = process.argv[2] && process.argv[2] !== '-' ? process.argv[2] : undefined;
const out = process.argv[3] ?? 'probe';
const { browser, context } = await connect();
const page = await ownTab(context, url);
await page.waitForLoadState('domcontentloaded');
await page.waitForTimeout(3500);

const dump = await page.evaluate(() => {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const txt = (el) => (el.innerText || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const attrs = (el) => {
    const o = {};
    for (const a of ['id', 'name', 'type', 'role', 'aria-label', 'aria-expanded', 'aria-haspopup', 'aria-checked', 'aria-selected', 'aria-controls', 'placeholder', 'data-testid', 'data-view-name', 'componentkey', 'href', 'for', 'value']) {
      const v = el.getAttribute(a);
      if (v) o[a] = v.slice(0, 140);
    }
    return o;
  };
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
  };
  const interactive = [...document.querySelectorAll('input, textarea, select, button, [role=button], [role=combobox], [role=radio], [role=checkbox], [role=switch], [role=tab], [role=option], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], label, a[href*="/jobs/"]')]
    .filter(vis)
    .map((el) => ({ tag: el.tagName.toLowerCase(), text: txt(el), ...attrs(el), rect: rect(el), cls: (el.className?.toString() || '').slice(0, 60) }));
  const scrollables = [...document.querySelectorAll('*')]
    .filter((el) => {
      const s = getComputedStyle(el);
      return /(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 40 && vis(el);
    })
    .map((el) => ({ tag: el.tagName.toLowerCase(), ...attrs(el), rect: rect(el), scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, cls: (el.className?.toString() || '').slice(0, 60), children: el.children.length }));
  const dialogs = [...document.querySelectorAll('[role=dialog], dialog[open]')].filter(vis).map((el) => ({ ...attrs(el), rect: rect(el), text: txt(el) }));
  const landmarks = [...document.querySelectorAll('main, [role=main], header, nav, aside, section[aria-label], [role=region], [role=list], ul')]
    .filter(vis)
    .slice(0, 60)
    .map((el) => ({ tag: el.tagName.toLowerCase(), ...attrs(el), rect: rect(el), children: el.children.length }));
  return { url: location.href, title: document.title, viewport: [innerWidth, innerHeight], interactive, scrollables, dialogs, landmarks };
});

mkdirSync(path.join(root, 'data'), { recursive: true });
const file = path.join(root, 'data', `${out}.json`);
writeFileSync(file, JSON.stringify(dump, null, 1));
console.log(dump.url, '|', dump.title);
console.log(`interactive=${dump.interactive.length} scrollables=${dump.scrollables.length} dialogs=${dump.dialogs.length} -> ${file}`);
const brief = (e) => `${e.tag}${e.role ? `[${e.role}]` : ''}${e.type ? `(${e.type})` : ''} "${e.text || e['aria-label'] || e.placeholder || ''}"${e['aria-label'] && e.text ? ` aria="${e['aria-label']}"` : ''}${e['data-testid'] ? ` tid=${e['data-testid']}` : ''}${e['data-view-name'] ? ` view=${e['data-view-name']}` : ''}${e.id ? ` #${e.id}` : ''} @${e.rect.join(',')}`;
for (const e of dump.interactive.filter((e) => !(e.tag === 'a')).slice(0, 120)) console.log('  ', brief(e));
console.log('links to /jobs/:', dump.interactive.filter((e) => e.tag === 'a').length);
console.log('SCROLLABLES');
for (const s of dump.scrollables) console.log('  ', JSON.stringify(s));
console.log('DIALOGS', JSON.stringify(dump.dialogs));
await browser.close();
