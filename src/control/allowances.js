// Allowance pacer: use the allowances fully even when the computer is only on for part of the day
// (docs/design/control-plane.md §6). For each allowance it knows the base, what is used, what should be used by
// now (pro rata of today's active minutes, i.e. outside quiet windows), and a catch-up target that carries unused
// allowance over from the days the computer was off, always within hard safety ceilings:
//   invitations   per day: fill.perDay + unused of the last carryDays days, never above connectPerDay and the weekly
//                 room; the gap between invitations shrinks (down to minGapFloorMinutes) when time is short
//   page views    per day: dailyPageBudget + unused of the last carryDays days, at most maxFactor × base
//   monthly views (people tabs / searches, profile re-checks): expected pace by day of month; behind = do it first
// Every allowance is one login's: the functions take a login, by default this process's.
// Nothing here opens pages: it only answers "how much today, how fast, what first". Settings: config/pacing.json
// "allowances". Quiet windows (night, lunch, evening) are never skipped.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { open, version } from '../db.js';
import { memo } from '../memo.js';
import { state } from '../state.js';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import * as logins from '../logins.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const json = (rel, d = {}) => {
  try {
    return JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
  } catch {
    return d;
  }
};
const DAY = 86400000;
const ymd = (d) => d.toLocaleDateString('sv-SE');
const startOf = (d) => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
};
const atTime = (hhmm, base) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  const d = new Date(base);
  d.setHours(h, m, 0, 0);
  return d;
};

export function settings() {
  const a = json('config/pacing.json').allowances ?? {};
  return {
    invites: { carryDays: 3, maxFactor: 1.5, minGapFloorMinutes: 5, ...(a.invites ?? {}) },
    pages: { carryDays: 2, maxFactor: 1.5, networkReserve: 30, ...(a.pages ?? {}) },
    monthly: { behindShare: 0.1, ...(a.monthly ?? {}) },
    rests: { behindFrom: 0.1, minFactor: 0.35, skipLongBreakFrom: 0.2, ...(a.rests ?? {}) },
    stretch: { enabled: true, minHours: 9, chance: 0.5, invitesExtra: [2, 4], pagesFactor: [1.1, 1.25], weekExtra: 5, ...(a.stretch ?? {}) },
  };
}

let deps = null;
async function load() {
  if (deps && Date.now() - deps.at < 5 * 60000) return deps;
  const [pace, inv, qt] = await Promise.all([fresh('pacing.js'), fresh('control/invitations.js'), fresh('quota.js')]);
  deps = { pace, inv, qt, at: Date.now() };
  return deps;
}
let pdb = null;
let cdb = null;
const peopleDb = () => (pdb ??= open('people.db'));
const companiesDb = () => (cdb ??= open('companies.db'));

/** minutes between a and b that are outside quiet windows (by interval arithmetic) */
export async function activeMinutes(a, b, login = logins.must()) {
  const { pace } = await load();
  const lo = a.getTime();
  const hi = b.getTime();
  if (hi <= lo) return 0;
  let quiet = 0;
  for (const [f, t] of pace.quietIntervals(a, b, null, login)) quiet += Math.min(t, hi) - Math.max(f, lo);
  return Math.round((hi - lo - quiet) / 60000);
}
/** share of today's active minutes already behind us (0..1) */
async function dayProgress(now = new Date(), login = logins.must()) {
  const s = startOf(now);
  const total = await activeMinutes(s, new Date(s.getTime() + DAY), login);
  return total ? (await activeMinutes(s, now, login)) / total : 1;
}

