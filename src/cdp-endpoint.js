// Where a login's browser answers on its debugging port. Needs only settings and node modules, so processes that never
// touch the browser can use it. A login only ever attaches to its own browser: the port is read from its own data folder.
// Two ways to attach (data/logins.json browser.attach):
//   switch   L1: the owner's Edge, "Allow remote debugging for this browser instance" in edge://inspect, an Allow click per
//            connection, and the fallback ports in config/settings.json
//   launch   an added login: its worker starts the browser with its own data folder and --remote-debugging-port=0
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { expandEnv } from './settings.js';
import * as logins from './logins.js';

export const browserOf = (login = logins.must()) => {
  const b = logins.get(login).browser;
  if (!b) throw new Error(`${login} has no browser (data/logins.json)`);
  return { cdpHost: '127.0.0.1', ...b, folder: expandEnv(b.userDataDir) };
};

/** what the browser wrote down when it opened its port: { port, ws } */
export function debugEndpoint(login = logins.must()) {
  const b = browserOf(login);
  const file = path.join(b.folder, 'DevToolsActivePort');
  if (!existsSync(file)) {
    throw new Error(b.attach === 'launch' ? `the browser of ${login} is closed (${file} not found)`
      : `Edge remote debugging is not enabled (${file} not found).\nOpen edge://inspect/#remote-debugging in Edge and tick "Allow remote debugging for this browser instance".`);
  }
  const [port, wsPath] = readFileSync(file, 'utf8').trim().split(/\r?\n/);
  return { port: Number(port), ws: `ws://${b.cdpHost}:${port}${wsPath}` };
}

/** The endpoint that is actually answering, or null. DevToolsActivePort can be stale (left by an earlier session). For L1, if
 *  its port is closed, the ports in settings.browser.cdpPorts (e.g. 9233) are tried. An added login has no such fallback,
 *  and its port counts only when it reports the address in the login's own folder: another browser may use that port now. */
export async function liveEndpoint(login = logins.must()) {
  const b = browserOf(login);
  let own = null;
  try { own = debugEndpoint(login); } catch { /* no file */ }
  const ask = async (port) => {
    try {
      const r = await fetch(`http://${b.cdpHost}:${port}/json/version`, { signal: AbortSignal.timeout(2500) });
      return (await r.json()).webSocketDebuggerUrl ?? null;
    } catch {
      return null; // closed or not a debug port
    }
  };
  if (login !== logins.FIRST) {
    const ws = own && (await ask(own.port));
    return ws && new URL(ws).pathname === new URL(own.ws).pathname ? own : null;
  }
  for (const port of new Set([own?.port, ...(b.cdpPorts ?? [])].filter(Boolean))) {
    const ws = await ask(port);
    if (ws) return { port, ws };
  }
  return null;
}
