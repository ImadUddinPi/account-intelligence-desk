// What a job child does: connect Playwright to the broker's endpoint, use the tab it is shown, report what it saw.
//   node job.mjs <endpoint> [--extra]     (--extra: also wait for an allowed second tab, try what must be refused,
//                                           and report what happens when the tab is closed under it)
import { chromium } from '../../../node_modules/playwright-core/index.mjs';
const endpoint = process.argv[2];
const extra = process.argv.includes('--extra');
const t0 = performance.now();
const browser = await chromium.connectOverCDP(endpoint, { timeout: 30000 });
const context = browser.contexts()[0];
const page = context.pages()[0]; // the broker shows the system's own tab first
const out = { connectMs: Math.round(performance.now() - t0), pages: context.pages().length };
if (!extra) {
  const html = '<title>spike-tab</title><main><button aria-label="Go now">Go</button><input placeholder="type here"></main><script>document.querySelector("button").onclick=()=>window.clicked=(window.clicked||0)+1</script>';
  await page.goto('data:text/html,' + encodeURIComponent(html) + '#spike-tab', { waitUntil: 'domcontentloaded' });
  const box = await page.locator('main button:has-text("Go")').first().boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { delay: 40 });
  out.clicked = await page.evaluate(() => window.clicked);
  const input = page.locator('input[placeholder*="type"]').first();
  await input.click();
  for (const ch of 'héllo') await page.keyboard.type(ch);
  await page.keyboard.press('Control+A');
  out.typed = await input.inputValue();
  out.bigMessageChars = (await page.evaluate(() => 'x'.repeat(3_000_000))).length;
} else {
  await new Promise((r) => setTimeout(r, 1800));
  out.pagesAfterWait = context.pages().map((p) => p.url().replace(/^data:.*#/, 'data:#').slice(0, 40));
  const tryIt = async (name, f) => { try { await f(); out[name] = 'ALLOWED (unexpected)'; } catch (e) { out[name] = 'refused'; } };
  await tryIt('browserSession', () => browser.newBrowserCDPSession());
  await tryIt('pageSession', () => context.newCDPSession(page));
  await tryIt('newPage', () => Promise.race([context.newPage(), new Promise((_, no) => setTimeout(() => no(new Error('no answer')), 4000))]));
  process.send?.('close-my-tab');
  await new Promise((r) => setTimeout(r, 2500));
  try { await page.evaluate(() => 1); out.afterTabClosed = 'still works (unexpected)'; } catch (e) { out.afterTabClosed = e.message.split('\n')[0]; }
}
const objs = chromium._connection?._objects;
if (objs) { out.objects = {}; for (const o of objs.values()) if (/^(Page|Frame|Request|Response|Worker)$/.test(o._type)) out.objects[o._type] = (out.objects[o._type] ?? 0) + 1; }
const m = process.memoryUsage();
out.rssMB = Math.round(m.rss / 1048576);
out.heapMB = Math.round(m.heapUsed / 1048576);
await browser.close().catch(() => {});
console.log(JSON.stringify(out));
process.exit(0);
