// Sends LinkedIn connection requests WITHOUT a note to the people queued from the explorer's Connect button
// (people-store connect_queue). Only people you clicked Connect for; nothing is ever sent on its own.
// On the person's profile, like a person would: look at the top card, scroll a little, back up, then Connect
// (directly, or under "More"), then "Send without a note"; confirms by the button turning into "Pending".
// Already invited -> pending, already a 1st-degree connection -> connected, email asked / no Connect -> failed.
// Daily/weekly caps (config/people-searches.json connectPerDay / connectPerWeek), the shared page counter and the
// check/limit cooldown apply. Also run between companies of a people batch (drainConnects).
//   args: { max: 3 }
import path from 'node:path';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import { tx } from '../db.js';
import * as logins from '../logins.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const rand = (a, b) => a + Math.random() * (b - a);
const chance = (p) => Math.random() < p;

// caps, limit, counts and spacing: the one definition in src/control/invitations.js
const inv = await fresh('control/invitations.js');
export const connectLimit = (login) => inv.connectLimit(login);
/** why invitations can't go out right now (null = they can) */
export const connectBlocked = (ps, pace, login = logins.must()) => inv.blocked(ps.db, pace.cooldown(login), login);

/** the invitation that should go out next, by the one selection order: your clicks, then the approved network plan,
 *  then the daily fill — { source, person } or { none: reason } (used by the conductor) */
export async function nextInvite(login = logins.must()) {
  const ps = await fresh('people-store.js');
  const due = ps.connectQueued(30, { login });
  const button = due.find((p) => p.source === 'button' || p.source === 'manual');
  if (button) return { source: 'button', person: button, count: due.filter((p) => p.source === 'button').length };
  let why = null;
  for (const p of due.filter((x) => x.source === 'network')) {
    const nb = await networkBlocked(ps, p, true, login);
    if (!nb) return { source: 'network', person: p };
    why = nb;
  }
  const fill = due.find((p) => p.source === 'fill');
  if (fill) return { source: 'fill', person: fill };
  return { none: why ?? 'nothing due' };
}

