// Where Edge's remote-debugging endpoint is. Needs only settings and node:fs, so processes that never touch the browser can use it.
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { settings, expandEnv } from './settings.js';

export function debugEndpoint() {
  const file = path.join(expandEnv(settings.browser.userDataDir), 'DevToolsActivePort');
  if (!existsSync(file)) {
    throw new Error(
      `Edge remote debugging is not enabled (${file} not found).\n` +
        'Open edge://inspect/#remote-debugging in Edge and tick "Allow remote debugging for this browser instance".'
    );
  }
  const [port, wsPath] = readFileSync(file, 'utf8').trim().split(/\r?\n/);
  return { port: Number(port), ws: `ws://${settings.browser.cdpHost}:${port}${wsPath}` };
}

/** The endpoint that is actually answering. DevToolsActivePort can be stale (left by an earlier Edge session), so if
 *  its port is closed, try the ports in settings.browser.cdpPorts (e.g. 9233) and take the websocket URL they report.
 *  Returns null when nothing answers. */
export async function liveEndpoint() {
  const tried = new Set();
  const ports = [];
  try { ports.push(debugEndpoint().port); } catch { /* no file */ }
  ports.push(...(settings.browser.cdpPorts ?? []));
  for (const port of ports) {
    if (!port || tried.has(port)) continue;
    tried.add(port);
    try {
      const r = await fetch(`http://${settings.browser.cdpHost}:${port}/json/version`, { signal: AbortSignal.timeout(2500) });
      const ws = (await r.json()).webSocketDebuggerUrl;
      if (ws) return { port, ws };
    } catch { /* closed or not a debug port */ }
  }
  return null;
}
