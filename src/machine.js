// What differs from one computer to the next: how a process is told apart, how a notice is shown, which program reads the
// public websites. The rest of the code asks here and never the operating system.
//   data/machine.json (this computer only, optional): { reader: { program | channel, args }, notices: true | false }
// Which browser a LinkedIn login works in stands in data/logins.json, where Claude is found in data/ai.json. What is not
// assigned is left alone and says so; nothing is guessed. `node handoff/check.mjs` lists what is assigned.
import { spawn } from 'node:child_process';
import { readFileSync, readlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { root } from './settings.js';

export const WINDOWS = process.platform === 'win32';
export const home = os.homedir();
export const machine = () => {
  try { return JSON.parse(readFileSync(path.join(root, 'data', 'machine.json'), 'utf8')); } catch { return {}; }
};

/** how the headless browser for public websites is started (playwright's launch options), or null: nobody named one. Never a
 *  LinkedIn login's browser: this one has a throw-away profile and is signed in to nothing */
export function reader() {
  const r = machine().reader;
  if (r?.program) return { executablePath: r.program, headless: true, args: r.args ?? [] };
  if (r?.channel) return { channel: r.channel, headless: true, args: r.args ?? [] };
  return WINDOWS ? { channel: 'msedge', headless: true } : null;
}
export const NO_READER = 'no browser is named for reading websites (data/machine.json, reader)';

/** a process as it is known for good on Linux: the start of this boot and the process's own start, in clock ticks. The id alone is
 *  given to something else later. null on other systems, and when there is no such process */
export function markOf(pid) {
  if (process.platform !== 'linux') return null;
  try {
    const stat = readFileSync(`/proc/${Number(pid)}/stat`, 'utf8');
    return `${readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()} ${stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]}`;
  } catch {
    return null;
  }
}

/** is a Chromium browser open on this data folder? On Linux and macOS it keeps a link there that names its process */
export function folderInUse(folder) {
  let to;
  try { to = readlinkSync(path.join(folder, 'SingletonLock')); } catch { return false; } // no link: closed
  const pid = Number(to.slice(to.lastIndexOf('-') + 1));
  if (!pid || to.slice(0, to.lastIndexOf('-')) !== os.hostname()) return false; // left by a crash, or copied from another computer
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** a notice on the screen. It is written in the log in any case, so one that cannot be shown is no failure */
export function notice(title, text) {
  if (machine().notices === false) return;
  const quiet = { detached: true, stdio: 'ignore', windowsHide: true };
  const q = (s) => String(s).replace(/'/g, "''");
  const p = WINDOWS
    ? spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command',
      `Add-Type -AssemblyName System.Windows.Forms; $n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true; $n.ShowBalloonTip(20000, '${q(title)}', '${q(text)}', 'Info'); Start-Sleep 25; $n.Dispose()`], quiet)
    : process.platform === 'darwin' ? spawn('osascript', ['-e', `display notification ${JSON.stringify(String(text))} with title ${JSON.stringify(String(title))}`], quiet)
      : spawn('notify-send', ['--app-name=LinkedIn desk', '--expire-time=20000', String(title), String(text)], quiet);
  p.on('error', () => {}).unref();
}

/** opens a page in the browser this computer opens links with */
export function show(url) {
  const [cmd, args] = WINDOWS ? ['powershell.exe', ['-NoProfile', '-Command', 'Start-Process', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => console.log(`open it yourself: ${url}`)).unref();
}
