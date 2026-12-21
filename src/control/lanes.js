// The conductor's lanes that need no browser and no LinkedIn page: daily snapshot and digest, Focus re-rank, internet
// signals (Serper + Exa), the edge lane (tech, page changes, registers), the website research process and the nightly
// backup. Split out of scripts/conductor.js and loaded fresh every pass, so a lane can be edited without restarting
// the conductor. Each lane keeps its own clock in the control kv (Q.kvGet / Q.kvSet) and respects Hold and policy.
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, openSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const dataDir = path.join(root, 'data');
let lastWebCheck = 0;
let lastWebServerCheck = 0;

/** ctx: { Q (control queue), say, notify, mods, SHADOW } */
export async function runLanes({ Q, say, notify, mods, SHADOW }) {
  // account coverage: one snapshot per day (stage history for trends; stage changes become account events)
  const today = new Date().toLocaleDateString('sv-SE');
  if (!SHADOW && Q.kvGet('accountsSnapshot') !== today && new Date().getHours() >= 6) {
    try {
      const [ladder, as] = await Promise.all([fresh('accounts/ladder.js'), fresh('accounts/store.js')]);
      const r = await ladder.compute({ include: 'all' });
      const changes = as.snapshot(r.accounts);
      Q.kvSet('accountsSnapshot', today);
      say(`accounts: snapshot of ${r.accounts.length} accounts${changes.length ? `, ${changes.length} changed stage` : ''}`);
    } catch (e) {
      say(`accounts snapshot failed: ${e.message.split('\n')[0]}`);
    }
  }
  // the morning digest: once a day after 08:00, written to data/digests/<day>.md, with a notification
  if (!SHADOW && Q.kvGet('digestDay') !== today && new Date().getHours() >= 8) {
    Q.kvSet('digestDay', today);
    try {
      const { text, d } = await (await fresh('accounts/digest.js')).markdown();
      const dir = path.join(root, 'data', 'digests');
      (await import('node:fs')).mkdirSync(dir, { recursive: true });
      (await import('node:fs')).writeFileSync(path.join(dir, `${today}.md`), text);
      const todo = d.desk.filter((c) => !c.hold).length;
      say(`digest: data/digests/${today}.md (${todo} to message, ${d.accepted.length} accepted, ${d.planned.n} invitations planned)`);
      notify(`${todo} to message · ${d.accepted.length} accepted in 24 h · ${d.planned.n} invitations planned today. Open http://127.0.0.1:9340/accounts/digest`, true, 'Morning digest');
    } catch (e) {
      say(`digest failed: ${e.message.split('\n')[0]}`);
    }
  }
  // Focus 50 (Phase C): re-rank the pool every hour as research arrives (no pages; team decisions re-rank at once)
  if (!SHADOW && Date.now() - Number(Q.kvGet('focusRefresh') ?? 0) > 60 * 60000) {
    Q.kvSet('focusRefresh', String(Date.now()));
    try {
      await (await fresh('accounts/focus.js')).refresh({ say });
    } catch (e) {
      say(`focus re-rank failed: ${e.message.split('\n')[0]}`);
    }
  }
  // internet signals (Serper news + web, Exa pages) for Focus and Watch: no browser, no LinkedIn; respects Hold
  {
    const bc = JSON.parse(readFileSync(path.join(root, 'config', 'accounts.json'), 'utf8')).search ?? {};
    if (!SHADOW && bc.enabled && Date.now() - Number(Q.kvGet('searchLane') ?? 0) > (bc.everyMinutes ?? 15) * 60000) {
      Q.kvSet('searchLane', String(Date.now()));
      try {
        if ((await (await mods()).policy.can('web')).ok) {
          const r = await (await fresh('accounts/searchlane.js')).run({ say: (t) => say(t) });
          if (r.done) say(`search lane: ${r.done} accounts${r.left ? `, ${r.left} failed` : ''}`);
        }
      } catch (e) {
        say(`search lane failed: ${String(e.message).split('\n')[0]}`);
      }
    }
  }
  // edge lane (docs/research/overlooked-intel.md): technology set-up, page changes and company registers; no LinkedIn pages
  if (!SHADOW && Date.now() - Number(Q.kvGet('edgeLane') ?? 0) > 6 * 60000) {
    Q.kvSet('edgeLane', String(Date.now()));
    try {
      if ((await (await mods()).policy.can('web')).ok) {
        const r = await (await fresh('accounts/edgelane.js')).run({ say: (t) => say(t), max: 4 });
        if (r.done) say(`edge lane: ${r.done} accounts`);
      }
    } catch (e) {
      say(`edge lane failed: ${String(e.message).split('\n')[0]}`);
    }
  }
  // the website research lane (scripts/web-assets.js) runs as its own process; keep it running
  if (!SHADOW && Date.now() - lastWebCheck > 10 * 60000) {
    lastWebCheck = Date.now();
    let alive = false;
    try {
      process.kill(Number(readFileSync(path.join(dataDir, 'web-assets.lock'), 'utf8')), 0);
      alive = true;
    } catch {}
    if (!alive) {
      spawn(process.execPath, [path.join(root, 'scripts', 'web-assets.js')], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true }).unref();
      say('web research lane started');
    }
  }
  // the dashboard process (scripts/web-server.js) once data/web.enabled exists; its log is data/web.log
  if (!SHADOW && existsSync(path.join(dataDir, 'web.enabled')) && Date.now() - lastWebServerCheck > 60000) {
    lastWebServerCheck = Date.now();
    let alive = false;
    try {
      process.kill(Number(readFileSync(path.join(dataDir, 'web.lock'), 'utf8')), 0);
      alive = true;
    } catch {}
    if (!alive) {
      const log = path.join(dataDir, 'web.log');
      (await fresh('upkeep.js')).rotate(log);
      const out = openSync(log, 'a');
      spawn(process.execPath, [path.join(root, 'scripts', 'web-server.js')], { cwd: root, detached: true, stdio: ['ignore', out, out], windowsHide: true }).unref();
      say('dashboard process started');
    }
  }
  // nightly backup of the databases and the written copy, 14 days kept (src/backup.js)
  if (!SHADOW && Q.kvGet('backupDay') !== today && new Date().getHours() >= 2) {
    Q.kvSet('backupDay', today);
    try {
      const r = (await fresh('backup.js')).backup();
      say(`backup: ${r.files} files to data/backups/${r.day}${r.pruned ? `, ${r.pruned} old day(s) removed` : ''}`);
      const u = (await fresh('upkeep.js')).upkeep();
      say(`upkeep: ${u.indexes} indexes, ${u.checkpointed} databases checkpointed${u.workDeleted ? `, ${u.workDeleted} old queue rows removed` : ''}${u.rotated.length ? `, rotated ${u.rotated.join(', ')}` : ''}`);
    } catch (e) {
      say(`backup failed: ${e.message.split('\n')[0]}`);
    }
  }
}
