// What differs when a login's browser is Lightpanda (docs/design/lightpanda.md). It lays a page out only roughly: a list that
// scrolls in other browsers comes out as one that cannot, so the wheel moves nothing, and a point on the screen can fall on
// another element than the one meant. Everything here does nothing in any other browser.
import { readdirSync, readFileSync } from 'node:fs';

/** the server on this port and what it holds, in MB (its share of memory), or null. Linux only */
export function serverOn(port) {
  try {
    for (const pid of readdirSync('/proc').filter((p) => /^\d+$/.test(p))) {
      let args;
      try { args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0'); } catch { continue; }
      if (!/lightpanda$/.test(args[0]) || args[1] !== 'serve' || args[args.indexOf('--port') + 1] !== String(port)) continue;
      const kb = Number(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8').match(/^Pss:\s+(\d+)/m)?.[1] ?? 0);
      return { pid: Number(pid), mb: Math.round(kb / 1024) };
    }
  } catch {}
  return null;
}

const known = new WeakMap();
export async function isLightpanda(page) {
  if (!known.has(page)) known.set(page, await page.evaluate(() => navigator.userAgent.startsWith('Lightpanda')).catch(() => false));
  return known.get(page);
}

/** the wheel that moved nothing is made up for: the box under the pointer, else the longest one on the page, is scrolled */
const scroll = ({ x, y, dy }) => {
  const long = (e) => e && e.clientHeight > 100 && e.scrollHeight > e.clientHeight + 40;
  const own = (e) => /auto|scroll/.test(getComputedStyle(e).overflowY); // the wheel has dealt with these itself
  let el = document.elementFromPoint(x, y);
  while (el && el !== document.body && !long(el)) el = el.parentElement;
  if (!long(el) || el === document.body) {
    el = [...(document.querySelector('main')?.querySelectorAll('*') ?? [])].filter(long).sort((a, b) => b.scrollHeight - b.clientHeight - (a.scrollHeight - a.clientHeight))[0] ?? document.scrollingElement;
  }
  if (!el || (el !== document.scrollingElement && own(el))) return;
  el.scrollTop = Math.max(0, el.scrollTop + dy);
  el.dispatchEvent(new Event('scroll', { bubbles: true }));
  if (el === document.scrollingElement) window.dispatchEvent(new Event('scroll'));
};

export async function adapt(page) {
  if (!page || !(await isLightpanda(page))) return page;
  const { mouse } = page;
  const move = mouse.move.bind(mouse);
  const wheel = mouse.wheel.bind(mouse);
  let at = { x: 400, y: 400 };
  mouse.move = (x, y, o) => ((at = { x, y }), move(x, y, o));
  mouse.wheel = async (dx, dy) => {
    await wheel(dx, dy);
    await page.evaluate(scroll, { ...at, dy }).catch(() => {});
  };
  return page;
}

/** a list that a job names is scrolled itself: the pointer cannot be trusted to be over it, rows can lie off the screen */
export const scrollOwn = (locator, dy) => locator.evaluate((start, dy) => {
  let el = start;
  while (el && !(el.clientHeight > 100 && el.scrollHeight > el.clientHeight + 40)) el = el.parentElement;
  if (!el) return;
  el.scrollTop = Math.max(0, el.scrollTop + dy);
  el.dispatchEvent(new Event('scroll', { bubbles: true }));
}, dy).catch(() => {});

/** is this point really on the element? A click by position is made only when it is */
export const hits = (locator, x, y) => locator.evaluate((e, p) => e.contains(document.elementFromPoint(p.x, p.y)), { x, y }).catch(() => false);
