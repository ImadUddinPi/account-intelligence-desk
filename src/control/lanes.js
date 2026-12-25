// The conductor's lanes that need no browser and no LinkedIn page: daily snapshot and digest, Focus re-rank, internet
// signals (Serper + Exa), the edge lane (tech, page changes, registers), the website research process and the nightly
// backup. Split out of scripts/conductor.js and loaded fresh every pass, so a lane can be edited without restarting
// the conductor. Each lane keeps its own clock in the control kv (Q.kvGet / Q.kvSet) and respects Hold and policy.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, openSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root, settings } from '../settings.js';
import { codeStamp } from '../stamp.js';
import * as logins from '../logins.js';
import { FLAGS } from '../node-flags.js';
import { state } from '../state.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const dataDir = path.join(root, 'data');

/** ctx: { Q (control queue), say, notify, mods, SHADOW } */
export async function runLanes({ Q, say, notify, mods, SHADOW }) {
  const mine = Q.ofLogin(); // the clocks of the login whose worker this is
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
  // approved copy that has gone out of date (a fact expired, the show passed, a stronger opening turned up): once a day,
  // before the digest. Only a list for the campaign page and the digest; approved copy is never rewritten here.
  if (!SHADOW && Q.kvGet('copyRefreshDay') !== today && new Date().getHours() >= 6) {
    Q.kvSet('copyRefreshDay', today);
    try {
      const items = (await fresh('outreach/hooks.js')).toRefresh();
      Q.kvSet('copyRefresh', { at: new Date().toISOString(), items });
      if (items.length) say(`copy: ${items.length} account(s) to refresh (${items.slice(0, 3).map((x) => x.name).join(', ')})`);
    } catch (e) {
      say(`copy refresh check failed: ${e.message.split('\n')[0]}`);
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
  // the website research lane: every 10 minutes, when it is allowed to run. Companies with a website to read go to a short-lived child
  // (scripts/web-assets.js, headless Edge, gone when the list is done); otherwise websites are guessed here, with plain fetches.
  if (!SHADOW && Date.now() - (state.webLaneAt ?? 0) > 10 * 60000 && !state.webLaneChild) {
    state.webLaneAt = Date.now();
    try {
      if ((await (await mods()).policy.can('web')).ok) {
        const weblane = await fresh('accounts/weblane.js');
        const todo = await weblane.due(30);
        if (todo.length) {
          writeFileSync(path.join(dataDir, 'web-assets.todo.json'), JSON.stringify(todo));
          const child = spawn(process.execPath, [...FLAGS.lane, path.join(root, 'scripts', 'web-assets.js')], { cwd: root, stdio: 'ignore', windowsHide: true });
          state.webLaneChild = child;
          const kill = setTimeout(() => child.kill(), 30 * 60000);
          child.on('exit', () => { clearTimeout(kill); state.webLaneChild = null; });
          say(`web research lane started for ${todo.length} companies`);
        } else {
          await weblane.guessRound({ say: (t) => Q.log(`web: ${t}`), max: 15 });
        }
      }
    } catch (e) {
      say(`web lane failed: ${String(e.message).split('\n')[0]}`);
    }
  }
  // posts by the people at the top Focus accounts (src/tasks/read-person-posts.js): one small batch at a time, between the others.
  // Only once the loaded policy knows the kind, so it can never run without the quiet-window, cooldown and page-budget checks.
  if (!SHADOW && !Q.hasOpen('person-posts') && Date.now() >= mine.get('batchRestUntil', 0)) {
    try {
      const pp = await fresh('tasks/read-person-posts.js');
      const cfg = pp.config();
      const { policy } = await mods();
      if (cfg.enabled && Date.now() - Number(mine.get('personPosts') ?? 0) > cfg.everyMinutes * 60000 && policy.KINDS.includes('person-posts') && (await policy.can('person-posts')).ok) {
        mine.set('personPosts', String(Date.now()));
        const n = (await pp.due(cfg)).length;
        if (n) {
          Q.enqueue({ kind: 'person-posts', task: 'src/tasks/read-person-posts.js', args: {}, priority: Q.PRIORITY.batch, source: 'runner', dedupe: 'person-posts' });
          say(`person posts: batch queued (${n} people at ${cfg.topRank ? `the top ${cfg.topRank}` : 'the Focus'} accounts due)`);
        }
      }
    } catch (e) {
      say(`person posts lane failed: ${e.message.split('\n')[0]}`);
    }
  }
  // your LinkedIn conversations (src/tasks/read-conversations.js): every few hours in working time, and 20 to 40 minutes after
  // a message was put in a chat box, so the desk sees that it went out
  if (!SHADOW) {
    try {
      const rc = await fresh('tasks/read-conversations.js');
      const cfg = rc.config();
      const hour = new Date().getHours();
      if (cfg.enabled && hour >= cfg.fromHour && hour < cfg.toHour) {
        const { db } = await fresh('people-store.js');
        const last = new Date(Math.max(new Date(db.prepare('SELECT max(started_at) t FROM conversation_reads WHERE login = ?').get(logins.must()).t ?? 0), Number(mine.get('conversations') ?? 0)));
        let paste = null;
        try {
          paste = db.prepare(`SELECT min(pasted_at) t FROM outreach_channel WHERE pasted_at > ? AND login = ?`).get(last.toISOString(), logins.must()).t;
        } catch {} // the desk has not been opened yet
        const [lo, hi] = cfg.afterPasteMinutes;
        const wait = paste ? lo + (new Date(paste).getSeconds() / 60) * (hi - lo) : 0;
        const why = Date.now() - last > cfg.everyMinutes * 60000 ? 'due' : paste && Date.now() - new Date(paste) > wait * 60000 ? 'after a paste' : null;
        if (why && (await (await mods()).policy.can('network')).ok) {
          mine.set('conversations', String(Date.now()));
          Q.enqueue({ kind: 'network', task: 'src/tasks/read-conversations.js', args: { mode: 'read' }, priority: Q.PRIORITY.network, source: 'runner', dedupe: 'conversations' });
          say(`conversations: read queued (${why})`);
        }
      }
    } catch (e) {
      say(`conversations lane failed: ${e.message.split('\n')[0]}`);
    }
  }
  // what people at the accounts did lately (src/accounts/personsignals.js), from the posts and profiles already stored: no page
  try {
    const psig = await fresh('accounts/personsignals.js');
    if (!SHADOW && Date.now() - Number(Q.kvGet('personSignals') ?? 0) > psig.config().everyMinutes * 60000) {
      Q.kvSet('personSignals', String(Date.now()));
      const r = psig.derive();
      if (r.signals) say(`person signals: ${r.people} people with something from the last two weeks`);
    }
  } catch (e) {
    say(`person signals failed: ${e.message.split('\n')[0]}`);
  }
  // memory warning (docs/design/memory-plan.md F.2): a notice, never a ceiling. Every 5 minutes; two high readings in a row raise it.
  if (!SHADOW && Date.now() - (state.memCheckAt ?? 0) > 5 * 60000) {
    state.memCheckAt = Date.now();
    try {
      const heapMB = Math.round(process.memoryUsage().heapUsed / 1048576);
      const d = await fetch(`http://127.0.0.1:${settings.ports.api}/api/diag`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json()).catch(() => null);
      const brokerMB = d?.memory?.rss ?? 0;
      if (d?.lastJob) mine.set('lastJobPeak', JSON.stringify({ ...d.lastJob, at: new Date().toISOString() }));
      const what = heapMB > 300 ? `control process heap ${heapMB} MB (warning level 300)` : d?.relay && brokerMB > 200 ? `broker ${brokerMB} MB resident (warning level 200)` : null;
      state.memHigh = what ? (state.memHigh ?? 0) + 1 : 0;
      if (what && state.memHigh >= 2) {
        Q.kvSet('memoryWarning', JSON.stringify({ at: new Date().toISOString(), what, control: heapMB > 300 }));
        say(`memory warning: ${what}`);
        if (Q.kvGet('memoryNotifyDay') !== today) {
          Q.kvSet('memoryNotifyDay', today);
          notify(`Memory warning: ${what}. Something is being kept that should not be; see the dashboard banner.`, true, 'Memory warning');
        }
      }
    } catch {}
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
