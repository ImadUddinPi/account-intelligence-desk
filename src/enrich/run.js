// The enrichment of a list on a deal page (docs/design/enrichment.md): what the owner ticked in the panel is looked up for the
// companies they chose, and written into the list as it is found.
//   start(key, options)   checks, keeps a copy of the list as it is, writes down the wish, and starts a process of its own
//   work(key)             the work itself (scripts/enrich.js)
//   status(key)           how far it is, for the page: { state, options, done (0 to 1), left (minutes), got, notes }
//   stop(key) · takeBack(key) · sources() · shows(key, theirs)
// Nothing here writes to a person, opens LinkedIn, or spends Clay credits. Each value keeps where it is from.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import { FLAGS } from '../node-flags.js';
import { clean, estimate, lacks, peopleOf, pick, rowsOf, SHOWN, THEIRS } from '../desk/wants.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const { slugOf, readCopy } = await fresh('outreach/copyfile.js');
const dir = path.join(root, 'data', 'assets');
const at = (key, kind) => path.join(dir, `${slugOf(key)}.${kind}`);
const read = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const write = (f, v) => { const tmp = `${f}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(v, null, 1) + '\n'); renameSync(tmp, f); };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const list = (key) => read(at(key, 'sample.json'));

export function status(key) {
  const s = read(at(key, 'enrich.json'));
  if (!s) return null;
  const quiet = Date.now() - new Date(s.at).getTime();
  if (s.state === 'running' && ((s.pid && !alive(s.pid)) || (!s.pid && quiet > 60000))) return { ...s, state: 'failed', why: 'it stopped half way. What was found until then is in the list' };
  return { ...s, stopping: existsSync(at(key, 'enrich.stop')) };
}
export async function sources() {
  const [clay, blitz, web] = await Promise.all([fresh('enrich/clay.js'), fresh('enrich/blitz.js'), fresh('enrich/web.js')]);
  const w = web.left();
  const b = await blitz.info();
  return { clay: clay.ready(), blitz: b, web: { ok: w.serper + w.exa > 0, left: w.serper + w.exa, why: w.serper + w.exa ? null : 'the searches of this month are used up' }, sites: { ok: true } };
}
/** for the panel: the city of the show gives a first idea of where the people should be */
export const about = (key) => { const c = readCopy(slugOf(key)); return { city: c?.event?.city ?? null }; };

export async function start(key, options) {
  const s = list(key);
  if (!s) return { ok: false, error: 'build the list first' };
  if (status(key)?.state === 'running') return { ok: false, error: 'it is running already' };
  if (read(at(key, 'sample.state.json'))?.state === 'building' && Date.now() - new Date(read(at(key, 'sample.state.json')).at).getTime() < 20 * 60000) return { ok: false, error: 'the list is being built right now' };
  const o = clean(options);
  if (!o.get.length && !o.questions.length) return { ok: false, error: 'choose at least one thing to get' };
  const rows = pick(s, o);
  if (!rows.length) return { ok: false, error: o.which === 'gaps' ? 'nothing is missing any more' : 'no company is chosen' };
  mkdirSync(path.join(dir, 'versions'), { recursive: true });
  const before = `${slugOf(key)}.${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  copyFileSync(at(key, 'sample.json'), path.join(dir, 'versions', before));
  for (const old of readdirSync(path.join(dir, 'versions')).filter((f) => f.startsWith(`${slugOf(key)}.2`)).sort().slice(0, -5)) rmSync(path.join(dir, 'versions', old)); // the last five are kept
  rmSync(at(key, 'enrich.stop'), { force: true });
  const now = new Date().toISOString();
  write(at(key, 'enrich.json'), { state: 'running', key, options: o, names: rows.map((r) => r.name), before, built_at: s.built_at, started_at: now, at: now, pid: null, stage: 'starting', done: 0, left: estimate(s, o, await sources()).minutes, got: {}, used: {}, notes: [] });
  const p = spawn(process.execPath, [...FLAGS.control, path.join(root, 'scripts', 'enrich.js'), key], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true });
  p.on('error', () => {});
  p.unref();
  return { ok: true, n: rows.length };
}
export function stop(key) { if (status(key)?.state !== 'running') return { ok: false, error: 'nothing is running' }; writeFileSync(at(key, 'enrich.stop'), ''); return { ok: true }; }
/** the list as it was before the last enrichment */
export function takeBack(key) {
  const s = status(key);
  const f = s?.before && path.join(dir, 'versions', s.before);
  if (!f || !existsSync(f) || s.state === 'running') return { ok: false, error: s?.state === 'running' ? 'stop it first' : 'there is nothing to take back' };
  if (list(key)?.built_at !== s.built_at) return { ok: false, error: 'the list has been built again since' };
  copyFileSync(f, at(key, 'sample.json'));
  write(at(key, 'enrich.json'), { ...s, state: 'back', at: new Date().toISOString(), before: null });
  return { ok: true };
}
/** what their file shows, changed without looking anything up */
export function shows(key, theirs) {
  const s = list(key);
  if (!s) return { ok: false, error: 'build the list first' };
  s.theirs = (Array.isArray(theirs) ? theirs : SHOWN).filter((x) => THEIRS.some((t) => t.id === x));
  write(at(key, 'sample.json'), s);
  return { ok: true };
}

