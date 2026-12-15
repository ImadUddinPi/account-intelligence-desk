// Routes: posts. Split out of src/web.js; loaded fresh per request by web.js.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import { fresh } from './util.js';

export async function handle({ req, res, url, sendJson }) {
  if (url.pathname === '/posts') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'src', 'posts.html')));
    return true;
  }
  if (url.pathname === '/api/posts') {
    // every stored post + the query plan with progress, for the posts explorer
    const ps = await fresh('post-store.js');
    const cfg = JSON.parse(readFileSync(path.join(root, 'config', 'post-searches.json'), 'utf8'));
    const runs = new Map();
    for (const r of ps.db.prepare('SELECT query, max(at) AS at, sum(error IS NULL) AS ok, max(read) AS read FROM post_queries GROUP BY query').all()) runs.set(r.query, r);
    const queries = cfg.queries.map((q) => {
      const r = runs.get(q.name);
      return { name: q.name, cv_area: q.cv_area ?? q.category ?? '', q: q.q, done: !!r?.ok, last_run: r?.at ?? null, read: r?.read ?? 0 };
    });
    const posts = ps.allPosts().map(({ metrics, ...p }) => ({ ...p, metrics }));
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ at: new Date().toISOString(), posts, queries }));
    return true;
  }
  if (url.pathname === '/linkedin-save-post.user.js') {
    // opening this URL with Tampermonkey installed offers to install/update the userscript
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'tools', 'linkedin-save-post.user.js')));
    return true;
  }
  if (url.pathname === '/api/posts/save' && req.method === 'POST') {
    // from the Tampermonkey userscript (tools/linkedin-save-post.user.js)
    let raw = '';
    for await (const c of req) raw += c;
    const p = JSON.parse(raw || '{}');
    if (!p.text) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'no post text' }));
      return true;
    }
    const ps = await fresh('post-store.js');
    const st = ps.saveManual(p);
    ps.exportPosts();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, key: st.key, isNew: st.isNew, file: st.file, numbers: st.metrics.length }));
    return true;
  }
  return false;
}
