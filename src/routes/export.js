// Routes: export. Split out of src/web.js; loaded fresh per request by web.js.
import { fresh } from './util.js';

export async function handle({ req, res, url, sendJson }) {
  if (url.pathname === '/api/export.csv') {
    const { writeCsv } = await fresh('export.js');
    const { csv, count, file } = writeCsv();
    res.writeHead(200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="jobs-${new Date().toLocaleDateString('sv-SE')}.csv"`,
      'x-job-count': String(count),
      'x-saved-to': encodeURIComponent(file),
      'cache-control': 'no-store',
    });
    res.end(csv);
    return true;
  }
  return false;
}