// ---------------------------------------------------------------- the work
const SUB = /^(www\d?|web|app|en|m|shop|store|go|get|corporate|corp|global|africa|ng|ke|za|uk|us|eu|mea)\./;
/** the addresses a company's people may work under: the site's own, without a prefix, and the registered name */
export function domainsOf(r) {
  let h;
  try { h = new URL(r.website ?? r.site).hostname.toLowerCase(); } catch { return []; }
  const w = h.split('.');
  const reg = w.slice(w.length > 2 && w.at(-1).length === 2 && /^(co|com|org|net|gov|edu|ac)$/.test(w.at(-2)) ? -3 : -2).join('.');
  return [...new Set([reg, h.replace(SUB, '')])];
}

export async function work(key, { say = () => {} } = {}) {
  let s = read(at(key, 'enrich.json'));
  if (!s || s.state !== 'running') return { ok: false, why: 'nothing was asked for' };
  const [clay, blitz, mail, ppl, res, web, sample, { unsaid }, keep] = await Promise.all(['enrich/clay.js', 'enrich/blitz.js', 'enrich/email.js', 'enrich/people.js', 'enrich/research.js', 'enrich/web.js', 'campaigns/sample.js', 'campaigns/writer.js', 'enrich/keep.js'].map(fresh));
  const o = s.options;
  const first = list(key);
  const show = first.asked ?? first.show;
  const copy = readCopy(slugOf(key));
  const facts = (copy?.claims ?? []).filter((c) => c.verified_at).map((c) => c.says);
  const src = await sources();
  const on = (k) => o.sources[k] && src[k]?.ok;
  const plan = estimate(first, { ...o, which: 'found', names: s.names }, src).by;
  const stages = Object.entries(plan).filter(([, sec]) => sec > 0);
  const whole = Math.max(1, stages.reduce((n, [, sec]) => n + sec, 0));
  const t0 = Date.now();
  let passed = 0; // seconds of the plan that are behind us
  const save = (more = {}) => { s = { ...s, ...more, pid: process.pid, at: new Date().toISOString() }; write(at(key, 'enrich.json'), s); };
  const note = (t) => { say(t); s.notes = [...s.notes, t].slice(-12); };
  const got = (k, n = 1) => { s.got[k] = (s.got[k] ?? 0) + n; };
  const stopped = () => existsSync(at(key, 'enrich.stop'));
  /** the rows as they are now: the page or a rebuild may have changed the list meanwhile */
  const rows = () => { const m = new Map(rowsOf(list(key)).map((r) => [r.name, r])); return s.names.map((n) => m.get(n)).filter(Boolean); };
  const patch = (name, v) => { const l = list(key); const r = rowsOf(l).find((x) => x.name === name); if (r) { Object.assign(r, v); write(at(key, 'sample.json'), l); } };
  const setPeople = (r, people) => patch(r.name, { people, contact: people[0] });
  const stage = async (id, name, todo, fn) => {
    const sec = plan[id] ?? 0;
    if (todo.length && !stopped()) {
      let did = 0;
      const step = (n = 1) => { did += n; const done = Math.min(0.99, (passed + sec * Math.min(1, did / todo.length)) / whole); const spent = (Date.now() - t0) / 1000; save({ done, left: Math.max(1, Math.ceil((done > 0.15 ? (spent / done) * (1 - done) : whole * (1 - done)) / 60)) }); };
      save({ stage: name });
      await fn(todo, step).catch((e) => note(`${name}: ${String(e.message).split('\n')[0]}`));
    }
    passed += sec;
    save({ done: Math.min(0.99, passed / whole) });
  };
  save();
  const want = (k) => o.get.includes(k);
  const L = { say: note, stopped };

  await stage('address', 'Finding their websites', want('facts') || want('people') || want('emails') ? rows().filter((r) => !(r.website || r.site)) : [], async (todo, step) => {
    if (!on('web')) return note('websites are not looked for: the web search is off');
    for (const [name, url] of await res.addresses(todo, show, { onDone: step, stopped })) { patch(name, { website: url }); got('websites'); }
  });

  await stage('facts', 'Company facts', want('facts') ? rows().filter((r) => lacks(r, 'facts', o)) : [], async (todo, step) => {
    const sites = todo.filter((r) => domainsOf(r).length);
    if (on('clay')) {
      let seen = 0;
      const a = await clay.ask('companies', sites.flatMap((r) => domainsOf(r).map((d) => ({ id: `${r.name}#${d}`, query: clay.companyQuestion(d) }))), { ...L, onDone: (n) => { const k = Math.floor((n / Math.max(1, sites.length)) * todo.length) - seen; if (k > 0) { step(k); seen += k; } } });
      const near = (x, y) => { const w = (t) => String(t ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ''); return w(x).startsWith(w(y).slice(0, 5)) || w(y).startsWith(w(x).slice(0, 5)); };
      for (const r of sites) {
        const hits = domainsOf(r).flatMap((d) => a.get(`${r.name}#${d}`) ?? []);
        const c = hits.find((x) => near(x.name, r.name)) ?? (hits.length === 1 ? hits[0] : null);
        if (c) { patch(r.name, { linkedin: r.linkedin ?? c.linkedin_url, size: r.size ?? c.size, industry: c.industry ?? r.industry, hq: [...new Set([c.location, c.country].filter(Boolean))].join(', ') || r.hq }); got('facts'); }
      }
    } else note('company facts need Clay, which is off');
    if (on('blitz')) await keep.inTurn(rows().filter((r) => !r.linkedin && domainsOf(r).length), 4, async (r) => { const p = await blitz.pageOf(domainsOf(r).at(-1), key).catch(() => null); if (p?.url) patch(r.name, { linkedin: p.url }); }, stopped);
  });

  await stage('people', 'People', want('people') ? rows().filter((r) => o.renew || lacks(r, 'people', o)) : [], async (todo, step) => {
    const found = new Map(todo.map((r) => [r.name, []]));
    if (on('clay')) {
      const asks = todo.flatMap((r, i) => ppl.questions(r, domainsOf(r), o, i));
      const a = await clay.ask('people', asks, L).catch((e) => { note(e.message); return new Map(); });
      const same = (p, r) => { const w = r.name.toLowerCase().split(/[\s,(]/)[0]; return p.at.toLowerCase().split(/[^\p{L}\p{N}]+/u).includes(w) || p.at.toLowerCase().startsWith(r.name.toLowerCase()); };
      for (const [id, l] of a) { const r = todo[Number(id.split('#')[0])]; found.get(r.name).push(...l.map(clay.person).filter((p) => !id.endsWith('#name') || same(p, r))); }
      // nobody under their web address: asked once more by the company's name, and then wherever they live
      const none = todo.map((r, i) => [r, i]).filter(([r]) => domainsOf(r).length && !ppl.rank(found.get(r.name), r, o).length);
      const b = none.length && !stopped() ? await clay.ask('people', none.flatMap(([r, i]) => [...ppl.questions(r, [], o, i), ...ppl.questions(r, domainsOf(r), { ...o, region: '' }, `${i}`).map((q) => ({ ...q, id: `${q.id}2` }))]), L).catch(() => new Map()) : new Map();
      for (const [id, l] of b) { const r = todo[Number(id.split('#')[0])]; found.get(r.name).push(...l.map(clay.person).filter((p) => same(p, r))); }
    }
    if (on('blitz')) await keep.inTurn(todo.filter((r) => r.linkedin && ppl.rank(found.get(r.name), r, o).length < o.each), 4, async (r) => { found.get(r.name).push(...await blitz.people(r.linkedin, ppl.tiers(o), Math.max(5, o.each * 2), key).catch((e) => { note(e.message); return []; })); }, stopped);
    if (!on('clay') && !on('blitz')) return note('people need Clay or Blitz, and both are off');
    const ranked = todo.map((row) => ({ row, found: ppl.rank(found.get(row.name), row, o) }));
    const put = (row, chosen) => {
      const had = o.renew ? [] : peopleOf(row);
      const all = [...had, ...chosen.filter((c) => !had.some((h) => h.url === c.url || h.name === c.name))].slice(0, o.each);
      if (all.length > had.length || o.renew) { if (all.length) { setPeople(row, all); got('people', all.length - had.length); } }
    };
    if (o.depth === 'quick') for (const { row, found: f } of ranked) { put(row, f.slice(0, o.each).map((p) => ppl.asContact(p))); step(); } else {
      const c = await ppl.choose(ranked, o, show, { ...L, onDone: step });
      for (const { row } of ranked) if (c.has(row.name)) put(row, c.get(row.name));
    }
    const nobody = ranked.filter((x) => !x.found.length).length;
    if (nobody) note(`nobody fitting was found at ${nobody} compan${nobody === 1 ? 'y' : 'ies'}`);
  });

  await stage('emails', 'Work emails', want('emails') ? rows().filter((r) => peopleOf(r).length && lacks(r, 'emails', o)) : [], async (todo, step) => {
    let blitzOn = on('blitz');
    await keep.inTurn(todo, o.depth === 'deep' ? 4 : 6, async (r) => {
      const domains = domainsOf(r);
      const people = peopleOf(r).map((p) => ({ ...p }));
      const open = () => people.slice(0, o.each).filter((p) => !p.email && p.url);
      if (blitzOn) for (const p of open()) {
        const e = await blitz.email(p.url, key).catch((x) => { if (/key|used up|locked/.test(x.message)) blitzOn = false; note(x.message); return null; });
        const mine = e && [e.address, ...e.all.map((x) => x.address)].find((a) => a && domains.some((d) => a.endsWith(`@${d}`) || a.endsWith(`.${d}`) || a.split('@')[1].split('.')[0] === d.split('.')[0]));
        if (mine) p.email = { address: mine, sure: 'blitz', how: 'from Blitz', url: null }; // one at another company's address is an old job
      }
      if (open().length && domains.length && (on('web') || on('sites'))) {
        const k = await keep.once('email.how', [domains, o.depth], 30, () => mail.learn(domains, { searches: !on('web') ? 0 : { quick: 1, careful: 2, deep: 3 }[o.depth], pages: !on('sites') || o.depth === 'quick' ? 0 : o.depth === 'deep' ? 8 : 4, site: r.website ?? r.site }));
        for (const p of open()) { const e = mail.addressOf(p.name, k); if (e) p.email = e; }
      }
      const n = people.filter((p, i) => p.email && !peopleOf(r)[i].email);
      if (n.length) { setPeople(r, people); for (const p of n) { got('emails'); got(`emails_${p.email.sure}`); } }
      step();
    }, stopped);
  });

  const about = `What is known about it: ${facts.slice(0, 10).join('. ') || 'nothing yet, so look it up first'}.`;
  await stage('reasons', 'Reasons to write now', want('reasons') && o.depth !== 'quick' ? rows().filter((r) => lacks(r, 'reasons', o)) : [], async (todo, step) => {
    await keep.inTurn(keep.parts(todo, o.depth === 'deep' ? 2 : 6), 4, async (part) => {
      const l = await sample.lookUp(part.map((r) => r.name), show, about).catch((e) => { note(`reasons not looked up for ${part.length} companies (${e.message.split('\n')[0]})`); return []; });
      const ok = await sample.prove(l.map((c) => ({ ...c, seen_at: [] })), note).catch(() => []);
      for (const r of part) { const c = ok.find((x) => x.name.toLowerCase() === r.name.toLowerCase()); if (c?.reason) { patch(r.name, { reason: c.reason, ...(r.sells ? {} : { sells: c.sells }) }); got('reasons'); } }
      step(part.length);
    }, stopped);
  });

  await stage('answers', 'Your questions', o.questions.length && o.depth !== 'quick' ? rows() : [], async (todo, step) => {
    await res.answer(todo.filter((r) => o.questions.some((q) => !r.answers?.[q])), o.questions, show, { ...L, deep: o.depth === 'deep', onDone: step, onRow: (r, a) => { patch(r.name, { answers: { ...(rowsOf(list(key)).find((x) => x.name === r.name)?.answers ?? {}), ...a } }); got('answers', Object.values(a).filter((x) => x.says !== 'unclear').length); } });
  });
  if (o.questions.length && o.depth === 'quick') note('your own questions need Careful or Deep: Quick reads no pages');

  await stage('fit', 'How well they fit', want('fit') ? rows().filter((r) => lacks(r, 'fit', o)) : [], (todo, step) => res.fit(todo, show, facts, { ...L, onDone: step, onRow: (r, f) => { patch(r.name, { fit: f }); got('fit'); } }));
  await stage('lines', 'First lines', want('lines') ? rows().filter((r) => lacks(r, 'lines', o)) : [], async (todo, step) => {
    const none = todo.filter((r) => !r.reason).length;
    if (none) note(`${none} compan${none === 1 ? 'y has' : 'ies have'} no reason yet, so no first line`);
    await res.lines(todo, show, facts, { ...L, unsaid, onDone: step, onRow: (r, line) => { patch(r.name, { line }); got('lines'); } });
  });

  const l = list(key);
  l.enriched = { at: new Date().toISOString(), options: o, got: s.got };
  l.theirs = o.theirs;
  write(at(key, 'sample.json'), l);
  const was = stopped();
  rmSync(at(key, 'enrich.stop'), { force: true });
  save({ state: was ? 'stopped' : 'done', done: 1, left: 0, stage: null, took: Math.round((Date.now() - t0) / 1000) });
  say(`${show}: the list is enriched${was ? ' (stopped by you)' : ''}: ${Object.entries(s.got).map(([k, n]) => `${n} ${k}`).join(', ') || 'nothing new'}`);
  return { ok: true, got: s.got };
}
