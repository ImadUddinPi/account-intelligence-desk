// Code version stamp for hot reloading without leaking memory.
//
// Many modules load their collaborators with `import(url + '?t=' + stamp)` so that edits take effect without a
// restart. With `Date.now()` as the stamp every call creates a brand-new copy of the module (and of everything it
// loads at top level, including open SQLite handles). Node can never free those copies, so the dashboard polling every
// few seconds grew the bridge to ~9 GB and 27,000 handles in five hours.
//
// codeStamp() returns the newest modification time of the source, script and config files. While nothing is edited the
// stamp is the same, Node reuses one copy of each module, and memory stays flat; an edit changes the stamp once and
// the next call loads the new code. The scan is cached for 1.5 s.
import { readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = ['src', 'scripts', 'config'];
const EXT = /\.(js|json)$/;
let cache = { at: 0, v: 0 };

function newest(dir, depth = 0) {
  let m = 0;
  let list;
  try {
    list = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of list) {
    if (e.name === 'retired' || e.name === 'node_modules' || e.name === 'dev') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth < 3) m = Math.max(m, newest(p, depth + 1));
    } else if (EXT.test(e.name)) {
      try {
        m = Math.max(m, statSync(p).mtimeMs);
      } catch {}
    }
  }
  return m;
}

const holdFile = path.join(root, 'data', 'deploy.hold');
export function codeStamp() {
  const now = Date.now();
  if (now - cache.at > 1500) {
    // data/deploy.hold: keep the code we are running; edits go live together when the file is removed
    if (cache.v && existsSync(holdFile)) cache.at = now;
    else cache = { at: now, v: Math.floor(DIRS.reduce((m, d) => Math.max(m, newest(path.join(root, d))), 0)) };
  }
  return cache.v;
}
