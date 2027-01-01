// Processes of this system: their lock files, and starting one in the background.
// A lock holds the process id and when that process started, so an id the system has given to something else since is not
// mistaken for ours. On Linux the start is kept as the kernel counts it (mark), which no change of the clock can move. Lock files from before (only the id) are understood too.
import { spawn, execFile } from 'node:child_process';
import { mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from './settings.js';
import { FLAGS } from './node-flags.js';
import { WINDOWS, markOf } from './machine.js';

export const powershell = (cmd) => new Promise((r) => execFile('powershell.exe', ['-NoProfile', '-Command', cmd], { windowsHide: true, timeout: 20000 }, (e, out) => r(e ? '' : out.trim())));
export const startedAt = () => new Date(Date.now() - process.uptime() * 1000).toISOString();

const read = (file) => {
  try {
    const t = readFileSync(file, 'utf8').trim();
    return t.startsWith('{') ? JSON.parse(t) : { pid: Number(t), started: null };
  } catch {
    return null;
  }
};
const lives = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};
/** the process id in a lock file when a process with that id is running (quick; does not look at its start time) */
export function pidOf(file) {
  const l = read(file);
  return l?.pid && lives(l.pid) ? l.pid : null;
}
/** the lock's holder when it is really that process: same id and same start time */
export async function holderOf(file) {
  const l = read(file);
  if (!l?.pid || !lives(l.pid)) return null;
  if (!l.started) return l;
  if (l.mark) return markOf(l.pid) === l.mark ? l : null;
  if (!WINDOWS) return l; // could not tell: treat it as the holder
  const t = await powershell(`(Get-Process -Id ${Number(l.pid)} -ErrorAction SilentlyContinue).StartTime.ToUniversalTime().ToString('o')`);
  return !t || Math.abs(new Date(t) - new Date(l.started)) < 5000 ? l : null; // could not tell: treat it as the holder
}
/** take a lock for this process; false when another process holds it. Given back when the process ends. */
export async function takeLock(file) {
  mkdirSync(path.dirname(file), { recursive: true });
  for (let i = 0; i < 3; i++) {
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid, started: startedAt(), ...(markOf(process.pid) ? { mark: markOf(process.pid) } : {}) }), { flag: 'wx' });
      process.on('exit', () => {
        if (read(file)?.pid === process.pid) rmSync(file, { force: true });
      });
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (await holderOf(file)) return false;
      rmSync(file, { force: true }); // left by a process that is gone
    }
  }
  return false;
}

/** start scripts/conductor.js in a role ('--system', or '--login L1'), hidden and on its own */
export function startRole(...role) {
  const out = openSync(path.join(root, 'data', 'conductor.out.log'), 'a');
  const env = { ...process.env };
  delete env.AID_LOGIN; // the role says it
  const child = spawn(process.execPath, [...FLAGS.control, path.join(root, 'scripts', 'conductor.js'), ...role], { cwd: root, env, detached: true, stdio: ['ignore', out, out], windowsHide: true });
  child.unref();
  return child.pid;
}
