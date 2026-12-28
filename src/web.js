// Web routes that do not need the browser connection. The bridge re-imports this file whenever it changes, and
// each route module below is loaded fresh (codeStamp), so pages and data routes can be edited without restarting
// the bridge (and without a new Edge "Allow"). One file per area in src/routes/:
//   ops        hold / resume / stop / queue / do-now          accounts   coverage ladder, brief, Focus approvals
//   outreach   campaign page and the outreach desk            jobs       jobs viewer and exports
//   posts      posts viewer and the userscript save           companies  companies viewer
//   people     people viewer, connect queue, network views    export     jobs CSV download
// To add an area: create src/routes/<name>.js exporting `handle({ req, res, url, sendJson })` that returns true
// when it answered, then list the name in ROUTES.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from './settings.js';
import { fresh } from './routes/util.js';
import { record } from './diag.js';

const ROUTES = ['desk', 'ops', 'findings', 'accounts', 'outreach', 'jobs', 'posts', 'companies', 'people', 'export'];

export async function handle(req, res, url) {
  const sendJson = (code, obj) => {
    res.writeHead(code, { 'content-type': 'application/json', ...(res.hasHeader('etag') ? {} : { 'cache-control': 'no-store' }) });
    res.end(JSON.stringify(obj));
    return true;
  };
  if (url.pathname === '/nav.js') {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    const on = (await fresh('routes/desk.js')).switched();
    res.end(`window.__deskOn = ${on};\n` + readFileSync(path.join(root, 'src', 'nav.js'), 'utf8'));
    return true;
  }
  const t0 = performance.now();
  for (const name of ROUTES) {
    if (await (await fresh(`routes/${name}.js`)).handle({ req, res, url, sendJson })) {
      record(`${req.method} ${url.pathname}`, performance.now() - t0); // includes loading the route module after an edit
      return true;
    }
  }
  return false;
}
