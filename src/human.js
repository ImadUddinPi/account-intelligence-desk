// Randomised, deliberately uneven pacing between browser events.
import { settings } from './settings.js';
import { hits, isLightpanda, scrollOwn } from './lightpanda.js';

const rand = (min, max) => min + Math.random() * (max - min);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Sleep for a random duration of the given kind; sometimes adds an "awkward" long pause. */
export async function pause(kind = 'action') {
  const d = settings.delays;
  const [min, max] = d[kind] ?? d.action;
  let ms = rand(min, max);
  if (kind !== 'micro' && Math.random() < d.awkwardChance) ms += rand(...d.awkward);
  await sleep(ms);
  return Math.round(ms);
}

/** Move the mouse to an element along a few uneven steps, hesitate, then click. */
export async function humanClick(page, locator) {
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  await pause('micro');
  const box = await locator.boundingBox();
  const rough = await isLightpanda(page);
  if (box) {
    const x = box.x + box.width * rand(0.25, 0.75);
    const y = box.y + box.height * rand(0.3, 0.7);
    await page.mouse.move(x + rand(-90, 90), y + rand(-60, 60), { steps: Math.round(rand(4, 9)) });
    await pause('micro');
    await page.mouse.move(x, y, { steps: Math.round(rand(6, 14)) });
    await pause('micro');
    // Lightpanda's layout is rough: when the point is not on the element, the element itself is clicked, never what lies there
    if (!rough || (await hits(locator, x, y))) await page.mouse.click(x, y, { delay: Math.round(rand(40, 140)) });
    else {
      await locator.focus().catch(() => {});
      await locator.dispatchEvent('click');
    }
  } else if (rough) {
    await locator.dispatchEvent('click');
  } else {
    await locator.click();
  }
  await pause('action');
}

/** Type text one character at a time with uneven gaps and the odd mid-word stall. */
export async function humanType(page, locator, text, { clear = true } = {}) {
  await humanClick(page, locator);
  if (clear) {
    await page.keyboard.press('Control+A');
    await pause('micro');
    await page.keyboard.press('Delete');
    await pause('micro');
  }
  const [min, max] = settings.delays.typingPerChar;
  for (const ch of text) {
    await page.keyboard.type(ch);
    await sleep(rand(min, max));
    if (Math.random() < 0.06) await sleep(rand(400, 1300));
  }
  await pause('action');
}

/** Scroll a scrollable element (or the page) in uneven wheel bursts; less than nothing goes up, and stops at the top. */
export async function humanScroll(page, locator, totalPx = 1200) {
  if (locator) {
    const box = await locator.boundingBox();
    if (box) await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 300), { steps: 7 });
  } else {
    // on some LinkedIn pages <main> scrolls and the page does not: the wheel does nothing unless the mouse is over it
    const at = await page.evaluate(() => {
      const m = document.querySelector('main');
      if (!m || m.scrollHeight <= m.clientHeight + 50 || !/auto|scroll/.test(getComputedStyle(m).overflowY)) return null;
      const r = m.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 300) };
    }).catch(() => null);
    if (at) await page.mouse.move(at.x + rand(-60, 60), at.y + rand(-40, 40), { steps: 7 });
  }
  let done = 0;
  const way = totalPx < 0 ? -1 : 1;
  const own = locator && (await isLightpanda(page));
  const turn = (dy) => (own ? scrollOwn(locator, dy) : page.mouse.wheel(0, dy));
  const above = () => locator.evaluate((e) => { while (e && !(e.scrollHeight > e.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; return e?.scrollTop ?? 0; }).catch(() => 1);
  while (done < Math.abs(totalPx)) {
    if (way < 0 && locator && (await above()) <= 0) break;
    const step = Math.round(rand(140, 520));
    await turn(way * step);
    done += step;
    await sleep(rand(180, 900));
    if (Math.random() < 0.12) {
      await turn(-way * Math.round(rand(60, 200))); // small scroll-back
      await sleep(rand(500, 1600));
    }
  }
  await pause('action');
}
