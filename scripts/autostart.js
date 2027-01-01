// Starts the whole system hidden, a minute after every logon:  npm run autostart:install | autostart:remove
//   Windows   a shortcut in the Startup folder (scripts/autostart.ps1)
//   Linux     ~/.config/autostart/linkedin-desk.desktop, which every desktop starts with the session, so the browser it opens
//             gets a screen. A computer without a desktop has no logon to wait for: use a systemd user unit there
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../src/settings.js';
import { WINDOWS, home } from '../src/machine.js';

const action = process.argv[2];
if (!['install', 'remove'].includes(action)) {
  console.log('usage: node scripts/autostart.js install | remove');
  process.exit(1);
}
if (WINDOWS) {
  console.log(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts', 'autostart.ps1'), action], { encoding: 'utf8' }).trim());
} else if (process.platform === 'linux') {
  const dir = path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'autostart');
  const file = path.join(dir, 'linkedin-desk.desktop');
  if (action === 'remove') rmSync(file, { force: true });
  else {
    const word = (s) => `"${s.replace(/(["`$\\])/g, '\\$1').replace(/\\/g, '\\\\').replace(/%/g, '%%')}"`; // as the desktop entry rules ask
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, ['[Desktop Entry]', 'Type=Application', 'Name=LinkedIn desk', 'Comment=Starts the outreach system in the background', `Path=${root}`,
      `Exec=${word(process.execPath)} ${word(path.join(root, 'scripts', 'start.js'))} --after 60`, 'Terminal=false', 'NoDisplay=true', ''].join('\n'));
  }
  console.log(`${action === 'remove' ? 'removed' : 'installed'} ${file}`);
} else console.log('not built for this system: start it with npm start');
