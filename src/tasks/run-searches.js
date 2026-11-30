// Runs the saved searches in config/searches.json. For each search: open it, apply filters, walk the result
// pages, and store every job in data/jobs.db keyed by LinkedIn's job id.
//   - a job already stored is only "sighted" again (no click, no duplicate row)
//   - a job without a stored description is opened once and its description saved
// args: { only: "<search name>" } runs a single search.
// Per-search options (searches.json): maxPages (default 3), maxNewPerRun (default 40),
// titleMatch (regex; only jobs whose title matches are opened for their description, the rest are just sighted).
import { readFileSync, appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as li from '../linkedin.js';
import * as store from '../store.js';
import { root } from '../settings.js';
import { writeJson } from '../export.js';
import { codeStamp } from '../stamp.js';

// A failed JSON write must never fail the run: the database already holds the data.
function syncJson(log) {
  try {
    return writeJson();
  } catch (e) {
    log(`  jobs.json not updated: ${e.message.split('\n')[0]}`);
    return null;
  }
}

export default async ({ page, h, log, args, trigger }) => {
  const all = JSON.parse(readFileSync(path.join(root, 'config', 'searches.json'), 'utf8')).searches;
  // only: exact name, or a prefix ending in * (e.g. "gtm-remote-*")
  const only = args?.only;
  const todo = all.filter((s) => (only ? (only.endsWith('*') ? s.name.startsWith(only.slice(0, -1)) : s.name === only) : s.enabled));
  if (!todo.length) throw new Error(args?.only ? `no search named "${args.only}"` : 'no enabled searches in config/searches.json');
  if (todo.length > 2 && Math.random() < 0.5) todo.reverse(); // not always in file order

  const runId = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  store.startRun(runId, trigger ?? null);
  const results = [];
  let totalSeen = 0;
  let totalNew = 0;

  const policy = await import(pathToFileURL(path.join(root, 'src', 'control', 'policy.js')).href + `?t=${codeStamp()}`);
  for (const s of todo) {
    // safe step: the one policy (hold, pause jobs, off, preempted by more urgent work, Stop)
    const why = await policy.check('jobs', { ignoreQuiet: true, ...args });
    if (why) {
      log(`stopping: ${why} — ${todo.length - results.length} search(es) not run`);
      break;
    }
    log(`search "${s.name}": ${s.keywords}`);
    const r = { name: s.name, ok: true, count: null, seen: 0, new: 0, described: 0, reposts: 0, skippedKnown: 0, skippedTitle: 0, failedDetail: 0, pages: 0 };
    try {
      await li.openSearch(page, { keywords: s.keywords, geoId: s.geoId, distance: s.distance });
      const f = await li.applyFilters(page, s.filters ?? {});
      if (f.failed.length) log(`  filters that did not apply: ${f.failed.join(', ')}`);
      r.count = await li.resultCount(page);
      log(`  ${r.count ?? '?'} results at ${await li.currentLocation(page)}`);

      const maxPages = s.maxPages ?? 3;
      const maxNew = s.maxNewPerRun ?? 40;
      const titleRe = s.titleMatch ? new RegExp(s.titleMatch, 'i') : null;
      const seenThisSearch = new Set();
      for (let p = 1; p <= maxPages; p++) {
        r.pages = p;
        await li.loadAllCards(page);
        const cards = (await li.listCards(page)).filter((c) => c.jobId && !seenThisSearch.has(c.jobId));
        if (!cards.length) break;
        for (const c of cards) {
          seenThisSearch.add(c.jobId);
          const st = store.recordSighting(c, s.name, runId);
          r.seen++;
          if (st.isNew) r.new++;
          if (!st.needsDetail) {
            r.skippedKnown++;
            continue;
          }
          if (titleRe && !titleRe.test(c.title ?? '')) {
            r.skippedTitle++;
            continue; // sighted only: title does not match this search's titleMatch
          }
          if (r.described + r.failedDetail >= maxNew) continue; // picked up on a later run
          if (!(await li.openCardById(page, c.jobId))) {
            r.failedDetail++;
            log(`  could not open ${c.jobId} (${c.title})`);
            continue;
          }
          await h.pause('read'); // a person would at least glance at it
          const d = await li.readDetail(page);
          if (!d || d.jobId !== c.jobId || !d.description) {
            r.failedDetail++;
            log(`  no description for ${c.jobId} (${c.title})`);
            continue;
          }
          const twin = store.saveDetail(c.jobId, d);
          r.described++;
          if (twin) r.reposts++;
          log(`  + ${d.title} — ${d.company} [${c.jobId}] ${d.description.length} chars${twin ? ` (repost of ${twin})` : ''}`);
        }
        log(`  page ${p}: ${cards.length} cards`);
        if (p === maxPages || !(await li.goToNextPage(page))) break;
      }
      log(`  seen ${r.seen}, new ${r.new}, descriptions saved ${r.described}, already stored ${r.skippedKnown}${r.skippedTitle ? `, title not matching ${r.skippedTitle}` : ''}${r.failedDetail ? `, failed ${r.failedDetail}` : ''}`);
    } catch (e) {
      r.ok = false;
      r.error = e.message.split('\n')[0];
      log(`  failed: ${r.error}`);
      await page.keyboard.press('Escape').catch(() => {});
    }
    totalSeen += r.seen;
    totalNew += r.new;
    results.push(r);
    syncJson(log); // keep data/jobs.json current even if a later search fails
    await h.pause('read');
    if (Math.random() < 0.35) await h.pause('read'); // sometimes linger longer between searches
  }

  const ok = results.filter((x) => x.ok);
  const summary = `${ok.length}/${results.length} searches ok — ${totalSeen} seen, ${totalNew} new, ${results.reduce((a, x) => a + x.described, 0)} descriptions saved`;
  store.finishRun(runId, totalSeen, totalNew, summary);
  const json = syncJson(log); // final write so the run record itself is included
  if (json) log(`jobs.json updated: ${json.count} jobs -> ${json.file}`);
  mkdirSync(path.join(root, 'data', 'runs'), { recursive: true });
  appendFileSync(path.join(root, 'data', 'runs', `${new Date().toLocaleDateString('sv-SE')}.jsonl`), JSON.stringify({ runId, at: new Date().toISOString(), results }) + '\n');
  return { summary, runId, results, store: store.stats() };
};
