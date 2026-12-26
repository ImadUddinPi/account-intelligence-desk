// Nightly upkeep, run by the conductor's lanes right after the backup (npm run upkeep to run it by hand):
//   - indexes the hot queries rely on (CREATE INDEX IF NOT EXISTS, so safe to repeat; a missing table or column is skipped)
//   - PRAGMA optimize and a WAL checkpoint for every database
//   - queue rows finished more than 90 days ago are deleted from control.db (quota, vis_obs and snapshots are kept)
//   - control.log and now.log are rotated when they pass 5 MB (three kept)
// Rotating bridge.log is done where the bridge is started, because the bridge holds it open.
import { existsSync, readdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { open } from './db.js';
import { root } from './settings.js';

const INDEXES = {
  'people.db': [
    'connect_queue (state, done_at)', 'connect_queue (state, source, not_before)', 'connect_queue (company_key)',
    'people_links (company_key)', 'seen_cards (company_key)', 'outreach (stage, next_due_at)', 'outreach_events (kind, at)', 'vis_hidden (obs_id)',
    'connect_queue (login, state, done_at)', 'person_owner (login, state)', 'outreach_events (login, kind, at)',
  ],
  'accounts.db': [
    'account_snapshots (company_key, day)', 'account_events (kind, at)', 'signals (type, at)', 'signals (seen_at)', 'orgs (org_key)',
    'collector_runs (collector, at)', 'allocator_log (person_key)',
  ],
  'companies.db': ['companies (alias) WHERE alias IS NOT NULL', 'companies (enriched_at)'],
  'control.db': ['work (dedupe, state)', 'work (kind, state)', 'work (finished_at)'],
};
const DAY = 86400000;

export function rotate(file, max = 5 * 1024 * 1024, keep = 3) {
  try {
    if (!existsSync(file) || statSync(file).size < max) return false;
    for (let i = keep - 1; i >= 1; i--) if (existsSync(`${file}.${i}`)) renameSync(`${file}.${i}`, `${file}.${i + 1}`);
    renameSync(file, `${file}.1`);
    return true;
  } catch {
    return false;
  }
}

export function upkeep() {
  const out = { indexes: 0, skipped: [], checkpointed: 0, workDeleted: 0, rotated: [] };
  const dataDir = path.join(root, 'data');
  for (const [file, list] of Object.entries(INDEXES)) {
    if (!existsSync(path.join(dataDir, file))) continue;
    const db = open(file);
    for (const spec of list) {
      const name = 'ix_' + spec.replace(/ WHERE.*/, '').replace(/[^a-z0-9]+/gi, '_').replace(/_$/, '');
      try {
        db.exec(`CREATE INDEX IF NOT EXISTS ${name} ON ${spec}`);
        out.indexes++;
      } catch (e) {
        out.skipped.push(`${file}:${spec} (${e.message.split('\n')[0]})`);
      }
    }
  }
  try {
    const db = open('control.db');
    out.workDeleted = Number(db.prepare(`DELETE FROM work WHERE state IN ('done','failed','cancelled') AND finished_at < ?`).run(new Date(Date.now() - 90 * DAY).toISOString()).changes);
  } catch {}
  for (const f of readdirSync(dataDir).filter((n) => n.endsWith('.db'))) {
    try {
      const db = open(f);
      db.exec('PRAGMA optimize');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      out.checkpointed++;
    } catch {}
  }
  for (const f of ['control.log', 'now.log']) if (rotate(path.join(dataDir, f))) out.rotated.push(f);
  return out;
}

if (process.argv[1]?.endsWith('upkeep.js')) console.log(JSON.stringify(upkeep(), null, 1));
