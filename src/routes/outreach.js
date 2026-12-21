// Routes: outreach. Split out of src/web.js; loaded fresh per request by web.js.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import { fresh, readBody } from './util.js';
import { unchanged } from './etag.js';

export async function handle({ req, res, url, sendJson }) {
  // the Focus 50 campaign: list, research hook and written copy per account (src/outreach/campaign.js)
  if (url.pathname === '/campaign') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(await (await fresh('outreach/campaign.js')).html());
    return true;
  }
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
    o.sync();
    return sendJson(200, { toMessage: o.stats().toMessage });
  }
  if (url.pathname === '/api/outreach') {
    if (await unchanged(req, res, url)) return true;
    return sendJson(200, await (await fresh('outreach/store.js')).list());
  }
  // paste the drafted message into the chat box that "Copy & open chat" just opened (src/tasks/fill-chat.js; never sends)
  if (url.pathname === '/api/outreach/fill' && req.method === 'POST') {
    const b = await readBody(req);
    const base = `http://127.0.0.1:${(await fresh('settings.js')).settings.ports.api}`;
    try {
      let r;
      for (let i = 0; i < 6; i++) { // the bridge may be finishing another job: wait a few seconds for it
        r = await fetch(`${base}/run`, { method: 'POST', body: JSON.stringify({ file: 'src/tasks/fill-chat.js', args: { url: String(b.url ?? ''), text: String(b.text ?? '') }, trigger: 'outreach-paste' }) });
        if (r.status !== 409) break;
        await new Promise((ok) => setTimeout(ok, 1500));
      }
      if (!r.ok) return sendJson(200, { pasted: false, reason: 'the browser is busy with other work' });
      for (let i = 0; i < 40; i++) {
        await new Promise((ok) => setTimeout(ok, 1000));
        const j = await (await fetch(`${base}/job`)).json();
        if (j.done) return sendJson(200, { pasted: !!j.result?.pasted, reason: j.error ?? j.result?.summary });
      }
      return sendJson(200, { pasted: false, reason: 'timed out' });
    } catch (e) {
      return sendJson(200, { pasted: false, reason: e.message });
    }
  }
  if (url.pathname === '/api/outreach/act' && req.method === 'POST') {
    const b = await readBody(req);
    const r = await (await fresh('outreach/store.js')).act(String(b.key ?? ''), String(b.action ?? ''), b);
    return sendJson(r.ok ? 200 : 400, r);
  }
  return false;
}
