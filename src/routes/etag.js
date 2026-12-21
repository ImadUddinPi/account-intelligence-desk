// Conditional replies for the big read routes. (A separate file, because util.js is imported by every route module
// without a code stamp and so only changes at a restart.)
import { createHash } from 'node:crypto';
import { fresh } from './util.js';
import { codeStamp } from '../stamp.js';

// A read route calls this first: when nothing it reads has changed since the page last asked (same code, same data in
// the people, companies, accounts and quota databases, same 20 s slice for the clock-dependent parts), it answers 304
// and the route does no work. Otherwise it tags the response so the browser can ask again next time; the caller must
// then send its JSON without its own cache-control (the tag sets "no-cache": store, but always revalidate).
export async function unchanged(req, res, url) {
  const [{ version }, ps, cs, as, qt] = await Promise.all([fresh('db.js'), fresh('people-store.js'), fresh('company-store.js'), fresh('accounts/store.js'), fresh('quota.js')]);
  const parts = [codeStamp(), version(ps.db), version(cs.db), version(as.db), version(qt.db), Math.floor(Date.now() / 20000), url.pathname, url.search];
  const etag = 'W/"' + createHash('sha1').update(parts.join('|')).digest('base64url').slice(0, 22) + '"';
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { etag, 'cache-control': 'no-cache' });
    res.end();
    return true;
  }
  res.setHeader('etag', etag);
  res.setHeader('cache-control', 'no-cache');
  return false;
}
