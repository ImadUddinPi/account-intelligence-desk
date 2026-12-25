// Shared browsing helpers for the small network tasks (invite-tracker, network-inventory, visibility-recheck):
// the same page budget (shared counter), quiet windows, pause switch, check/limit cooldown and human pacing as
// the searches, plus a generic reader for lists of profile cards (Sent invitations, Connections).
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root } from './settings.js';
import { codeStamp } from './stamp.js';

export const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
export const rand = (a, b) => a + Math.random() * (b - a);
export const chance = (p) => Math.random() < p;

export class Stop extends Error {}
export class Blocked extends Error {}

export async function browser(kind = 'people') {
  const [cs, pace, qt] = await Promise.all([fresh('company-store.js'), fresh('pacing.js'), fresh('quota.js')]);
  const pcfg = JSON.parse(readFileSync(path.join(root, 'config', 'people-searches.json'), 'utf8'));
  const policy = await fresh('control/policy.js');
  let cap = pcfg.dailyPageBudget ?? 260;
  try {
    cap = await (await fresh('control/allowances.js')).pageCapFor(kind);
  } catch {}
  const b = {
    cs, pace, qt,
    /** safe step: the one policy for this kind (args: the task's args, incl. ignoreQuiet and the queue's __work) */
    async check(args = {}) {
      const why = await policy.check(kind, typeof args === 'object' ? args : { ignoreQuiet: !!args });
      if (why) throw new Stop(why);
    },
    budget() {
      if (cs.viewsToday() >= cap) throw new Stop('budget');
    },
    async blocked(page) {
      const why = await pace.blockedPage(page);
      if (why) throw new Blocked(why);
    },
    async open(page, h, url, share = 'other', cls = 'other', ref = null) {
      b.budget();
      cs.countView();
      qt.record(share, cls, ref);
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await h.sleep(rand(3500, 7500));
      await b.blocked(page);
    },
    async clickTo(page, h, locator, share = 'other', cls = 'other', ref = null) {
      b.budget();
      cs.countView();
      qt.record(share, cls, ref);
      await h.humanClick(page, locator);
      await h.sleep(rand(3000, 6500));
      await b.blocked(page);
    },
    /** a look at the feed first, as a person would (sometimes) */
    async feedFirst(page, h, p = 0.3) {
      if (!chance(p)) return false;
      await b.open(page, h, 'https://www.linkedin.com/feed/');
      for (let i = 0, n = Math.round(rand(1, 3)); i < n; i++) {
        await h.humanScroll(page, null, rand(400, 1000));
        await h.sleep(rand(2000, 6000));
      }
      return true;
    },
    /** stop + cooldown handling shared by the tasks; returns a short reason */
    handle(e, log) {
      if (e instanceof Stop) return e.message;
      if (e instanceof Blocked) {
        const until = pace.startCooldown(e.message);
        log(`BLOCKED: ${e.message} — stopping all LinkedIn work until ${until.toLocaleString()}`);
        return 'blocked';
      }
      throw e;
    },
  };
  return b;
}

/** profile cards in a list page: [{ slug, key, name, headline, lines }] (largest ancestor holding one profile) */
export async function readCards(page) {
  return page.evaluate(() => {
    const main = document.querySelector('main') ?? document.body;
    const slugOf = (h) => (h.match(/linkedin\.com\/in\/([^/?#]+)/) ?? [])[1] ?? null;
    const out = [];
    const seen = new Set();
    for (const a of main.querySelectorAll('a[href*="/in/"]')) {
      const slug = slugOf(a.href);
      if (!slug || seen.has(slug)) continue;
      let card = a;
      for (let el = a.parentElement; el && el !== main; el = el.parentElement) {
        const ids = new Set([...el.querySelectorAll('a[href*="/in/"]')].map((x) => slugOf(x.href)));
        if (ids.size > 1) break;
        card = el;
      }
      if (card.closest('aside')) continue;
      const lines = (card.innerText ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
      if (!lines.length) continue;
      seen.add(slug);
      const junk = /^(Withdraw|Message|Remove|Connect|Pending|More|Follow|…|\.\.\.|Status is .*)$|^[·•]|^Member’s name$|^Member's name$/i;
      const useful = lines.filter((l) => !junk.test(l));
      const sentLine = lines.find((l) => /^(Sent|Connected)\b.*\bago$|^(Sent|Connected) (today|yesterday)|^Connected on /i.test(l)) ?? null;
      const name = useful[0] ?? null;
      const headline = useful.find((l, i) => i > 0 && l !== sentLine && l !== name) ?? null;
      const member = [...card.querySelectorAll('a[href*="ACo"]')].map((x) => decodeURIComponent(x.href).match(/\b(ACo[\w-]{20,})/)?.[1]).find(Boolean) ?? null;
      out.push({ slug, key: `in/${decodeURIComponent(slug).toLowerCase()}`, name, headline, when: sentLine, member, lines: lines.slice(0, 8) });
    }
    return out;
  });
}

/** "Sent 3 days ago" / "Connected 2 weeks ago" / "Connected on March 3, 2026" -> ISO date (approximate) */
export function agoToDate(s) {
  if (!s) return null;
  const on = s.match(/on (.+)$/i);
  if (on) {
    const d = new Date(on[1]);
    return isNaN(d) ? null : d.toISOString();
  }
  if (/today|just now|minute|hour/i.test(s)) return new Date().toISOString();
  if (/yesterday/i.test(s)) return new Date(Date.now() - 86400000).toISOString();
  const m = s.match(/(\d+)\s*(day|week|month|year)/i);
  if (!m) return null;
  const mult = { day: 1, week: 7, month: 30, year: 365 }[m[2].toLowerCase()];
  return new Date(Date.now() - Number(m[1]) * mult * 86400000).toISOString();
}
