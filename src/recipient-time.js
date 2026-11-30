// Recipient local time: when is a good moment to reach this person? Benchmarks favour Tuesday to Thursday, 9-11am and
// 2-4pm in the recipient's time, and avoid nights and weekends. The time zone is estimated from the person's LinkedIn
// location text (region plus a few well-known states / cities); unknown location = no preference.
import { regionOf } from './regions.js';

const has = (t, words) => words.some((w) => new RegExp(`(^|[^a-z])${w}([^a-z]|$)`).test(t));

export function tzOf(location) {
  const t = String(location ?? '').toLowerCase();
  if (!t.trim()) return null;
  const region = regionOf(location);
  if (region === 'AU') {
    if (has(t, ['perth', 'western australia'])) return 'Australia/Perth';
    if (has(t, ['brisbane', 'queensland', 'gold coast'])) return 'Australia/Brisbane';
    if (has(t, ['adelaide', 'south australia'])) return 'Australia/Adelaide';
    return 'Australia/Sydney';
  }
  if (region === 'EU') {
    if (has(t, ['united kingdom', 'uk', 'england', 'scotland', 'wales', 'london', 'manchester', 'birmingham', 'leeds', 'glasgow', 'edinburgh', 'bristol', 'liverpool', 'ireland', 'dublin', 'portugal', 'lisbon', 'lisboa', 'porto'])) return 'Europe/London';
    if (has(t, ['finland', 'helsinki', 'estonia', 'tallinn', 'latvia', 'riga', 'lithuania', 'vilnius', 'greece', 'athens', 'romania', 'bucharest', 'bulgaria', 'ukraine'])) return 'Europe/Helsinki';
    return 'Europe/Berlin';
  }
  if (region === 'NA') {
    if (has(t, ['california', 'ca', 'washington', 'oregon', 'nevada', 'seattle', 'san francisco', 'los angeles', 'san diego', 'las vegas', 'vancouver', 'british columbia', 'bc'])) return 'America/Los_Angeles';
    if (has(t, ['colorado', 'utah', 'arizona', 'montana', 'idaho', 'new mexico', 'denver', 'calgary', 'alberta'])) return 'America/Denver';
    if (has(t, ['texas', 'tx', 'houston', 'dallas', 'austin', 'chicago', 'illinois', 'minnesota', 'missouri', 'tennessee', 'nashville', 'louisiana', 'wisconsin', 'oklahoma', 'kansas', 'iowa', 'alabama', 'mexico', 'manitoba'])) return 'America/Chicago';
    return 'America/New_York';
  }
  return null;
}

const fmt = new Map();
function parts(tz, ms) {
  if (!fmt.has(tz)) fmt.set(tz, new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
  const o = {};
  for (const p of fmt.get(tz).formatToParts(new Date(ms))) o[p.type] = p.value;
  return { dow: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(o.weekday), h: Number(o.hour) + Number(o.minute) / 60 };
}

/** 0 = a poor moment (night or weekend), 1 = business hours Mon / Fri, 2 = business hours Tue-Thu, 3 = Tue-Thu peak (9-11, 14-16) */
export function windowScore(tz, ms) {
  if (!tz) return 2; // unknown location: neutral
  const { dow, h } = parts(tz, ms);
  if (dow >= 5 || h < 8.5 || h >= 17) return 0;
  const mid = dow >= 1 && dow <= 3;
  const peak = (h >= 9 && h < 11) || (h >= 14 && h < 16);
  return mid ? (peak ? 3 : 2) : peak ? 2 : 1;
}
