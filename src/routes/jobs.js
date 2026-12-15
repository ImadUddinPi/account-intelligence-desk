// Routes: jobs. Split out of src/web.js; loaded fresh per request by web.js.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import { fresh } from './util.js';

export async function handle({ req, res, url, sendJson }) {
  if (url.pathname === '/jobs') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'src', 'jobs.html')));
    return true;
  }
  if (url.pathname === '/api/jobs') {
    const { allJobs } = await fresh('export.js');
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ at: new Date().toISOString(), jobs: allJobs() }));
    return true;
  }
  if (url.pathname === '/jobs.json') {
    const { snapshot } = await fresh('export.js');
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(snapshot(), null, 2));
    return true;
  }
  return false;
}
