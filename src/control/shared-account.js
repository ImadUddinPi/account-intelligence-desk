// One LinkedIn account sits behind both systems (events: account-intelligence-desk, private equity: deal-flow-desk).
// Its limits belong to the account, not to a folder, so each system reads the other's counters before it works:
//   · weekly invitations (about 100 on LinkedIn's side): sends from BOTH systems count, combined ceiling SHARED_WEEK
//   · "invitation limit reached" marker (data/connect-limit.json) and the monthly people-browsing limit marker
//     (data/people-limit.json): when either system hits one, the other stops too
// The events system may work through more LinkedIn logins. Only its first one, L1, is the shared account: the others'
// invitations are never counted here, and their markers are kept in other files (data/logins/<id>/).
// Read-only: a system only ever writes its own files. A peer folder that is missing or unreadable counts as zero
// and as no marker. This file is identical in both repos; keep them the same.
import { readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { root } from '../settings.js';

export const SHARED_WEEK = 95;
const SHARED_LOGIN = 'L1';
const HOME = os.homedir();
/** every folder that drives the account (the system running this code is skipped) */
export const SYSTEMS = [
  { name: 'events', root: path.join(HOME, 'cc0-linkedin-copies') },
  { name: 'private equity', root: path.join(HOME, 'deal-flow-desk') },
];
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
export const peers = () => SYSTEMS.filter((s) => !same(s.root, root) && existsSync(s.root));

const SENT = "('sent','accepted','left_sent','closed')";
const weekAgo = () => new Date(Date.now() - 7 * 86400000).toISOString();

/** the shared account's invitations in the last 7 days, from one system's database: from its record of sends when it
 *  keeps one, else from its queue; only the shared login's where rows carry a login (a row without one is the shared login's) */
export function sent7d(sysRoot) {
  const f = path.join(sysRoot, 'data', 'people.db');
  if (!existsSync(f)) return 0;
  let d;
  try {
    d = new DatabaseSync(f, { readOnly: true });
    const cols = (t) => d.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    const mine = (c) => (c.includes('login') ? `AND coalesce(login, '${SHARED_LOGIN}') = '${SHARED_LOGIN}'` : '');
    const log = cols('invite_log');
    if (log.length) return d.prepare(`SELECT count(*) n FROM invite_log WHERE voided_at IS NULL AND at >= ? ${mine(log)}`).get(weekAgo()).n;
    return d.prepare(`SELECT count(*) n FROM connect_queue WHERE state IN ${SENT} AND done_at >= ? ${mine(cols('connect_queue'))}`).get(weekAgo()).n;
  } catch {
    return 0;
  } finally {
    try { d?.close(); } catch {}
  }
}

/** invitations the other system(s) sent in the last 7 days, in total and by system */
export function peerSent7d() {
  const by = peers().map((s) => ({ name: s.name, sent: sent7d(s.root) }));
  return { total: by.reduce((n, x) => n + x.sent, 0), by };
}

/** an unexpired limit marker written by another system (file: 'connect-limit.json' | 'people-limit.json') */
export function peerMarker(file) {
  for (const s of peers()) {
    try {
      const f = path.join(s.root, 'data', file);
      if (!existsSync(f)) continue;
      const l = JSON.parse(readFileSync(f, 'utf8'));
      if (new Date(l.until) > new Date()) return { ...l, from: s.name };
    } catch {}
  }
  return null;
}

/** what the account has used across both systems right now (dashboards and STATE files) */
export function ledger(ownSent7d = 0) {
  const p = peerSent7d();
  return { weekCeiling: SHARED_WEEK, ownSent7d, peers: p.by, combined7d: ownSent7d + p.total, left: Math.max(0, SHARED_WEEK - ownSent7d - p.total), connectLimit: peerMarker('connect-limit.json'), peopleLimit: peerMarker('people-limit.json') };
}
