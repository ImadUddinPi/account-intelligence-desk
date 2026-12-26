// Attach to the already-running browser of a login over CDP (which browser: src/cdp-endpoint.js). For L1 that is the owner's Edge.
// Edge writes its debug port + browser websocket path to <User Data>\DevToolsActivePort
// once "Allow remote debugging for this browser instance" is on in edge://inspect/#remote-debugging.
import { chromium } from 'playwright-core';
import { debugEndpoint, liveEndpoint } from './cdp-endpoint.js';

export { debugEndpoint, liveEndpoint };

/** Connect to the live browser. Edge shows an "Allow" prompt on first connect. */
export async function connect(login) {
  const { ws, port } = (await liveEndpoint(login)) ?? debugEndpoint(login);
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