// The profile's own action bar (2026 layout: no <h1>; the right-hand "More profiles for you" <aside> is full of
// other people's Connect buttons, so only controls outside <aside> that name THIS person count).
// Marks what it finds with data-cc="connect|pending|more" and returns what the top card says.
export async function markTop(page, name) {
  return page.evaluate((name) => {
    for (const e of document.querySelectorAll('[data-cc]')) e.removeAttribute('data-cc');
    const main = document.querySelector('main');
    if (!main) return { found: false };
    const first = (name ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const own = (e) => !e.closest('aside') && vis(e);
    const ctrls = [...main.querySelectorAll('button, a, [role="button"]')].filter(own);
    const aria = (e) => (e.getAttribute('aria-label') ?? '').trim();
    const named = (e) => first && aria(e).toLowerCase().includes(first);
    const connect = ctrls.find((e) => /^Invite .+ to connect$/i.test(aria(e)) && named(e));
    const pending = ctrls.find((e) => (/pending|withdraw/i.test(aria(e)) && named(e)) || /^\s*Pending\s*$/.test(e.innerText ?? e.textContent ?? ''));
    // the top card's "More": the highest one on the page, next to their Follow/Message
    const anchor = ctrls.find((e) => (/^(Follow|Message) /i.test(aria(e)) && named(e)) || /messaging\/compose/.test(e.getAttribute('href') ?? ''));
    // Lightpanda gives a button that is only an icon no size. Such a "More" counts when it sits beside the person's own
    // Follow or Message button, and never otherwise
    const isMore = (e) => /^More( actions)?$/i.test(aria(e)) || /^\s*More\s*$/.test(e.innerText ?? e.textContent ?? '');
    const rough = navigator.userAgent.startsWith('Lightpanda');
    const mores = (rough && anchor ? [...main.querySelectorAll('button, [role="button"]')].filter((e) => !e.closest('aside')) : ctrls).filter(isMore);
    let more = null;
    if (anchor) {
      // the More button sharing the closest container with the anchor
      for (let el = anchor.parentElement; el && el !== main && !more; el = el.parentElement) more = mores.find((m) => el.contains(m)) ?? null;
    }
    more ??= mores.filter(vis).sort((a, b) => a.getBoundingClientRect().y - b.getBoundingClientRect().y)[0] ?? null;
    // the top card text (for "· 1st"): climb from the action bar until the person's name is included
    let card = more ?? anchor ?? connect;
    while (card && card !== main && !(card.innerText ?? '').toLowerCase().includes(first)) card = card.parentElement;
    if (connect) connect.setAttribute('data-cc', 'connect');
    if (pending) pending.setAttribute('data-cc', 'pending');
    if (more) more.setAttribute('data-cc', 'more');
    return { found: !!(connect || pending || more || anchor), connect: !!connect, pending: !!pending, more: !!more, cardText: card && card !== main ? card.innerText.slice(0, 1500) : '' };
  }, name);
}
// the open "More" menu: an item inviting this person
export async function markMenu(page, name) {
  return page.evaluate((name) => {
    const first = (name ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const items = [...document.querySelectorAll('[role="menu"] *, .artdeco-dropdown__content--is-open *, [role="menuitem"], [role="button"], button, a')]
      .filter((e) => vis(e) && !e.closest('aside'));
    const lab = (e) => (e.getAttribute('aria-label') ?? '').trim();
    let hit = items.find((e) => /^Invite .+ to connect$/i.test(lab(e)) && lab(e).toLowerCase().includes(first));
    // menu items without a label: the item whose own text is exactly "Connect", inside an open menu
    hit ??= items.find((e) => (e.closest('[role="menu"], .artdeco-dropdown__content--is-open') || e.getAttribute('role') === 'menuitem') && /^\s*Connect\s*$/.test(e.innerText ?? e.textContent ?? ''));
    const menuItems = items.filter((e) => e.closest('[role="menu"], .artdeco-dropdown__content--is-open') || e.getAttribute('role') === 'menuitem').map((e) => lab(e) || (e.innerText ?? '').trim()).filter(Boolean);
    if (hit) hit.setAttribute('data-cc', 'menu-connect');
    return { hit: hit ? lab(hit) || (hit.innerText ?? '').trim() : null, menuItems: [...new Set(menuItems)].slice(0, 20) };
  }, name);
}

export async function sendOne(page, h, log, p, cs, pace) {
  cs.countView();
  (await fresh('quota.js')).record('invite', 'profile', p.person_key);
  await page.goto(p.profile_url, { waitUntil: 'domcontentloaded' });
  await h.sleep(rand(3500, 7500));
  const why = await pace.blockedPage(page);
  if (why) throw Object.assign(new Error(why), { blocked: true });
  if (/\/404|unavailable/.test(page.url()) || /this page doesn.t exist|profile is not available/i.test(await page.locator('main').innerText().catch(() => ''))) return ['failed', 'profile not available'];

  // read the top card like a person: a glance, a short scroll down and back up
  await h.sleep(rand(2000, 6000));
  if (chance(0.7)) {
    await h.humanScroll(page, null, rand(300, 900));
    await h.sleep(rand(1500, 5000));
    await page.mouse.wheel(0, -Math.round(rand(1500, 3000)));
    await h.sleep(rand(1200, 3000));
  }
  const top = await markTop(page, p.name);
  // member id for the Message button, while we are here
  const mid = (await page.content().catch(() => '')).match(/fsd_profile(?:%3A|:)(ACo[\w-]+)/)?.[1];
  if (mid) p.memberId = mid;
  await (await fresh('tasks/person-notes.js')).keepNotes(page, p.person_key); // current job, from the text already on screen
  if (!top.found) return ['failed', 'could not find the profile action buttons'];
  if (/[·•]\s*1st\b/.test(top.cardText)) return ['connected', null];
  if (top.pending) return ['pending', null];

  let btn;
  let how;
  if (top.connect) {
    btn = page.locator('[data-cc="connect"]').first();
    how = 'Connect button';
  } else {
    // under "More"
    if (!top.more) return ['failed', 'no Connect or More button'];
    await h.humanClick(page, page.locator('[data-cc="more"]').first());
    await h.sleep(rand(1000, 2500));
    const m = await markMenu(page, p.name);
    if (p.dry) writeFileSync(path.join(root, 'data', 'connect-dry.json'), JSON.stringify({ url: page.url(), top, menu: m }, null, 2));
    if (!m.hit) {
      await page.keyboard.press('Escape');
      if (m.menuItems.some((t) => /pending|withdraw/i.test(t))) return ['pending', null];
      if (m.menuItems.some((t) => /remove connection/i.test(t))) return ['connected', null];
      return ['failed', `no Connect under More (${m.menuItems.slice(0, 6).join(', ') || 'menu not read'})`];
    }
    btn = page.locator('[data-cc="menu-connect"]').first();
    how = `More → ${m.hit}`;
  }
  if (p.dry) {
    await page.keyboard.press('Escape');
    return ['dry', `would click: ${how}`];
  }
  await h.sleep(rand(600, 1800));
  await h.humanClick(page, btn);
  await h.sleep(rand(1800, 3500));
  const r = await afterClick(page, h, true);
  if (r) return r;
  if ((await markTop(page, p.name)).pending) return ['sent', null];
  // not confirmed yet: look again a moment later, then under "More" (Pending / Withdraw often sits there).
  // Sends that are never confirmed and never show up on the Sent page are queued again by invite-tracker.
  await h.sleep(rand(2500, 5000));
  const again = await markTop(page, p.name);
  if (again.pending) return ['sent', null];
  if (again.more) {
    await h.humanClick(page, page.locator('[data-cc="more"]').first());
    await h.sleep(rand(900, 2000));
    const m = await markMenu(page, p.name);
    await page.keyboard.press('Escape');
    if (m.menuItems.some((t) => /pending|withdraw/i.test(t))) return ['sent', null];
    if (m.hit) return ['failed', inv.STILL_OFFERED];
  }
  if (again.connect) return ['failed', inv.STILL_OFFERED]; // seen on the Sent page after all, the tracker takes it back
  return ['sent', 'sent, but "Pending" was not seen to confirm'];
}

/** the window that opened after Connect, or null. Since the middle of December 2026 it is a plain <dialog open> without a role,
 *  while empty [role="dialog"] boxes stand in the page all the time: only one with words about an invitation counts. */
async function inviteWindow(page, h, ms) {
  // never one somebody can type a message in: that is a chat
  const w = page.locator('dialog[open], [role="dialog"], [role="alertdialog"]').filter({ visible: true, hasText: /invitation|\bnote\b|to connect|e-?mail address|limit/i, hasNot: page.locator('[contenteditable="true"]') });
  for (const end = Date.now() + ms; ; await h.sleep(400)) {
    if (await w.count().catch(() => 0)) return w.last();
    if (Date.now() >= end) return null;
  }
}

// after clicking Connect: the "Add a note?" dialog -> "Send without a note" (never a note); the limit / email
// checks. Returns [state, error] when it decided, or null when nothing more was seen (caller confirms Pending).
async function afterClick(page, h, expectDialog) {
  const dialog = await inviteWindow(page, h, expectDialog ? 6000 : 3000);
  const dText = (await dialog?.innerText().catch(() => '')) || '';
  if (!dText.trim()) return null; // no window at all: some Connect buttons send straight away (the caller checks for "Pending")
  if (/weekly invitation limit|reached the (weekly )?limit|too many invitations/i.test(dText)) {
    writeFileSync(inv.limitFileOf(), JSON.stringify({ since: new Date().toISOString(), until: new Date(Date.now() + 4 * 86400000).toISOString(), reason: dText.slice(0, 200) }, null, 2));
    await page.keyboard.press('Escape');
    return ['failed', 'LinkedIn weekly invitation limit'];
  }
  if (await dialog.locator('input[type="email"], input[name="email"]').count()) {
    await page.keyboard.press('Escape');
    return ['failed', 'LinkedIn asks for their email address to connect'];
  }
  // "Add a note to your invitation?" -> Send without a note (the newer dialog just says "Send")
  let send = dialog.locator('button[aria-label*="without a note" i]').first();
  if (!(await send.count())) send = dialog.locator('button').filter({ hasText: /^\s*Send without a note\s*$/ }).first();
  if (!(await send.count())) send = dialog.locator('button').filter({ hasText: /^\s*Send( now| invitation)?\s*$/ }).first();
  if (!(await send.count())) {
    await page.keyboard.press('Escape');
    return ['failed', `no "Send without a note" (${dText.split('\n')[0]?.slice(0, 80)})`];
  }
  await h.sleep(rand(700, 2200));
  await h.humanClick(page, send);
  await h.sleep(rand(2500, 4500));
  const after = await page.locator('main').innerText().catch(() => '');
  const toast = await page.locator('[role="alert"], .artdeco-toast-item').innerText().catch(() => '');
  if (/weekly invitation limit/i.test(after + toast)) {
    writeFileSync(inv.limitFileOf(), JSON.stringify({ since: new Date().toISOString(), until: new Date(Date.now() + 4 * 86400000).toISOString(), reason: 'weekly invitation limit' }, null, 2));
    return ['failed', 'LinkedIn weekly invitation limit'];
  }
  if (/invitation (was )?sent|invitation to .* sent/i.test(toast)) return ['sent', null];
  return null;
}

// ---------------------------------------------------------------- the daily plan for approved (network) invitations
const vis = async () => (await fresh('quota.js')).loadVisibility();
/** today's number of approved invitations: random within the weekday/weekend range, fixed for the day */
export async function todayTarget(login = logins.must()) {
  const v = await vis();
  const d = new Date();
  const [lo, hi] = [0, 6].includes(d.getDay()) ? v.send?.weekendTarget ?? [0, 2] : v.send?.weekdayTarget ?? [4, 6];
  const seed = [...(d.toLocaleDateString('sv-SE') + logins.seedOf(login))].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  let t = lo + (seed % (hi - lo + 1));
  const g = await (await fresh('network-score.js')).guardState(login);
  if (g.state === 'halve') t = Math.floor(t / 2);
  if (g.state === 'stop') t = 0;
  return { target: t, guard: g };
}
/** why an approved (network) invitation can't go out now; null = it can. Your own Connect clicks skip this. */
export async function networkBlocked(ps, p = null, viaProfile = true, login = logins.must()) {
  const v = await vis();
  const ns = await fresh('network-score.js');
  if (ns.groupsWindow(v)) return 'groups test running: approved invitations wait until the day-42 re-check';
  const { target, guard } = await todayTarget(login);
  if (guard.state === 'stop') return guard.note;
  const st = ps.sentToday(login);
  if (st.network >= target) return `today's plan done (${st.network}/${target})`;
  if (p?.company && st.companies.has(p.company) && (v.send?.maxPerCompanyPerDay ?? 1) <= 1) return 'someone at this company was already invited today';
  if (viaProfile) {
    const qw = (await fresh('quota.js')).why('invite', login);
    if (qw) return qw;
  }
  return null;
}

// ---------------------------------------------------------------- daily fill: use the whole daily allowance
// config/people-searches.json "fill": { enabled, perDay, from, to, minGapMinutes }. Tops today up to
// min(perDay, connectPerDay, weekly room) with the people whose turn it is (accounts/allocator.js: one per company),
// each with its own not_before time spread from now to `to`, skipping quiet windows. Unsent fill rows from earlier days are re-spread too. Pure database.
function fillCfg() {
  try {
    return JSON.parse(readFileSync(path.join(root, 'config', 'people-searches.json'), 'utf8')).fill ?? {};
  } catch {
    return {};
  }
}
const atTime = (hhmm, base = new Date()) => {
  const [hh, mm] = String(hhmm).split(':').map(Number);
  const d = new Date(base);
  d.setHours(hh, mm, 0, 0);
  return d;
};
/** plans the day for one login; companies any login invited someone at today are left alone */
export async function planFill(log = () => {}, login = logins.must()) {
  const f = fillCfg();
  if (f.enabled === false) return { planned: 0, note: 'fill disabled' };
  const [ps, pace] = await Promise.all([fresh('people-store.js'), fresh('pacing.js')]);
  const cap = inv.caps(ps.db, login);
  const n = ps.connectCounts(login);
  const now = new Date();
  const end = atTime(f.to ?? '23:50');
  const start = new Date(Math.max(now.getTime() + 3 * 60000, atTime(f.from ?? '09:15').getTime()));
  // fill rows whose person record is gone can never be sent (connectQueued joins people): drop them so new picks replace them
  const orphans = ps.db.prepare(`DELETE FROM connect_queue WHERE login = ? AND state = 'queued' AND source = 'fill' AND person_key NOT IN (SELECT person_key FROM people)`).run(login).changes;
  if (orphans) log(`fill: dropped ${orphans} planned without a person record`);
  // Phase E: unsent random picks from before the allocator give their place back (Focus / Watch come first now)
  const legacy = ps.db.prepare(`DELETE FROM connect_queue WHERE login = ? AND state = 'queued' AND source = 'fill' AND reason LIKE 'daily fill (random)%'`).run(login).changes;
  if (legacy) log(`fill: ${legacy} random picks from before the allocator released`);
  // planned for somebody whose turn it no longer is: given back, so the right person can be planned (accounts/allocator.js)
  try {
    const stale = await (await fresh('accounts/allocator.js')).stalePlans(login);
    for (const k of stale) ps.cancelConnect(k, login, { states: ['queued'], source: 'fill' });
    if (stale.length) log(`fill: ${stale.length} planned invitations given back (another person's turn)`);
  } catch (e) {
    log(`fill: plans not checked: ${e.message.split('\n')[0]}`);
  }
  // unsent fill rows (today's and older): they are re-spread below with the new ones
  const old = ps.db.prepare(`SELECT person_key FROM connect_queue WHERE login = ? AND state = 'queued' AND source = 'fill'`).all(login).map((r) => r.person_key);
  // today's target from the allowance pacer: perDay plus what the last days left unused (computer off), within the
  // daily hard cap and the weekly room (src/control/allowances.js)
  const alw = await fresh('control/allowances.js').then((m) => m.invites(null, login)).catch(() => null);
  const want = Math.max(0, (alw?.target ?? Math.min(cap.fillPerDay ?? cap.day, cap.day, cap.week - n.week)) - n.today);
  if (start >= end || !want) {
    // nothing more today: push leftovers to tomorrow's window
    const tmr = atTime(f.from ?? '09:15', new Date(now.getTime() + 86400000));
    tx(ps.db, () => { for (const k of old) ps.db.prepare('UPDATE connect_queue SET not_before = ? WHERE person_key = ? AND (not_before IS NULL OR not_before < ?)').run(tmr.toISOString(), k, tmr.toISOString()); });
    return { planned: 0, note: want ? 'outside the sending hours' : `daily allowance used (${n.today} today, ${n.week} this week)` };
  }
  // already planned today and still enough in the queue: leave it
  // planned for today = every queued fill row due by tonight, overdue ones included
  const planned = ps.db.prepare(`SELECT count(*) n FROM connect_queue WHERE login = ? AND state = 'queued' AND source = 'fill' AND not_before <= ?`).get(login, end.toISOString()).n;
  if (planned > want) {
    // more planned than today still allows (other invitations went out meanwhile): the latest ones move to tomorrow
    const tmr = atTime(f.from ?? '09:15', new Date(now.getTime() + 86400000));
    const extra = ps.db.prepare(`SELECT person_key FROM connect_queue WHERE login = ? AND state = 'queued' AND source = 'fill' AND not_before <= ? ORDER BY not_before DESC LIMIT ?`).all(login, end.toISOString(), planned - want);
    tx(ps.db, () => { for (const r of extra) ps.db.prepare('UPDATE connect_queue SET not_before = ? WHERE person_key = ?').run(tmr.toISOString(), r.person_key); });
    log(`fill: ${extra.length} moved to tomorrow (today's ${alw?.target ?? f.perDay ?? cap.day} would be exceeded)`);
    return { planned: 0, note: `${want} planned for today, ${extra.length} moved to tomorrow` };
  }
  if (planned >= want) return { planned: 0, note: `${planned} already planned for today` };
  const keys = old.filter((k) => {
    const r = ps.db.prepare('SELECT not_before FROM connect_queue WHERE person_key = ?').get(k);
    return !(r.not_before >= now.toISOString() && r.not_before <= end.toISOString());
  });
  // new picks: one person at a time, chosen by the allocator. Nobody is picked at random any more: every invitation is for
  // the person whose turn it is, or it is not sent
  const st = ps.sentToday(login);
  const usedCo = new Set([...st.companies, ...ps.db.prepare(`SELECT company_key FROM connect_queue WHERE state = 'queued' AND source = 'fill' AND company_key IS NOT NULL`).all().map((r) => r.company_key)]);
  const fresh_ = [];
  const need = Math.max(0, want - planned - keys.length);
  if (need) {
    try {
      const al = await fresh('accounts/allocator.js');
      fresh_.push(...(await al.queuePicks((await al.allocate(need, { excludeCompanies: usedCo, log, login })).picks, login)));
    } catch (e) {
      log(`allocator failed, nobody new planned: ${e.message.split('\n')[0]}`);
    }
  }
  const all = [...keys, ...fresh_].slice(0, Math.max(0, want - planned));
  // slots: evenly spread over the free minutes, each moved randomly within its share, never in a quiet window
  const free = [];
  for (let t = start.getTime(); t < end.getTime(); t += 60000) if (!pace.quietNow(new Date(t), null, login)) free.push(t);
  if (!free.length) return { planned: 0, note: 'no free minutes left today' };
  const share = free.length / Math.max(1, all.length);
  const minGap = (alw?.gapMinutes ?? f.minGapMinutes ?? 8) * 60000;
  // the slot times first (evenly spread, never closer than the minimum gap) ...
  const times = [];
  let last = 0;
  all.forEach((k, i) => {
    let t = free[Math.min(free.length - 1, Math.floor(i * share + Math.random() * share * 0.8))];
    if (t - last < minGap) t = last + minGap;
    last = t;
    times.push(t);
  });
  // ... then who gets which slot: prefer the recipient's good moments (Tue-Thu, 9-11 and 14-16 their time; not at night
  // or on weekends), judged from the person's LinkedIn location. People with no known location fit anywhere.
  const order = [...all];
  try {
    const rt = await fresh('recipient-time.js');
    const tzs = new Map(all.map((k) => [k, rt.tzOf(ps.db.prepare('SELECT location FROM people WHERE person_key = ?').get(k)?.location)]));
    const left = new Set(all);
    order.length = 0;
    for (const t of times) {
      let best = null;
      let bestScore = -1;
      for (const k of left) {
        const sc = rt.windowScore(tzs.get(k), t) + (tzs.get(k) ? 0.01 : 0); // a known-location person wins a tie for a good slot
        if (sc > bestScore) {
          best = k;
          bestScore = sc;
        }
      }
      left.delete(best);
      order.push(best);
    }
  } catch (e) {
    log(`recipient time ordering skipped: ${e.message.split('\n')[0]}`);
    order.length = 0;
    order.push(...all);
  }
  tx(ps.db, () => order.forEach((k, i) => ps.db.prepare('UPDATE connect_queue SET not_before = ? WHERE person_key = ?').run(new Date(times[i]).toISOString(), k)));
  const note = `planned ${all.length} (${fresh_.length} new) between ${new Date(start).toLocaleTimeString()} and ${end.toLocaleTimeString()}`;
  log(`fill: ${note}`);
  return { planned: all.length, note };
}

// ---------------------------------------------------------------- in place: from a People tab that is already open
// For queued people of this company whose card is on the page: the card's own "Invite <name> to connect" button.
// No extra page view, so no monthly allowance used. Anything unclear -> left for the profile path.
async function markCard(page, slug, name) {
  return page.evaluate(({ slug, name }) => {
    for (const e of document.querySelectorAll('[data-cc="inplace"]')) e.removeAttribute('data-cc');
    const main = document.querySelector('main') ?? document.body;
    const slugOf = (h) => ((h ?? '').match(/linkedin\.com\/in\/([^/?#]+)/) ?? [])[1]?.toLowerCase() ?? null;
    const a = [...main.querySelectorAll('a[href*="/in/"]')].find((x) => slugOf(x.href) === slug && !x.closest('aside'));
    if (!a) return { found: false };
    let card = a;
    for (let el = a.parentElement; el && el !== main; el = el.parentElement) {
      const ids = new Set([...el.querySelectorAll('a[href*="/in/"]')].map((x) => slugOf(x.href)));
      if (ids.size > 1) break;
      card = el;
    }
    const first = (name ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    const ctrls = [...card.querySelectorAll('button, [role="button"], a')];
    const lab = (e) => (e.getAttribute('aria-label') ?? '').trim();
    const txt = (e) => (e.innerText ?? e.textContent ?? '').trim();
    const pending = ctrls.some((e) => /pending|withdraw/i.test(lab(e)) || /^Pending$/.test(txt(e)));
    const connect = ctrls.find((e) => /^Invite .+ to connect$/i.test(lab(e)) && (!first || lab(e).toLowerCase().includes(first)));
    const first1 = /[·•]\s*1st\b/.test(card.innerText ?? '');
    if (connect) connect.setAttribute('data-cc', 'inplace');
    return { found: true, connect: !!connect, label: connect ? lab(connect) : null, pending, first: first1, buttons: ctrls.map((e) => lab(e) || txt(e)).filter(Boolean).slice(0, 6) };
  }, { slug, name });
}

/** after a company's People tab was read: send queued invitations for people on it (max 1 approved one a day) */
export async function sendInPlace(page, h, log, companyKey, { dry = false } = {}) {
  const v = await vis();
  if (v.send?.inPlace === false && !dry) return 0;
  const [cs, ps, pace] = await Promise.all([fresh('company-store.js'), fresh('people-store.js'), fresh('pacing.js')]);
  const qt = await fresh('quota.js');
  const list = ps.db.prepare(`SELECT q.*, p.name FROM connect_queue q JOIN people p USING (person_key)
    WHERE q.login = ? AND q.state = 'queued' AND (q.not_before IS NULL OR q.not_before <= ?) AND (q.company_key = ? OR EXISTS (SELECT 1 FROM people_links l WHERE l.person_key = q.person_key AND l.company_key = ?)
      OR EXISTS (SELECT 1 FROM seen_cards s WHERE s.person_key = q.person_key AND s.company_key = ?))
    ORDER BY (q.source = 'button') DESC, q.score DESC`).all(logins.must(), new Date().toISOString(), companyKey, companyKey, companyKey);
  let done = 0;
  const policy = await fresh('control/policy.js');
  for (const p of list) {
    // the same rules as any invitation (hold, caps, spacing unless your own click), only the page is reused
    if (!dry && !(await policy.canInvite(p.source === 'button' ? 'button' : p.source)).ok) break;
    p.company = p.company_key ?? companyKey;
    if (p.source === 'network' && (await networkBlocked(ps, p, false))) continue;
    const slug = p.person_key.replace(/^in\//, '');
    const m = await markCard(page, slug, p.name);
    if (dry) {
      log(`  in place ${p.name}: ${JSON.stringify(m)}`);
      continue;
    }
    if (!m.found || !m.connect) {
      if (m.pending) ps.markConnect(p.person_key, ...wentOutBefore(p, ['pending', null]));
      continue;
    }
    if (m.first) {
      ps.markConnect(p.person_key, 'connected');
      continue;
    }
    const btn = page.locator('[data-cc="inplace"]').first();
    await btn.scrollIntoViewIfNeeded().catch(() => {});
    await h.sleep(rand(1200, 3500));
    if (!ps.markConnect(p.person_key, 'sending')) continue; // cancelled, or another login holds them now
    await h.humanClick(page, btn);
    await h.sleep(rand(1800, 3500));
    let r = await afterClick(page, h, false);
    if (!r) { const c = await markCard(page, slug, p.name); r = c.pending ? ['sent', null] : c.connect ? ['failed', inv.STILL_OFFERED] : ['sent', 'sent from the People tab, "Pending" not seen']; }
    ps.db.prepare(`UPDATE connect_queue SET path = 'in_place', company_key = coalesce(company_key, ?) WHERE person_key = ? AND login = ?`).run(companyKey, p.person_key, logins.must());
    ps.markConnect(p.person_key, r[0], r[1]);
    qt.record('invite', 'in_place', p.person_key);
    log(`  connect ${p.name} (on the People tab): ${r[0]}${r[1] ? ` (${r[1]})` : ''}`);
    done++;
    if (/invitation limit/.test(r[1] ?? '')) break;
    await h.sleep(rand(8000, 25000));
  }
  return done;
}

/** "Pending" on someone whose earlier try was cut off: that try did go out, so it counts as a sent invitation */
const wentOutBefore = (p, r) => (r[0] === 'pending' && String(p.error ?? '').startsWith(inv.CUT_OFF) ? ['sent', 'it had gone out in the try that was cut off'] : r);

/** sends up to `max` queued invitations from profiles; returns how many were handled */
export async function drainConnects(page, h, log, { max = 3, gap, source = null } = {}) {
  const [cs, ps, pace] = await Promise.all([fresh('company-store.js'), fresh('people-store.js'), fresh('pacing.js')]);
  const v = await vis();
  gap ??= (v.send?.gapSeconds ?? [45, 150]).map((s) => s * 1000);
  const list = ps.connectQueued(max * 5, { source });
  let done = 0;
  let waiting = 0;
  let why = null;
  let fills = 0;
  // today's gap from the allowance pacer (shorter when the computer was off and time is short)
  const gapMin = (await (await fresh('control/allowances.js')).invites().catch(() => null))?.gapMinutes;
  for (const p of list) {
    if (done >= max) break;
    // daily fill: at most one per call, so they stay spread out even when several came due during a long batch
    if (p.source === 'fill' && fills >= 1) continue;
    // everything except your own clicks keeps the minimum gap since the last invitation of any kind
    if (p.source !== 'button' && p.source !== 'manual' && !inv.spacing(ps.db, gapMin).ok) continue;
    if (p.source === 'fill') fills++;
    const stop = connectBlocked(ps, pace);
    if (stop) {
      log(`  connect: ${list.length - done} waiting — ${stop}`);
      break;
    }
    if (p.source === 'network') {
      const nb = await networkBlocked(ps, p, true);
      if (nb) {
        waiting++;
        why = nb;
        continue;
      }
    }
    if (done) {
      const ms = rand(...gap);
      log(`  (connect: next in ${Math.round(ms / 1000)}s)`);
      await h.sleep(ms);
    }
    if (!ps.markConnect(p.person_key, 'sending')) {
      log(`  connect ${p.name}: not sent, it was cancelled or another login holds them now`);
      continue;
    }
    let state, err;
    try {
      [state, err] = await sendOne(page, h, log, p, cs, pace);
    } catch (e) {
      if (e.blocked) {
        ps.markConnect(p.person_key, 'queued', 'waiting: ' + e.message);
        const until = pace.startCooldown(e.message);
        log(`  connect: BLOCKED (${e.message}) — waits until ${until.toLocaleString()}`);
        break;
      }
      if (/ERR_NAME_NOT_RESOLVED|ERR_INTERNET|ERR_NETWORK_CHANGED|ERR_ADDRESS_UNREACHABLE|ERR_PROXY/.test(e.message)) {
        // the internet is down, nothing was sent: this person stays queued and the batch ends
        ps.markConnect(p.person_key, 'queued', 'waiting: no internet at the last try');
        log('  connect: no internet, the batch stops here');
        break;
      }
      [state, err] = ['failed', e.message.split('\n')[0].slice(0, 160)];
    }
    [state, err] = wentOutBefore(p, [state, err]);
    if (p.memberId) ps.db.prepare('UPDATE people SET member_id = coalesce(member_id, ?) WHERE person_key = ?').run(p.memberId, p.person_key);
    ps.db.prepare(`UPDATE connect_queue SET path = 'profile', company_key = coalesce(company_key, ?) WHERE person_key = ? AND login = ?`).run(p.company ?? null, p.person_key, logins.must());
    ps.markConnect(p.person_key, state, err);
    log(`  connect ${p.name}: ${state}${err ? ` (${err})` : ''}`);
    done++;
    if (/invitation limit/.test(err ?? '')) break;
    const st = inv.stuck(ps.db);
    if (st) { log(`  connect: STOPPED, ${st.text}`); break; }
  }
  if (waiting) log(`  connect: ${waiting} approved waiting — ${why}`);
  return done;
}

export default async ({ page, h, log, args = {} }) => {
  // { dry: 'in/slug' }: open that profile and report how Connect would be reached, without clicking it
  if (args.dry) {
    const [cs, ps, pace] = await Promise.all([fresh('company-store.js'), fresh('people-store.js'), fresh('pacing.js')]);
    const p = ps.db.prepare('SELECT * FROM people WHERE person_key = ?').get(args.dry);
    const [state, info] = await sendOne(page, h, log, { ...p, dry: true }, cs, pace);
    log(`dry run ${p.name}: ${state} — ${info ?? ''}`);
    return { summary: `dry run ${p.name}: ${state} ${info ?? ''}` };
  }
  // { dryInPlace: 'company/slug' }: open that company's People tab and report the queued people's card buttons
  if (args.dryInPlace) {
    const b = await (await import(pathToFileURL(path.join(root, 'src', 'net-browse.js')).href)).browser('people');
    await b.open(page, h, `https://www.linkedin.com/${args.dryInPlace}/people/`, 'people', 'people_tab', args.dryInPlace);
    await h.humanScroll(page, null, rand(900, 1800));
    await h.sleep(rand(2000, 4000));
    await sendInPlace(page, h, log, args.dryInPlace, { dry: true });
    return { summary: `dry in-place run on ${args.dryInPlace}` };
  }
  // the one policy (hold, pause, cooldown, quiet, caps, spacing unless your own click)
  const why = await (await fresh('control/policy.js')).check('invite', args);
  if (why) return { summary: `connect: nothing sent — ${why}` };
  const n = await drainConnects(page, h, log, { max: args.max ?? 3, source: args.source ?? null });
  const ps = await fresh('people-store.js');
  const c = ps.connectCounts();
  return { summary: `connect: ${n} handled — sent today ${c.today}, this week ${c.week}, still queued ${c.queued}` };
};
