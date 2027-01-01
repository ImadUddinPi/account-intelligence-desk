// Starts the whole system, hidden and in the background:  npm start
//   one system process   the dashboard, research and backups; it also starts a worker again when one is gone
//   one worker per login that has a browser and is enabled (data/logins.json), each with its own browser connection
// Safe to run at any time: whatever already runs stays, and the new copy of it ends by itself. A login that was paused stays
// paused. Stop everything with npm run stop. Log: data/control.log
//   --after 60   waits that many seconds first, so the browser and the network are up after a logon (scripts/autostart.js)
import path from 'node:path';
import { existsSync, rmSync } from 'node:fs';
import { root } from '../src/settings.js';
import { startRole } from '../src/proc.js';
import * as logins from '../src/logins.js';

const after = Number(process.argv[process.argv.indexOf('--after') + 1]);
if (process.argv.includes('--after') && after > 0) await new Promise((r) => setTimeout(r, after * 1000));
const stop = path.join(root, 'data', 'conductor.stop');
if (existsSync(stop)) rmSync(stop);
startRole('--system');
for (const l of logins.workable()) startRole('--login', l.id);
console.log(`started: the system process and ${logins.workable().map((l) => l.id).join(', ') || 'no login yet: none has a browser (data/logins.json)'}`);
