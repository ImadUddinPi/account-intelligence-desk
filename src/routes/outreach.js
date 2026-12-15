// Routes: outreach. Split out of src/web.js; loaded fresh per request by web.js.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import { fresh, readBody } from './util.js';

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
  if (url.pathname === '/api/outreach') return sendJson(200, await (await fresh('outreach/store.js')).list());
  if (url.pathname === '/api/outreach/act' && req.method === 'POST') {
    const b = await readBody(req);
    const r = await (await fresh('outreach/store.js')).act(String(b.key ?? ''), String(b.action ?? ''), b);
    return sendJson(r.ok ? 200 : 400, r);
  }
  return false;
}
