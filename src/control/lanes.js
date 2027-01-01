// The lanes: work on a clock of its own, beside the queue. Loaded fresh every pass, so a lane can be edited without a
// restart. Each keeps its clock in the control kv (Q.kvGet / Q.kvSet) and respects Hold and policy.
//   systemLanes   run by the system process, whatever the logins do; no browser and no LinkedIn page: daily snapshot and
//                 digest, Focus re-rank, internet signals (Serper + Exa), the edge lane (tech, page changes, registers), the
//                 companies' websites (research and people), person signals, the nightly backup
//   workerLanes   run by each login's worker, for that login: posts by people at the accounts, its own conversations
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, openSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { reader } from '../machine.js';
import { state as kept } from '../state.js';
import { codeStamp } from '../stamp.js';
import * as logins from '../logins.js';
import { FLAGS } from '../node-flags.js';
import { state } from '../state.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const dataDir = path.join(root, 'data');

/** ctx: { Q (control queue), say, notify, mods, SHADOW } */
export async function systemLanes({ Q, say, notify, mods, SHADOW }) {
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
  // the morning preparation (scripts/morning.js, docs/design/campaign-system.md): each working day from 08:00, or when the
  // laptop is next on; then through the day whenever somebody new accepted or answered. It writes, it never sends
  if (!SHADOW && !state.morningChild) {
    try {
      const w = await fresh('campaigns/writer.js');
      const c = w.config();
      const hm = new Date().toTimeString().slice(0, 5);
      const firstRun = Q.kvGet('morningDay') !== today;
      if (c.enabled && new Date().getDay() % 6 && hm >= c.from && hm <= c.to && (firstRun || Date.now() - Number(Q.kvGet('morningAt') ?? 0) > c.everyMinutes * 60000) && (await (await mods()).policy.can('web')).ok) {
        Q.kvSet('morningAt', String(Date.now()));
        const t = firstRun ? null : await w.todo();
        if (firstRun || t.first.length + t.follow.length + t.answer.length + t.nudge.length + t.label.length) {
          Q.kvSet('morningDay', today);
          const child = spawn(process.execPath, [...FLAGS.lane, path.join(root, 'scripts', 'morning.js')], { cwd: root, stdio: 'ignore', windowsHide: true });
          state.morningChild = child;
          const kill = setTimeout(() => child.kill(), 40 * 60000);
          child.on('exit', () => {
            clearTimeout(kill);
            state.morningChild = null;
            if (!firstRun) return;
            fresh('campaigns/today.js').then((m) => m.data()).then((d) => notify(`${d.counts.reply} replies, ${d.counts.first + d.counts.follow} messages, ${d.counts.deals} deal steps and ${d.counts.decide} questions. Open http://127.0.0.1:9340/desk/today`, true, 'Today is prepared')).catch(() => {});
          });
          say(firstRun ? 'morning preparation started' : `writing for ${t.first.length + t.follow.length + t.answer.length + t.nudge.length} people`);
        }
      }
    } catch (e) {
      say(`morning preparation failed: ${e.message.split('\n')[0]}`);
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
  // (scripts/web-assets.js, a headless browser, gone when the list is done); otherwise websites are guessed here, with plain fetches.
  if (!SHADOW && Date.now() - (state.webLaneAt ?? 0) > 10 * 60000 && !state.webLaneChild) {
    state.webLaneAt = Date.now();
    try {
      if ((await (await mods()).policy.can('web')).ok) {
        const weblane = await fresh('accounts/weblane.js');
        const todo = reader() ? await weblane.due(30) : []; // nobody named a browser for it: the sites wait, and stay due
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
  // people named on the companies' own websites (scripts/website-people.js, its own headless browser): a dozen sites at a time
  if (!SHADOW && reader() && Date.now() - Number(Q.kvGet('websitePeople') ?? 0) > 60 * 60000 && !state.websiteChild) {
    Q.kvSet('websitePeople', String(Date.now()));
    try {
      if ((await (await mods()).policy.can('web')).ok) {
        const p = spawn(process.execPath, [...FLAGS.lane, path.join(root, 'scripts', 'website-people.js'), '12'], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
        state.websiteChild = p;
        let out = '';
        p.stdout.on('data', (d) => (out += d));
        const kill = setTimeout(() => p.kill(), 15 * 60000);
        p.on('exit', () => {
          clearTimeout(kill);
          state.websiteChild = null;
          const lines = out.trim().split('\n').filter((l) => /: \d+ people/.test(l));
          if (lines.length) say(`websites: ${lines.length} read, ${lines.reduce((n, l) => n + Number(l.match(/: (\d+) people/)[1]), 0)} people`);
        });
      }
    } catch (e) {
      say(`website people failed: ${String(e.message).split('\n')[0]}`);
    }
  }
  // people nobody has a reason to hold any more are let go, once a night (src/logins/owner.js releaseDue)
  if (!SHADOW && Q.kvGet('releaseDay') !== today && new Date().getHours() >= 3) {
    Q.kvSet('releaseDay', today);
    try {
      const n = (await fresh('people-store.js')).owner.releaseDue();
      if (n) say(`people: ${n} released, any login may invite them again`);
    } catch (e) {
      say(`releasing people failed: ${e.message.split('\n')[0]}`);
    }
  }
  await memoryCheck({ Q, say, notify, SHADOW });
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

/** ctx as above, plus login: whose worker this is */
export async function workerLanes({ Q, say, notify, mods, SHADOW, login }) {
  const mine = Q.ofLogin(login);
  // the lookout (src/inbox/lookout.js): a parked tab on the inbox list, looked at every few seconds, also while jobs run
  if (!SHADOW && !kept[`lookout ${login}`]) {
    kept[`lookout ${login}`] = setInterval(async () => { try { await (await fresh('inbox/lookout.js')).look({ login, Q, say, notify }); } catch (e) { say(`lookout failed: ${e.message.split('\n')[0]}`); } }, 3000);
  }
  // posts by the people at the top Focus accounts (src/tasks/read-person-posts.js): one small batch at a time, between the others.
  // Only once the loaded policy knows the kind, so it can never run without the quiet-window, cooldown and page-budget checks.
  if (!SHADOW && !Q.hasOpen('person-posts', login) && Date.now() >= mine.get('batchRestUntil', 0)) {
    try {
      const pp = await fresh('tasks/read-person-posts.js');
      const cfg = pp.config();
      const { policy } = await mods();
      if (cfg.enabled && Date.now() - Number(mine.get('personPosts') ?? 0) > cfg.everyMinutes * 60000 && policy.KINDS.includes('person-posts') && (await policy.can('person-posts', { __login: login })).ok) {
        mine.set('personPosts', String(Date.now()));
        const n = (await pp.due(cfg, login)).length;
        if (n) {
          Q.enqueue({ login, kind: 'person-posts', task: 'src/tasks/read-person-posts.js', args: {}, priority: Q.PRIORITY.batch, source: 'runner', dedupe: 'person-posts' });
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
        const last = new Date(Math.max(new Date(db.prepare('SELECT max(started_at) t FROM conversation_reads WHERE login = ?').get(login).t ?? 0), Number(mine.get('conversations') ?? 0)));
        let paste = null;
        try {
          paste = db.prepare(`SELECT min(pasted_at) t FROM outreach_channel WHERE pasted_at > ? AND login = ?`).get(last.toISOString(), login).t;
        } catch {} // the desk has not been opened yet
        const [lo, hi] = cfg.afterPasteMinutes;
        const wait = paste ? lo + (new Date(paste).getSeconds() / 60) * (hi - lo) : 0;
        const why = Date.now() - last > cfg.everyMinutes * 60000 ? 'due' : paste && Date.now() - new Date(paste) > wait * 60000 && !Q.kvGet(`lookout:${login}`)?.ok ? 'after a paste' : null;
        if (why && (await (await mods()).policy.can('network', { __login: login })).ok) {
          mine.set('conversations', String(Date.now()));
          Q.enqueue({ login, kind: 'network', task: 'src/tasks/read-conversations.js', args: { mode: 'read' }, priority: Q.PRIORITY.network, source: 'runner', dedupe: 'conversations' });
          say(`conversations: read queued (${why})`);
        }
      }
    } catch (e) {
      say(`conversations lane failed: ${e.message.split('\n')[0]}`);
    }
  }
  await memoryCheck({ Q, say, notify, SHADOW }, login);
}

/** memory warning (docs/design/memory-plan.md F.2): a notice, never a ceiling. Every 5 minutes; two high readings in a row
 *  raise it. The system process looks at itself; a worker at itself and its broker. */
async function memoryCheck({ Q, say, notify, SHADOW }, login = null) {
  const today = new Date().toLocaleDateString('sv-SE');
  if (!SHADOW && Date.now() - (state.memCheckAt ?? 0) > 5 * 60000) {
    state.memCheckAt = Date.now();
    try {
      const heapMB = Math.round(process.memoryUsage().heapUsed / 1048576);
      const d = !login ? null : await fetch(`http://127.0.0.1:${logins.get(login).ports.api}/api/diag`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json()).catch(() => null);
      const brokerMB = d?.memory?.rss ?? 0;
      if (d?.lastJob) Q.ofLogin(login).set('lastJobPeak', JSON.stringify({ ...d.lastJob, at: new Date().toISOString() }));
      const what = heapMB > 300 ? `${login ? `the worker of ${login}` : 'the system process'}: heap ${heapMB} MB (warning level 300)` : d?.relay && brokerMB > 200 ? `the broker of ${login}: ${brokerMB} MB resident (warning level 200)` : null;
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
}
