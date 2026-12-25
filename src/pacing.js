// Pacing shared by the background runner and the tasks (config/pacing.json):
//   - quiet windows (night, lunch, evening) in local time, shifted by a per-day random offset
//   - a cooldown file written when LinkedIn shows a security check / limit page; everything waits it out
import { readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { root } from './settings.js';
import { peerMarker } from './control/shared-account.js';
import * as logins from './logins.js';
import { acting, pausedLogin, restOthers } from './logins/state.js';

// The markers are one login's (src/logins.js pathOf): the one passed, else this process's, else the only one that may act.
const who = (login) => {
  const l = acting(login);
  if (!l) throw new Error('several logins: say which one');
  return l;
};
const fileOf = (login, name) => logins.pathOf(who(login), name);

/** with a login: its own quiet windows, when it has any (data/logins.json quietWindows) */
export function loadPacing(login = null) {
  try {
    const p = JSON.parse(readFileSync(path.join(root, 'config', 'pacing.json'), 'utf8'));
    const own = login ? logins.get(login).quietWindows : null;
    return own ? { ...p, quietWindows: own } : p;
  } catch {
    return { quietWindows: [], restMinutes: {}, longBreakEveryBatches: [3, 5], longBreakMinutes: [40, 90], cooldownHours: [4, 6] };
  }
}

// deterministic 0..1 from a string (same offset all day, different each day)
function unit(s) {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % 10000) / 10000;
}
const at = (day, hhmm, offMin) => {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(day);
  d.setHours(h, m, 0, 0);
  return new Date(d.getTime() + offMin * 60000);
};

function skipUntil(login) {
  try {
    return new Date(JSON.parse(readFileSync(fileOf(login, 'quiet-skip.json'), 'utf8')).until);
  } catch {
    return null;
  }
}
/** skip the quiet window you are in now (and any other ending before `hours` from now) */
export function skipQuiet(hours = 3, login = null) {
  const until = new Date(Date.now() + hours * 3600000);
  writeFileSync(fileOf(login, 'quiet-skip.json'), JSON.stringify({ since: new Date().toISOString(), until: until.toISOString(), reason: 'resumed by hand' }, null, 2));
  return until;
}

/** one quiet window on a calendar day, with that day's random shift: { label, from, to } (Dates) */
function windowOn(day, w, login) {
  const key = day.toLocaleDateString('sv-SE') + logins.seedOf(login);
  const j = w.jitterMin ?? 0;
  const from = at(day, w.from, (unit(key + w.label + 'f') * 2 - 1) * j);
  let to = at(day, w.to, (unit(key + w.label + 't') * 2 - 1) * j);
  if (to <= from) to = new Date(to.getTime() + 86400000);
  return { label: w.label, from, to };
}

/** { label, until: Date } if now is inside a quiet window, else null */
export function quietNow(now = new Date(), p = null, login = null) {
  login = who(login);
  p ??= loadPacing(login);
  for (const back of [1, 0]) {
    // windows that started yesterday may run into today
    const day = new Date(now);
    day.setDate(day.getDate() - back);
    for (const w of p.quietWindows ?? []) {
      const { label, from, to } = windowOn(day, w, login);
      // data/quiet-skip.json { until }: windows ending by then are skipped (resume now, by hand)
      if (now >= from && now < to && !(skipUntil(login) >= to)) return { label, until: to };
    }
  }
  return null;
}

/** quiet intervals [fromMs, toMs, label] that overlap [a, b], merged and in order: the same windows, per-day shifts and
 *  "resumed by hand" skip that quietNow() uses */
export function quietIntervals(a, b, p = null, login = null) {
  login = who(login);
  p ??= loadPacing(login);
  const skip = skipUntil(login);
  const lo = new Date(a).getTime();
  const hi = new Date(b).getTime();
  const out = [];
  const day = new Date(lo);
  day.setDate(day.getDate() - 1); // a window that started the day before may run into [a, b]
  for (; day.getTime() <= hi; day.setDate(day.getDate() + 1)) {
    for (const w of p.quietWindows ?? []) {
      const x = windowOn(new Date(day), w, login);
      if (skip >= x.to) continue;
      if (x.to.getTime() > lo && x.from.getTime() < hi) out.push([x.from.getTime(), x.to.getTime(), x.label]);
    }
  }
  out.sort((m, n) => m[0] - n[0]);
  const merged = [];
  for (const iv of out) {
    const last = merged.at(-1);
    if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
    else merged.push([...iv]);
  }
  return merged;
}

/** minutes until the next quiet window starts (0 inside one; Infinity if none in the next 24h) */
export function minutesToQuiet(now = new Date(), p = null, login = null) {
  if (quietNow(now, p, login)) return 0;
  const t = now.getTime();
  const next = quietIntervals(now, new Date(t + 24 * 3600000), p, login).find((iv) => iv[0] > t);
  return next ? Math.ceil((next[0] - t) / 60000) : Infinity;
}