// ---------------------------------------------------------------- stretch days
// A day on which the computer worked a lot of hours may, now and then, go past the daily quota: a few more invitations
// and a little more page budget. It needs both: the day is long (LinkedIn work in at least minHours different clock
// hours) and a per-day random draw comes up (chance). Short days never stretch. The weekly cap may rise by weekExtra on
// such a day; the LinkedIn limit / cooldown checks and connectPerDay are never relaxed. The day's draw is fixed by
// the date, so it does not flip back and forth. State is written to data/stretch.json for invitations.caps().
const hash01 = (s) => {
  let h = 2166136261;
  for (const ch of String(s)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return (h >>> 0) / 4294967296;
};
const minute = () => Math.floor(Date.now() / 60000);
/** the stretch-day answer, reused for 5 minutes (it only changes with the day and the hours worked) */
export function stretch(now, login = logins.must()) {
  if (now) return stretchBuild(now, login);
  return memo(`alw.stretch.${login}`, `${codeStamp()}|${ymd(new Date())}|${Math.floor(Date.now() / 300000)}`, () => stretchBuild(new Date(), login));
}
function stretchBuild(now, login) {
  const cfg = settings().stretch;
  const day = ymd(now);
  const draw = (k) => hash01(day + k + logins.seedOf(login)); // each login has its own long days
  const none = { active: false, day, hours: 0, picked: false, invitesExtra: 0, pagesFactor: 1, weekExtra: 0 };
  if (!cfg.enabled) return none;
  let hours = 0;
  try {
    const cdb2 = open('control.db');
    const rows = cdb2.prepare("SELECT started_at FROM work WHERE started_at >= ? AND login = ? AND kind IN ('invite','people','companies','assets','network','jobs','posts','person-posts')").all(startOf(now).toISOString(), login);
    hours = new Set(rows.map((r) => new Date(r.started_at).getHours())).size;
  } catch {}
  const picked = (cfg.force ?? []).includes(day) || draw('stretch') < cfg.chance; // force: dates the team chose by hand
  const lerp = ([a, b], u) => a + (b - a) * u;
  const out = {
    active: picked && hours >= cfg.minHours,
    day,
    hours,
    picked,
    invitesExtra: Math.floor(lerp(cfg.invitesExtra, draw('inv')) + 0.5),
    pagesFactor: Math.round(lerp(cfg.pagesFactor, draw('pg')) * 100) / 100,
    weekExtra: cfg.weekExtra,
  };
  // data/stretch.json is read by invitations.caps(); write it only when something in it changed
  const sig = JSON.stringify([out.active, out.day, out.invitesExtra, out.pagesFactor, out.weekExtra]);
  state.stretchWritten ??= {};
  if (day === ymd(new Date()) && state.stretchWritten[login] !== sig) try {
    writeFileSync(logins.pathOf(login, 'stretch.json'), JSON.stringify({ ...out, at: new Date().toISOString() }));
    state.stretchWritten[login] = sig;
  } catch {}
  return out;
}

// ---------------------------------------------------------------- invitations
/** today's invitation target with catch-up, and how far apart they may go to make it */
export const invites = (now, login = logins.must()) => (now ? invitesBuild(now, login) : memo(`alw.invites.${login}`, `${codeStamp()}|${version(peopleDb())}|${minute()}`, () => invitesBuild(new Date(), login)));
async function invitesBuild(now, login) {
  const { inv } = await load();
  const cfg = settings().invites;
  const ps = json('config/people-searches.json');
  const db = peopleDb();
  const cap = inv.caps(db, login);
  const own = logins.get(login).caps ?? {};
  const hardDay = cap.day;
  const perDay = Math.min(hardDay, own.perDay ?? ps.fill?.perDay ?? 13);
  const weekCap = own.week ?? ps.connectPerWeek ?? 90;
  const sentOn = (d) => inv.sentBetween(db, startOf(d).toISOString(), new Date(startOf(d).getTime() + DAY).toISOString(), login);
  let carry = 0;
  const days = [];
  for (let i = 1; i <= cfg.carryDays; i++) {
    const d = new Date(startOf(now).getTime() - i * DAY + 3600000);
    const n = sentOn(d);
    days.push({ day: ymd(d), sent: n });
    carry += Math.max(0, perDay - n);
  }
  const c = inv.counts(db, login);
  const st = Math.abs(now - Date.now()) < 60000 ? stretch(null, login) : stretch(now, login);
  const weekRoom = Math.max(0, weekCap + (st.active ? st.weekExtra : 0) - c.week);
  const extra = st.active ? st.invitesExtra : 0;
  const target = Math.min(hardDay, Math.floor(perDay * cfg.maxFactor) + extra, perDay + carry + extra, c.today + weekRoom);
  const left = Math.max(0, target - c.today);
  const end = atTime(ps.fill?.to ?? '23:50', now);
  const minutesLeft = now < end ? await activeMinutes(now, end, login) : 0;
  const normalGap = ps.fill?.minGapMinutes ?? 8;
  // spread what is left over the active time left (with some slack), never closer than the floor
  const gap = left ? Math.max(cfg.minGapFloorMinutes, Math.min(normalGap, Math.floor((minutesLeft * 0.85) / left))) : normalGap;
  return { perDay, carry, carriedFrom: days, target, sentToday: c.today, left, minutesLeft, gapMinutes: gap, hardDay, weekRoom, stretch: st };
}

// ---------------------------------------------------------------- daily page views
export const pages = (now, login = logins.must()) => (now ? pagesBuild(now, login) : memo(`alw.pages.${login}`, `${codeStamp()}|${version(companiesDb())}|${minute()}`, () => pagesBuild(new Date(), login)));
async function pagesBuild(now, login) {
  const cfg = settings().pages;
  const base = logins.get(login).caps?.pagesPerDay ?? json('config/people-searches.json').dailyPageBudget ?? 260;
  const db = companiesDb();
  const usedOn = (d) => db.prepare('SELECT sum(n) n FROM login_page_views WHERE day = ? AND login = ?').get(ymd(d), login).n ?? 0;
  let carry = 0;
  for (let i = 1; i <= cfg.carryDays; i++) carry += Math.max(0, base - usedOn(new Date(startOf(now).getTime() - i * DAY + 3600000)));
  const st = Math.abs(now - Date.now()) < 60000 ? stretch(null, login) : stretch(now, login);
  const cap = Math.round(Math.min(base * cfg.maxFactor, base + carry) * (st.active ? st.pagesFactor : 1));
  const used = usedOn(now);
  const progress = await dayProgress(now, login);
  const expected = Math.round(cap * progress);
  return { base, carry, cap, factor: cap / base, used, expected, behind: cap ? Math.max(0, (expected - used) / cap) : 0, progress };
}
/** a kind's page budget today (companies has its own larger base; both scale by the same catch-up factor) */
export async function pageCap(kind, login = logins.must()) {
  const p = await pages(null, login);
  if (kind === 'companies') {
    const cb = json('config/company-searches.json').defaults?.dailyPageBudget ?? 300;
    return Math.round(Math.min(cb * settings().pages.maxFactor, cb + p.carry));
  }
  return p.cap;
}

/** the page cap for a kind today: the batches (people, companies, assets) stop networkReserve pages before the day's cap,
 *  so the small network tasks (acceptance check, Sent-invitation tracker, inventory) always have pages left to run */
export async function pageCapFor(kind, login = logins.must()) {
  const cap = await pageCap(kind === 'companies' ? 'people' : kind, login); // one shared page counter: company searches stop where people searches do
  return kind === 'network' ? cap : Math.max(0, cap - (settings().pages.networkReserve ?? 30));
}

// ---------------------------------------------------------------- monthly commercial-use shares
export async function monthly(now, login = logins.must()) {
  const { qt } = await load();
  if (now) return monthlyBuild(now, qt, login);
  return memo(`alw.monthly.${login}`, `${codeStamp()}|${version(qt.db)}|${minute()}`, () => monthlyBuild(new Date(), qt, login));
}
function monthlyBuild(now, qt, login) {
  const s = qt.summary(login);
  const tz = json('config/visibility.json').quota?.monthTimeZone ?? 'America/Los_Angeles';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false }).formatToParts(now).map((x) => [x.type, Number(x.value)]));
  const daysInMonth = new Date(p.year, p.month, 0).getDate();
  const progress = Math.min(1, (p.day - 1 + p.hour / 24) / daysInMonth);
  const out = {};
  for (const share of ['people', 'recheck', 'invite']) {
    const plan = s.plan?.[share] ?? 0;
    const used = s.used?.[share] ?? 0;
    const expected = Math.round(plan * progress);
    out[share] = { plan, used, expected, behind: plan ? Math.max(0, (expected - used) / plan) : 0, daysLeft: daysInMonth - p.day + 1, perDayLeft: Math.ceil(Math.max(0, plan - used) / Math.max(1, daysInMonth - p.day + 1)) };
  }
  return { month: s.month, progress, ...out };
}

// ---------------------------------------------------------------- what the conductor does with it
/** rest multiplier after a batch (1 = normal; smaller when today's pages are behind pace) and whether to skip a long break */
export async function restAdvice(login = logins.must()) {
  const cfg = settings().rests;
  const p = await pages(null, login);
  if (p.behind < cfg.behindFrom) return { factor: 1, skipLong: false, behind: p.behind };
  return { factor: Math.max(cfg.minFactor, 1 - p.behind * 2), skipLong: p.behind >= cfg.skipLongBreakFrom, behind: p.behind };
}
/** batch kinds to take first because their allowance is behind pace (people: monthly people share) */
export async function behindKinds(login = logins.must()) {
  const m = await monthly(null, login);
  return m.people.behind >= settings().monthly.behindShare ? ['people'] : [];
}

/** everything, for the Operations page */
export async function summary(login = logins.must()) {
  const [i, p, m, r] = await Promise.all([invites(null, login), pages(null, login), monthly(null, login), restAdvice(login)]);
  return { invites: i, pages: p, monthly: m, rests: r };
}
