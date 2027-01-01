// Routes: the pages of the campaign system (docs/design/campaign-system.md): /desk/today, chats, campaigns, deals, companies,
// signals and system, with their data under /api/desk/. The pages are in src/desk/. Nothing here sends a message.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { root } from '../settings.js';
import { fresh, readBody } from './util.js';
import { unchanged } from './etag.js';

const PAGES = ['today', 'chats', 'campaigns', 'deals', 'companies', 'signals'];
const TYPES = { css: 'text/css', js: 'text/javascript', html: 'text/html' };
/** have the new pages taken over? (data/desk.json { "on": true }; the old ones stay reachable at their addresses for a while) */
export const switched = () => { try { return !!JSON.parse(readFileSync(path.join(root, 'data', 'desk.json'), 'utf8')).on; } catch { return false; } };

/** work for Claude runs in a process of its own (scripts/morning.js), never in the dashboard's */
function start(args) {
  const p = spawn(process.execPath, [path.join(root, 'scripts', 'morning.js'), ...args], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true });
  p.on('error', () => {});
  p.unref();
}

/** a deal has just opened: the list it will need is built now, if there is none */
export async function sampleFor(dealId) {
  const d = (await fresh('campaigns/store.js')).deal(Number(dealId));
  const m = await fresh('campaigns/sample.js');
  if (!d || d.outcome || m.stateOf(d.company_key)?.state === 'building') return;
  const s = m.sampleOf(d.company_key);
  if (!s || s.old) start(['--sample', d.company_key]);
}

