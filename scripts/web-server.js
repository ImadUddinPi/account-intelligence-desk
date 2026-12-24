// The dashboard on its own, without the conductor. Since the memory plan (docs/design/memory-plan.md, Phase B) the conductor
// serves the dashboard itself (src/web-host.js); this script is for running the dashboard alone:  npm run web
// Lock data/web.lock, log to stdout.
import path from 'node:path';
import { readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { root } from '../src/settings.js';
import { startWebHost } from '../src/web-host.js';

const lock = path.join(root, 'data', 'web.lock');
if (existsSync(lock)) {
  try {
    process.kill(Number(readFileSync(lock, 'utf8')), 0);
    console.log('already running');
    process.exit(0);
  } catch {}
}
writeFileSync(lock, String(process.pid));
process.on('exit', () => {
  try {
    if (Number(readFileSync(lock, 'utf8')) === process.pid) rmSync(lock);
  } catch {}
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
const say = (m) => console.log(`${new Date().toLocaleString('sv-SE')} [web] ${m}`);
process.on('uncaughtException', (e) => say(`error: ${e.stack?.split('\n').slice(0, 3).join(' | ')}`));
process.on('unhandledRejection', (e) => say(`rejection: ${e?.message ?? e}`));

startWebHost({ say });
