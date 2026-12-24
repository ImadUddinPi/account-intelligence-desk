// One browser job in its own process: started by src/broker.js, gone when the job ends, and so is everything it loaded.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import * as h from './human.js';
import { root } from './settings.js';

const send = (m) => process.send?.(m);
setInterval(() => send({ mem: process.memoryUsage().rss }), 30000).unref();
process.once('message', async ({ file, args, trigger, endpoint }) => {
  const log = (...a) => send({ log: a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') });
  const out = { done: true, ok: false, result: undefined, error: null };
  let browser = null;
  try {
    browser = await chromium.connectOverCDP(endpoint, { timeout: 30000 });
    const context = browser.contexts()[0];
    const page = context.pages()[0]; // the broker shows the system's own tab first
    if (!page) throw new Error('the broker showed no tab');
    const mod = await import(pathToFileURL(path.resolve(root, file)).href);
    out.result = await mod.default({ page, h, context, log, args, trigger });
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
