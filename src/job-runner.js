// One browser job in its own process: started by src/broker.js, gone when the job ends, and so is everything it loaded.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import * as h from './human.js';
import { root } from './settings.js';
import { adapt } from './lightpanda.js';

const send = (m) => process.send?.(m);
setInterval(() => send({ mem: process.memoryUsage().rss }), 30000).unref();
process.once('message', async ({ file, args, trigger, endpoint, login, tab: opened }) => {
  process.env.AID_LOGIN = login; // everything this job writes is this login's (src/logins.js)
  const log = (...a) => send({ log: a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') });
  const out = { done: true, ok: false, result: undefined, error: null };
  let browser = null;
  try {
    browser = await chromium.connectOverCDP(endpoint, { timeout: 30000 });
    const context = browser.contexts()[0];
    const page = context.pages()[0]; // the broker shows the system's own tab first
    if (!page) throw new Error('the broker showed no tab');
    // the tab the broker opened for this job is the only other one it can see
    let tab = null;
    for (let i = 0; opened && i < 50 && !(tab = context.pages()[1]); i++) await new Promise((r) => setTimeout(r, 200));
    if (opened && !tab) throw new Error('the tab opened for this job did not appear');
    await adapt(page);
    await adapt(tab);
    const mod = await import(pathToFileURL(path.resolve(root, file)).href);
    out.result = await mod.default({ page, tab, h, context, log, args, trigger });
    out.ok = true;
  } catch (e) {
    out.error = String(e?.message ?? e).split('\n')[0];
    log('ERROR: ' + out.error);
  }
  send({ mem: process.memoryUsage().rss });
  await new Promise((r) => (process.send ? process.send(out, r) : r()));
  await browser?.close().catch(() => {});
  process.exit(0);
});
