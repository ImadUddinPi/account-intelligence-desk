// Pause / resume the background LinkedIn research without stopping the runner.
//   node scripts/pause.js on [kind...]   kinds: posts companies people jobs network (default: all)
//   node scripts/pause.js off            resume everything
//   node scripts/pause.js                show what is paused and where each kind stands
// Pausing writes data/pause.json (read by the runner and the tasks: the running search finishes, nothing new
// starts) and data/pause-snapshot.json (progress at the moment of pausing: what is done, what runs next).
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { root } from '../src/settings.js';
import { codeStamp } from '../src/stamp.js';

const data = path.join(root, 'data');
const pauseFile = path.join(data, 'pause.json');
const snapFile = path.join(data, 'pause-snapshot.json');
const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);

async function progress() {
  const out = { at: new Date().toISOString() };
  // posts
  try {
    const names = JSON.parse(readFileSync(path.join(root, 'config', 'post-searches.json'), 'utf8')).queries.map((q) => q.name);
    const db = new DatabaseSync(path.join(data, 'posts.db'), { readOnly: true });
    const done = new Set(db.prepare('SELECT DISTINCT query FROM post_queries WHERE error IS NULL').all().map((x) => x.query));
    const posts = db.prepare('SELECT count(*) n FROM posts').get().n;
    db.close();
    out.posts = { searches: names.length, done: names.filter((n) => done.has(n)).length, pending: names.filter((n) => !done.has(n)), postsStored: posts };
  } catch (e) {
    out.posts = { error: e.message };
  }
  // companies
  try {
    const cs = await fresh('company-store.js');
    const cp = await fresh('company-plan.js');
    const cfg = cp.loadConfig();
    const plan = cp.plan(cs.queryStats(), cfg);
    const by = (s) => plan.filter((q) => q.status === s);
    const all = await cs.allCompanies({ minScore: cfg.campaign?.minScore });
    out.companies = {
      searches: plan.length,
      done: by('done').map((q) => q.name),
      skipped: plan.length - by('done').length - by('pending').length,
      pendingCount: by('pending').length,
      nextUp: by('pending').slice(0, 12).map((q) => q.name),
      aboutPagesPending: (await cs.toEnrich(cfg.defaults?.enrichMinScore ?? 30, 100000)).length,
      companiesStored: all.length,
      tiers: Object.fromEntries(['target', 'secondary', 'review', 'excluded'].map((t) => [t, all.filter((c) => c.tier === t).length])),
    };
  } catch (e) {
    out.companies = { error: e.message };
  }
  // people (once that task exists)
  try {
    const ps = await fresh('people-store.js');
    out.people = ps.progress();
  } catch {}
  return out;
}

const [cmd, ...kinds] = process.argv.slice(2);
if (cmd === 'on') {
  const p = { kinds: kinds.length ? kinds : ['all'], since: new Date().toISOString(), reason: 'paused by hand' };
  writeFileSync(pauseFile, JSON.stringify(p, null, 2));
  const snap = { pause: p, ...(await progress()) };
  writeFileSync(snapFile, JSON.stringify(snap, null, 2));
  console.log(`paused: ${p.kinds.join(', ')} (the search in progress finishes, nothing new starts)`);
  console.log(`progress saved to ${snapFile}`);
} else if (cmd === 'off') {
  if (existsSync(pauseFile)) rmSync(pauseFile);
  console.log('resumed: the runner picks up the pending work within a couple of minutes');
} else {
  console.log(existsSync(pauseFile) ? `PAUSED ${readFileSync(pauseFile, 'utf8')}` : 'not paused');
  const p = await progress();
  console.log(JSON.stringify({ ...p, posts: { ...p.posts, pending: p.posts?.pending?.length }, companies: { ...p.companies, done: p.companies?.done?.length } }, null, 2));
}
