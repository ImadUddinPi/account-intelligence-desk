// Routes: outreach. Split out of src/web.js; loaded fresh per request by web.js.
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import { fresh, readBody } from './util.js';
import { unchanged } from './etag.js';

export async function handle({ req, res, url, sendJson }) {
  const view = url.searchParams.get('login') || null; // the login chosen on screen; none = all of them
  // the Focus 50 campaign workspace (src/campaign.html, data from src/outreach/campaign.js)
  if (url.pathname === '/campaign') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'src', 'campaign.html')));
    return true;
  }
  if (url.pathname === '/api/campaign') return sendJson(200, await (await fresh('outreach/campaign.js')).data({ login: view }));
  if (url.pathname === '/campaign.csv') {
    res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="focus-50-copy-${new Date().toLocaleDateString('sv-SE')}.csv"`, 'cache-control': 'no-store' });
    res.end(await (await fresh('outreach/campaign.js')).csv());
    return true;
  }
  // outreach desk (docs/design/outreach-desk.md): drafts and tracking only, you send every message yourself
  if (url.pathname === '/outreach') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'src', 'outreach.html')));
    return true;
  }
  if (url.pathname === '/api/outreach/count') {
    const o = await fresh('outreach/store.js');
    const t = await o.today({ login: view });
    return sendJson(200, { toMessage: t.total, ...t });
  }
  if (url.pathname === '/api/outreach') {
    if (await unchanged(req, res, url)) return true;
    const d = await (await fresh('outreach/store.js')).list({ login: view });
    return sendJson(200, { ...d, contacts: d.contacts.filter((c) => !c.elsewhere) });
  }
  // "Copy & open chat" and "Open chat": queued for the login that holds the person (src/outreach/paste.js). With `send` it is
  // sent: only the Send button of Today and the deal page asks for that, one message at a time
  if (url.pathname === '/api/outreach/fill' && req.method === 'POST') {
    const b = await readBody(req);
    return sendJson(200, await (await fresh('outreach/paste.js')).ask({ ...b, key: String(b.key ?? ''), text: b.text ? String(b.text) : null, login: b.login || null }).catch((e) => ({ queued: false, reason: e.message })));
  }
  if (url.pathname === '/api/outreach/paste') return sendJson(200, await (await fresh('outreach/paste.js')).wait(Number(url.searchParams.get('id'))));
  if (url.pathname === '/api/outreach/stop' && req.method === 'POST') return sendJson(200, (await fresh('outreach/paste.js')).stop(Number((await readBody(req)).id)));
  // may this person be written to now, by this login?
  if (url.pathname === '/api/outreach/gate') {
    const { hold, confirm } = await (await fresh('outreach/store.js')).gateFor(url.searchParams.get('key') ?? '', view);
    return sendJson(200, { ok: !hold, hold, confirm });
  }
  // two connections share a name: the owner says who wrote
  if (url.pathname === '/api/outreach/who' && req.method === 'POST') {
    const b = await readBody(req);
    const r = (await fresh('outreach/talks.js')).answer(Number(b.id), b.key || null);
    return sendJson(r.ok ? 200 : 400, r);
  }
  // the owner's choice about a person two logins are linked to (src/logins/owner.js settle)
  if (url.pathname === '/api/outreach/overlap' && req.method === 'POST') {
    const b = await readBody(req);
    const { owner } = await fresh('people-store.js');
    const r = owner.settle(String(b.key ?? ''), String(b.action ?? ''), b.login || null);
    return sendJson(r.ok ? 200 : 400, r);
  }
  if (url.pathname === '/api/outreach/scorecard') return sendJson(200, await (await fresh('outreach/scorecard.js')).scorecard());
  // modules both pages load; rules.js and evidence.js are the same files the server uses
  const mod = { '/outreach-rules.js': 'rules.js', '/outreach-evidence.js': 'evidence.js', '/outreach-evidence-ui.js': 'evidence-ui.js', '/outreach-client.js': 'client.js' }[url.pathname];
  if (mod) {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'src', 'outreach', mod)));
    return true;
  }
  // the owner's word on written copy: this wording is approved / I checked this fact
  if (['/api/outreach/approve', '/api/outreach/claim'].includes(url.pathname) && req.method === 'POST') {
    const b = await readBody(req);
    const m = await fresh('outreach/copyfile.js');
    const r = url.pathname.endsWith('approve') ? m.approve(b) : m.confirmClaim(b);
    return sendJson(r.ok ? 200 : 400, r);
  }
  // the finished list for an account, to read before sending it (data/assets/<slug>.gap.md)
  if (url.pathname === '/outreach/list') {
    const slug = String(url.searchParams.get('slug') ?? '').replace(/[^a-z0-9-]+/gi, '');
    const file = path.join(root, 'data', 'assets', `${slug}.gap.${url.searchParams.get('as') === 'csv' ? 'csv' : 'md'}`);
    if (!slug || !existsSync(file)) return sendJson(404, { error: 'no list built for this account' });
    res.writeHead(200, { 'content-type': file.endsWith('csv') ? 'text/csv; charset=utf-8' : 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...(file.endsWith('csv') ? { 'content-disposition': `attachment; filename="${slug}.csv"` } : {}) });
    res.end(readFileSync(file));
    return true;
  }
  if (url.pathname === '/api/outreach/act' && req.method === 'POST') {
    const b = await readBody(req);
    const r = await (await fresh('outreach/store.js')).act(String(b.key ?? ''), String(b.action ?? ''), b);
    if (r.ok && r.deal) await (await fresh('routes/desk.js')).sampleFor(r.deal).catch(() => {});
    return sendJson(r.ok ? 200 : 400, r);
  }
  return false;
}