export async function handle({ req, res, url, sendJson }) {
  const p = url.pathname;
  if (!p.startsWith('/desk') && !p.startsWith('/api/desk/') && p !== '/campaign-labels.js') return false;
  const view = url.searchParams.get('login') || null;
  const send = (file, type) => {
    res.writeHead(200, { 'content-type': `${TYPES[type]}; charset=utf-8`, 'cache-control': 'no-store' });
    res.end(typeof file === 'string' ? file : readFileSync(file));
    return true;
  };
  const say = (r) => sendJson(r.ok === false ? 400 : 200, r);
  if (p === '/campaign-labels.js') return send(readFileSync(path.join(root, 'src', 'campaigns', 'labels.js'), 'utf8'), 'js');
  if (p === '/desk' || p === '/desk/') { res.writeHead(302, { location: '/desk/today' }); res.end(); return true; }
  // the operations page is the System page, with the new top bar and what the morning run did
  if (p === '/desk/system') return send(readFileSync(path.join(root, 'src', 'dashboard.html'), 'utf8').replace('<html lang="en">', '<html lang="en" data-desk="system">').replaceAll('Operations</', 'System</'), 'html');
  const page = p.match(/^\/desk\/([a-z]+)$/)?.[1];
  if (page && PAGES.includes(page)) return send(readFileSync(path.join(root, 'src', 'desk', `${page}.html`), 'utf8'), 'html');
  const file = p.match(/^\/desk\/([a-z]+\.(css|js))$/);
  if (file && existsSync(path.join(root, 'src', 'desk', file[1]))) return send(readFileSync(path.join(root, 'src', 'desk', file[1]), 'utf8'), file[2]);

  // ---- today
  if (p === '/api/desk/today') return sendJson(200, await (await fresh('campaigns/today.js')).data({ login: view }));
  if (p === '/api/desk/pulse') return sendJson(200, (await fresh('inbox/pulse.js')).since(url.searchParams.get('since'), view));
  if (p === '/api/desk/count') return sendJson(200, await (await fresh('campaigns/today.js')).count({ login: view }));
  if (p === '/api/desk/decide' && req.method === 'POST') return say(await (await fresh('campaigns/today.js')).decide({ ...(await readBody(req)), login: view }));
  if (p === '/api/desk/again' && req.method === 'POST') { // a question that was set aside is asked again
    (await fresh('campaigns/store.js')).bringBack(String((await readBody(req)).id ?? ''));
    return sendJson(200, { ok: true });
  }
  // write, or write again, for one person; the page asks for the result until it is there
  if (p === '/api/desk/write' && req.method === 'POST') {
    const b = await readBody(req);
    if (!/^in\//.test(b.key ?? '')) return sendJson(400, { ok: false, error: 'who is it for?' });
    start(['--only', b.key, ...(b.kind ? ['--kind', String(b.kind).replace(/[^a-z_]/g, '')] : []), ...(b.note ? ['--note', String(b.note).slice(0, 400)] : [])]);
    return sendJson(202, { ok: true, since: new Date().toISOString() });
  }
  if (p === '/api/desk/suggestion' && req.method === 'POST') { // the owner minimizes, opens, removes one, or takes that back
    const b = await readBody(req);
    return say((await fresh('campaigns/store.js')).setSuggestion(b.id, String(b.what ?? '')));
  }
  if (p === '/api/desk/other' && req.method === 'POST') { // one of the other drafts instead
    const b = await readBody(req);
    return say((await fresh('campaigns/store.js')).useOther(b.id, Number(b.i)));
  }
  if (p === '/api/desk/write') {
    const camp = await fresh('campaigns/store.js');
    const since = url.searchParams.get('since') ?? '';
    const m = camp.messagesOf(url.searchParams.get('key') ?? '').find((x) => x.written_at >= since && ['ready', 'blocked'].includes(x.state));
    const run = (await fresh('campaigns/today.js')).lastRun();
    return sendJson(200, { ok: true, done: !!m, message: m ?? null, error: !m && run?.only === url.searchParams.get('key') && run.finished_at >= since ? run.errors?.[0] ?? null : null });
  }
  // the new pages become the main ones, or not any more. The old ones keep their addresses either way
  if (p === '/api/desk/switch' && req.method === 'POST') {
    const { on } = await readBody(req);
    writeFileSync(path.join(root, 'data', 'desk.json'), JSON.stringify({ on: !!on, at: new Date().toISOString() }, null, 2));
    return sendJson(200, { ok: true, on: !!on });
  }
  if (p === '/api/desk/morning' && req.method === 'POST') { start([]); return sendJson(202, { ok: true }); }
  if (p === '/api/desk/morning') return sendJson(200, { last: (await fresh('campaigns/today.js')).lastRun(), runs: (await fresh('ai.js')).runs(7), config: (await fresh('campaigns/writer.js')).config(), on: switched() });

  // ---- chats: every one in the inbox, one of them, and reading it (or the list) on LinkedIn
  if (p === '/api/desk/chats') return sendJson(200, await (await fresh('inbox/chats.js')).list({ login: view }));
  if (p === '/api/desk/chat') {
    const m = await fresh('inbox/chats.js');
    if (req.method === 'POST') { const b = await readBody(req); return say(b.all ? await m.all(view) : await m.read(String(b.id ?? ''))); }
    const key = url.searchParams.get('key');
    const c = await m.one(key ? m.idFor(key) : url.searchParams.get('id'));
    return c ? sendJson(200, c) : sendJson(404, { error: 'no such chat' });
  }
  // ---- companies
  if (p === '/api/desk/companies') {
    if (await unchanged(req, res, url)) return true;
    return sendJson(200, await (await fresh('campaigns/companies.js')).list({ login: view }));
  }
  if (p === '/api/desk/company' && req.method === 'POST') {
    const b = { ...(await readBody(req)), login: view };
    const r = await (await fresh('campaigns/companies.js')).act(b);
    if (r.ok && b.action === 'deal' && r.id) await sampleFor(r.id);
    return say(r);
  }
  if (p === '/api/desk/company') {
    const c = await (await fresh('campaigns/companies.js')).one(url.searchParams.get('key') ?? '');
    return c ? sendJson(200, c) : sendJson(404, { error: 'no such company' });
  }
  // ---- campaigns
  if (p === '/api/desk/campaigns' && req.method === 'POST') {
    const b = await readBody(req);
    const camp = await fresh('campaigns/store.js');
    return say(b.state ? camp.setCampaignState(Number(b.id), String(b.state)) : camp.saveCampaign(b));
  }
  if (p === '/api/desk/campaigns') return sendJson(200, await (await fresh('campaigns/companies.js')).campaigns());
  // ---- cold email
  if (p === '/api/desk/email' && req.method === 'POST') return say(await (await fresh('campaigns/email.js')).refresh());
  if (p === '/api/desk/email') {
    const m = await fresh('campaigns/email.js');
    return sendJson(200, { read_at: m.readAt(), set_up: !!m.project(), list: [...(await m.overlap()).values()].sort((a, b) => String(a.first_on ?? '9').localeCompare(String(b.first_on ?? '9'))) });
  }
  if (p === '/desk/skip-for-email.txt') {
    const f = path.join(root, 'data', 'exports', 'skip-for-email.txt');
    if (!existsSync(f)) return sendJson(404, { error: 'not written yet' });
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-disposition': 'attachment; filename="skip-for-email.txt"' });
    res.end(readFileSync(f));
    return true;
  }
  // ---- deals
  if (p === '/api/desk/deals') return sendJson(200, await (await fresh('campaigns/companies.js')).deals());
  if (p === '/api/desk/deal' && req.method === 'POST') {
    const b = await readBody(req);
    const camp = await fresh('campaigns/store.js');
    const id = Number(b.id);
    if (b.action === 'close') return say(camp.closeDeal(id, String(b.outcome), { until: b.until ?? null, why: b.why ? String(b.why).slice(0, 300) : null }));
    if (b.action === 'reopen') return say(camp.reopenDeal(id));
    if (b.action === 'open') {
      const r = camp.openDeal(String(b.company_key ?? ''), b.person_key ? String(b.person_key) : null, { from: 'Opened by you' });
      if (r.ok) await sampleFor(r.id);
      return say(r);
    }
    return say(camp.saveDeal(id, b));
  }
  if (p === '/api/desk/deal') {
    const d = await (await fresh('campaigns/companies.js')).dealPage(Number(url.searchParams.get('id')));
    return d ? sendJson(200, d) : sendJson(404, { error: 'no such deal' });
  }
  // ---- the free sample: how far it is, build it, and the spreadsheet that is sent
  if (p === '/api/desk/sample' && req.method === 'POST') {
    const b = await readBody(req);
    if (!/^company\/[\w&.%-]+$/.test(b.key ?? '')) return sendJson(400, { ok: false, error: 'which company is it for?' });
    start(['--sample', b.key, ...(b.show ? ['--show', String(b.show).slice(0, 160)] : [])]);
    return sendJson(202, { ok: true });
  }
  if (p === '/api/desk/sample') {
    const m = await fresh('campaigns/sample.js');
    const key = String(url.searchParams.get('key') ?? '');
    return sendJson(200, { sample: m.sampleOf(key), state: m.stateOf(key), enrich: (await fresh('enrich/run.js')).status(key), file: (await fresh('campaigns/facts.js')).fileOf(key) });
  }
  // the same sheets as in the file, for the look inside it
  if (p === '/api/desk/sheet') {
    const key = String(url.searchParams.get('key') ?? '');
    const f = (await fresh('campaigns/facts.js')).fileOf(key);
    if (!f) return sendJson(404, { error: 'no list is built for this company' });
    return sendJson(200, { ...f, sheets: f.own ? (await fresh('campaigns/own.js')).of(key).sheets : (await fresh('campaigns/sample.js')).sheets((await fresh('outreach/copyfile.js')).slugOf(key)) });
  }
  // a file of the owner's own is the attachment (the body is the file), or the built one again (?ours=1)
  if (p === '/api/desk/file' && req.method === 'POST') {
    const key = String(url.searchParams.get('key') ?? '');
    if (!/^company\/[\w&.%-]+$/.test(key)) return sendJson(400, { ok: false, error: 'which company is it for?' });
    const own = await fresh('campaigns/own.js');
    if (url.searchParams.get('ours') === '1') return say(own.drop(key));
    const parts = [];
    let n = 0;
    for await (const c of req) if ((n += c.length) <= own.MOST) parts.push(c);
    return n > own.MOST ? sendJson(400, { ok: false, error: 'the file is larger than 10 MB' }) : say(own.put(key, url.searchParams.get('name'), Buffer.concat(parts)));
  }
  // ---- enriching that list: how far it is and what it can use, start, stop, take back, what their file shows, the Blitz key
  if (p === '/api/desk/enrich') {
    const m = await fresh('enrich/run.js');
    if (req.method !== 'POST') { const key = String(url.searchParams.get('key') ?? ''); return sendJson(200, { state: m.status(key), about: m.about(key), ...(url.searchParams.get('only') === 'state' ? {} : { sources: await m.sources() }) }); }
    const b = await readBody(req);
    if (!/^company\/[\w&.%-]+$/.test(b.key ?? '')) return sendJson(400, { ok: false, error: 'which company is it for?' });
    if (b.blitz !== undefined) return say(await (await fresh('enrich/blitz.js')).setKey(b.blitz));
    return say(b.stop ? m.stop(b.key) : b.back ? m.takeBack(b.key) : b.theirs ? m.shows(b.key, b.theirs) : await m.start(b.key, b.options));
  }
  if (p === '/desk/sample.xlsx') {
    const key = url.searchParams.get('key');
    const slug = key ? (await fresh('outreach/copyfile.js')).slugOf(key) : String(url.searchParams.get('slug') ?? '').replace(/[^a-z0-9-]+/gi, '');
    const all = url.searchParams.get('all') === '1'; // the owner's own copy, with everything that was found
    const own = !all && key ? await fresh('campaigns/own.js') : null;
    if (!own?.of(key) && !existsSync(path.join(root, 'data', 'assets', `${slug}.sample.json`))) return sendJson(404, { error: 'no sample is built for this company' });
    const file = own?.of(key) ? own.bytes(key) : (await fresh('campaigns/sample.js')).sheet(slug, { all });
    const name = `${all ? 'Everything, ' : ''}${(key && (await fresh('campaigns/facts.js')).fileOf(key)?.name) || `companies-for-${slug}.xlsx`}`;
    res.writeHead(200, { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename="${all ? 'everything' : 'companies'}-for-${slug}.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}`, 'cache-control': 'no-store' });
    res.end(file);
    return true;
  }
  if (p === '/api/desk/answers') return sendJson(200, (await fresh('campaigns/writer.js')).answers());
  // ---- signals
  if (p === '/api/desk/signals') return sendJson(200, await (await fresh('campaigns/signals.js')).list({ days: Number(url.searchParams.get('days')) || 14, kind: url.searchParams.get('kind') || null, tier: url.searchParams.get('tier') || null }));
  return false;
}
