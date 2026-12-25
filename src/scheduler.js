// Timetables. Each entry fires at its listed times on its listed days, each shifted by a per-day random jitter so
// runs never land on the same minute twice. A run that was missed (bridge down, Edge closed) still fires if things
// come back within graceMinutes.
//   config/plan.json      the conductor's timetable (scripts/conductor.js) — the one in use
//   config/schedule.json  the bridge's built-in timetable — kept empty since the control plane (the bridge reads it
//                         with the default exports below and simply finds nothing to do)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { root } from './settings.js';
import * as logins from './logins.js';

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// deterministic 0..1 from a string, so a given day/entry/time always gets the same jitter
function seeded(str) {
  let x = 2166136261;
  for (const c of str) x = Math.imul(x ^ c.charCodeAt(0), 16777619);
  return ((x >>> 0) % 100000) / 100000;
}

/** Actual fire moment of entry@time on the day of `day`. */
function fireAt(entry, time, day, seed = '') {
  const [hh, mm] = time.split(':').map(Number);
  const d = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hh, mm, 0);
  const jitterMs = seeded(`${ymd(day)}|${entry.name}|${time}${seed}`) * (entry.jitterMinutes ?? 0) * 60_000;
  return new Date(d.getTime() + jitterMs);
}

const runsOn = (entry, day) => !entry.days || entry.days.includes(day.getDay()); // 0=Sun … 6=Sat

/** a timetable over `file`, remembering what fired in `stateFile`; seed: shifts the minutes (one per login) */
export function timetable(file, stateFile, seed = '') {
  const load = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { entries: [] });
  const save = (s) => writeFileSync(file, JSON.stringify(s, null, 2) + '\n');
  const loadState = () => (existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {});
  function markFired(key) {
    const today = key.split('|')[0];
    const state = Object.fromEntries(Object.entries(loadState()).filter(([k]) => k.startsWith(today))); // drop old days
    state[key] = new Date().toISOString();
    writeFileSync(stateFile, JSON.stringify(state, null, 1));
  }
  /** Entries whose fire moment has passed (within grace) and that have not fired yet today. */
  function dueEntries(now = new Date()) {
    const state = loadState();
    const out = [];
    for (const entry of load().entries ?? []) {
      if (!entry.enabled || !runsOn(entry, now)) continue;
      for (const time of entry.times ?? []) {
        const key = `${ymd(now)}|${entry.name}|${time}`;
        const at = fireAt(entry, time, now, seed);
        const grace = (entry.graceMinutes ?? 90) * 60_000;
        if (!state[key] && now >= at && now - at <= grace) out.push({ entry, key, time });
      }
    }
    return out;
  }
  /** each entry with its next upcoming fire moment */
  function nextRuns(now = new Date()) {
    const state = loadState();
    return (load().entries ?? []).map((entry) => {
      let next = null;
      for (let add = 0; add < 8 && !next; add++) {
        const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + add);
        if (!runsOn(entry, day)) continue;
        const times = (entry.times ?? [])
          .map((t) => ({ t, at: fireAt(entry, t, day, seed) }))
          .filter(({ t, at }) => !state[`${ymd(day)}|${entry.name}|${t}`] && at > now)
          .sort((a, b) => a.at - b.at);
        if (times.length) next = times[0].at.toLocaleString('sv-SE').slice(0, 16);
      }
      return { ...entry, next: entry.enabled ? next : null };
    });
  }
  return { load, save, markFired, dueEntries, nextRuns };
}

// the bridge's own timetable (src/bridge.js imports these names)
const bridgeTable = timetable(path.join(root, 'config', 'schedule.json'), path.join(root, 'data', 'schedule-state.json'));
export const loadSchedule = bridgeTable.load;
export const saveSchedule = bridgeTable.save;
export const markFired = bridgeTable.markFired;
export const dueEntries = bridgeTable.dueEntries;
export const nextRuns = bridgeTable.nextRuns;
/** the workers' timetable: one set of entries, and each login fires them at its own minutes and remembers what it fired */
export const plan = (login = logins.must()) => timetable(path.join(root, 'config', 'plan.json'), logins.pathOf(login, 'plan-state.json'), logins.seedOf(login));
