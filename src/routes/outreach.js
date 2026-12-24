// Routes: outreach. Split out of src/web.js; loaded fresh per request by web.js.
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import { fresh, readBody } from './util.js';
import { unchanged } from './etag.js';

export async function handle({ req, res, url, sendJson }) {
  // the Focus 50 campaign workspace (src/campaign.html, data from src/outreach/campaign.js)
  if (url.pathname === '/campaign') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'src', 'campaign.html')));
    return true;
  }
  if (url.pathname === '/api/campaign') return sendJson(200, await (await fresh('outreach/campaign.js')).data());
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
    const t = await o.today();
    return sendJson(200, { toMessage: t.total, ...t });
  }
  if (url.pathname === '/api/outreach') {
    if (await unchanged(req, res, url)) return true;
    return sendJson(200, await (await fresh('outreach/store.js')).list());
  }
  // paste the drafted message into the chat box that "Copy & open chat" just opened (src/tasks/fill-chat.js; never sends)
  if (url.pathname === '/api/outreach/fill' && req.method === 'POST') {
    const b = await readBody(req);
    const base = `http://127.0.0.1:${(await fresh('settings.js')).settings.ports.api}`;
    // the page may have been open for hours: ask the gate again before anything reaches a chat box
    const store = await fresh('outreach/store.js');
    const { hold } = await store.gateFor(String(b.key ?? ''));
    if (hold) return sendJson(200, { pasted: false, held: true, hold, reason: `on hold: ${hold.text}` });
    const remember = (pasted) => store.recordPaste(String(b.key), { ...b, pasted });
    try {
      let r;
      for (let i = 0; i < 6; i++) { // the bridge may be finishing another job: wait a few seconds for it
        r = await fetch(`${base}/run`, { method: 'POST', body: JSON.stringify({ file: 'src/tasks/fill-chat.js', args: { url: String(b.url ?? ''), text: String(b.text ?? '') }, trigger: 'outreach-paste' }) });
        if (r.status !== 409) break;
        await new Promise((ok) => setTimeout(ok, 1500));
      }
      if (!r.ok) remember(false);
      if (!r.ok) return sendJson(200, { pasted: false, reason: 'the browser is busy with other work' });
      for (let i = 0; i < 40; i++) {
        await new Promise((ok) => setTimeout(ok, 1000));
        const j = await (await fetch(`${base}/job`)).json();
        if (!j.done) continue;
        remember(!!j.result?.pasted);
        return sendJson(200, { pasted: !!j.result?.pasted, reason: j.error ?? j.result?.summary });
      }
      remember(false); // copied: the owner may still paste it themselves
      return sendJson(200, { pasted: false, reason: 'timed out' });
    } catch (e) {
      return sendJson(200, { pasted: false, reason: e.message });
    }
  }
  // may this person be written to now? Asked before "Copy & open chat" copies anything
  if (url.pathname === '/api/outreach/gate') {
    const { hold } = await (await fresh('outreach/store.js')).gateFor(url.searchParams.get('key') ?? '');
    return sendJson(200, { ok: !hold, hold });
  }
  // two connections share a name: the owner says who wrote
  if (url.pathname === '/api/outreach/who' && req.method === 'POST') {
    const b = await readBody(req);
    const r = (await fresh('outreach/talks.js')).answer(Number(b.id), b.key || null);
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
    return sendJson(r.ok ? 200 : 400, r);
  }
  return false;
}