// pause switch (data/pause.json): { kinds: ["posts","companies",...] or ["all"], since, reason }.
// Paused work stops at the next search boundary and the runner leaves it alone; progress stays in the
// stores, so resuming (delete the file, or `node scripts/pause.js off`) carries on with what is pending.
const pauseFile = path.join(root, 'data', 'pause.json');
/** login: also when that one is paused alone */
export function paused(kind, login = null) {
  const own = login ? pausedLogin(login) : null;
  if (own) return { kinds: ['all'], since: own.since, reason: 'this login is paused', login };
  try {
    // display helper; the decisions are made in src/control/policy.js (Do-now items pass a hold there)
    const p = existsSync(pauseFile) ? JSON.parse(readFileSync(pauseFile, 'utf8')) : null;
    // config/work.json {"off": ["posts"]}: work taken off the agenda stays off (pause.js off / now.js resume don't touch it)
    const offFile = path.join(root, 'config', 'work.json');
    const off = existsSync(offFile) ? JSON.parse(readFileSync(offFile, 'utf8')).off ?? [] : [];
    if (off.includes(kind)) return { kinds: [kind], reason: 'off the agenda (config/work.json)' };
    if (!p) return null;
    const k = p.kinds ?? ['all'];
    return k.includes('all') || k.includes(kind) ? p : null;
  } catch {
    return null;
  }
}

// LinkedIn's monthly "commercial use limit" on people browsing: people work waits until the 1st of next month
// (data/people-limit.json; delete it to try earlier). Other work is not affected.
export function peopleLimit(login = null) {
  const l0 = who(login);
  const limitFile = fileOf(l0, 'people-limit.json');
  try {
    if (existsSync(limitFile)) {
      const l = JSON.parse(readFileSync(limitFile, 'utf8'));
      if (new Date(l.until) <= new Date()) rmSync(limitFile);
      else return l;
    }
  } catch {}
  // the monthly limit belongs to the LinkedIn account: deal-flow-desk shares the first login, so its marker holds that one back
  return l0 === logins.FIRST ? peerMarker('people-limit.json') : null;
}
export function startPeopleLimit(reason, login = null) {
  const n = new Date();
  const until = new Date(n.getFullYear(), n.getMonth() + 1, 1, 9, 0, 0);
  writeFileSync(fileOf(login, 'people-limit.json'), JSON.stringify({ since: n.toISOString(), until: until.toISOString(), reason }, null, 2));
  return until;
}

export function cooldown(login = null) {
  const cooldownFile = fileOf(login, 'cooldown.json');
  try {
    if (!existsSync(cooldownFile)) return null;
    const c = JSON.parse(readFileSync(cooldownFile, 'utf8'));
    if (new Date(c.until) <= new Date()) {
      rmSync(cooldownFile);
      return null;
    }
    return c;
  } catch {
    return null;
  }
}
/** what LinkedIn showed, from the text of blockedPage(): signed_out · security_check · restricted · limit */
export function causeOf(reason) {
  const s = String(reason ?? '');
  if (/authwall|\/uas\/login|linkedin\.com\/login/i.test(s)) return 'signed_out';
  if (/temporarily restricted|unusual activity/i.test(s)) return 'restricted';
  if (/checkpoint|captcha|security (?:check|verification)|quick (?:security )?check/i.test(s)) return 'security_check';
  return 'limit';
}
/** every cause stops this login for some hours; a restriction also rests the others (src/logins/state.js) */
export function startCooldown(reason, login = null) {
  const l = who(login);
  const cause = causeOf(reason);
  const [a, b] = loadPacing().cooldownHours ?? [4, 6];
  const until = new Date(Date.now() + (a + Math.random() * (b - a)) * 3600000);
  writeFileSync(fileOf(l, 'cooldown.json'), JSON.stringify({ since: new Date().toISOString(), until: until.toISOString(), reason, cause }, null, 2));
  if (cause === 'restricted') restOthers(l, reason);
  return until;
}

/** the holder has signed in or answered the check: this login may try again now */
export const clearCooldown = (login) => rmSync(fileOf(login, 'cooldown.json'), { force: true });

/** LinkedIn pages that mean "slow down / prove you are human": stop, never try to get past them */
export async function blockedPage(page) {
  const url = page.url();
  if (/\/checkpoint\/|\/authwall|\/uas\/login|linkedin\.com\/login|captcha/i.test(url)) return `redirected to ${url.split('?')[0]}`;
  // headings, dialogs and alerts only, so a company description that mentions "security verification" does not trip it
  const t = await page.evaluate(() => [...document.querySelectorAll('h1, h2, [role=dialog], [role=alertdialog], [role=alert]')].map((e) => e.innerText).join('\n').slice(0, 4000)).catch(() => '');
  const m = t.match(/commercial use limit|unusual activity|security (?:check|verification)|let'?s do a quick (?:security )?check|you'?ve reached the (?:weekly |monthly )?(?:search )?limit|too many requests|temporarily restricted/i);
  return m ? `LinkedIn says: "${m[0]}"` : null;
}
