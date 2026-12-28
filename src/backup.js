// Nightly backup: a consistent copy of every database in data/ (SQLite VACUUM INTO, safe while the system runs and
// WAL files are in use) plus the written copy (data/copy, data/assets, data/copy-approvals.json, data/message-style.md) and the logins (data/logins.json, data/logins/). Secrets are never copied. One folder per day under
// data/backups/, the newest 14 kept. Restore: stop the conductor and bridge, copy the files from a day's folder back
// into data/ (drop the matching *-wal / *-shm files first). Run by hand with:  npm run backup
import { existsSync, mkdirSync, readdirSync, rmSync, cpSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { root } from './settings.js';

const KEEP = 14;
export function backup() {
  const data = path.join(root, 'data');
  const day = new Date().toLocaleDateString('sv-SE');
  const dir = path.join(data, 'backups', day);
  mkdirSync(dir, { recursive: true });
  let files = 0;
  for (const f of readdirSync(data).filter((n) => n.endsWith('.db'))) {
    const out = path.join(dir, f);
    if (existsSync(out)) rmSync(out); // VACUUM INTO needs a new file; a second run the same day replaces it
    const db = new DatabaseSync(path.join(data, f), { readOnly: true });
    try {
      db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
      files++;
    } finally {
      db.close();
    }
  }
  for (const n of ['copy', 'assets', 'copy-approvals.json', 'logins.json', 'message-style.md', 'message-anchors.md', 'ready-answers.md', 'desk.json', 'ai.json', 'email-project.json']) {
    if (!existsSync(path.join(data, n))) continue;
    cpSync(path.join(data, n), path.join(dir, n), { recursive: true });
    files++;
  }
  // each added login's own small files (limits, tab, timetable); never a browser folder, should someone keep one there
  if (existsSync(path.join(data, 'logins'))) for (const id of readdirSync(path.join(data, 'logins'))) {
    for (const n of readdirSync(path.join(data, 'logins', id)).filter((x) => /\.jsonl?$/.test(x))) {
      cpSync(path.join(data, 'logins', id, n), path.join(dir, 'logins', id, n));
      files++;
    }
  }
  const days = readdirSync(path.join(data, 'backups')).filter((n) => /^\d{4}-\d\d-\d\d$/.test(n)).sort();
  const old = days.slice(0, Math.max(0, days.length - KEEP));
  for (const d of old) rmSync(path.join(data, 'backups', d), { recursive: true, force: true });
  return { day, files, pruned: old.length };
}
