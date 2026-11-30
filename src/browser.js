// Attach to the already-running Edge (stable, Default profile) over CDP.
// Edge writes its debug port + browser websocket path to <User Data>\DevToolsActivePort
// once "Allow remote debugging for this browser instance" is on in edge://inspect/#remote-debugging.
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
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

/** Connect to the live browser. Edge shows an "Allow" prompt on first connect. */
export async function connect() {
  const { ws, port } = (await liveEndpoint()) ?? debugEndpoint();
  const browser = await chromium.connectOverCDP(ws, { timeout: 120_000 });
  const context = browser.contexts()[0];
  await restoreDownloads(browser);
  return { browser, context, port };
}

/** Playwright redirects every download of the attached browser into %TEMP%\playwright-artifacts-*, with random
 *  names, and deletes them when it disconnects. This is your own Edge: give downloads back to Edge's own setting
 *  (normally Downloads). We never download anything ourselves. */
export async function restoreDownloads(browser) {
  try {
    const s = await browser.newBrowserCDPSession();
    await s.send('Browser.setDownloadBehavior', { behavior: 'default' });
    for (const c of browser.contexts()) {
      const id = c._browserContextId ?? c._initializer?.browserContextId;
      if (id) await s.send('Browser.setDownloadBehavior', { behavior: 'default', browserContextId: id }).catch(() => {});
    }
    await s.detach().catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/** Reuse an open tab whose URL matches, otherwise open a new one. */
export async function getPage(context, urlPart, openUrl) {
  let page = context.pages().find((p) => p.url().includes(urlPart));
  if (!page) {
    page = await context.newPage();
    if (openUrl) await page.goto(openUrl, { waitUntil: 'domcontentloaded' });
  }
  return page;
}
