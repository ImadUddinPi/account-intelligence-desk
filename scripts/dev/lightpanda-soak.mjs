// Stage 0 of docs/design/lightpanda.md: does Lightpanda's own LinkedIn session last? One look at the chat list, with the
// system's own row reader and wheel scroll. It opens no chat, writes nothing to anybody and touches no database.
//   node scripts/dev/lightpanda-soak.mjs          run by a timer at set hours
// A sign-out, check or second empty reading writes data/lightpanda-soak.stop, and no further look is taken until that
// file is removed by hand. Results: data/lightpanda-soak.jsonl
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { root } from '../../src/settings.js';
import { humanScroll, pause } from '../../src/human.js';
import { notice } from '../../src/machine.js';
import { readRows, LIST } from '../../src/tasks/read-conversations.js';

const stop = path.join(root, 'data', 'lightpanda-soak.stop');
const log = path.join(root, 'data', 'lightpanda-soak.jsonl');
const jar = path.join(os.homedir(), '.local', 'share', 'lightpanda', 'linkedin-own.json');
const PORT = 9348; // unused by the system (9340-9347 are taken or reserved)
if (existsSync(stop)) { console.log(`stopped: ${readFileSync(stop, 'utf8')}`); process.exit(0); }

const server = spawn('/usr/bin/lightpanda', ['serve', '--host', '127.0.0.1', '--port', String(PORT), '--cookie', jar, '--cookie-jar', jar], { stdio: 'ignore' });
process.once('exit', () => server.kill());
let peak = 0;
const watch = setInterval(() => {
  try {
    peak = Math.max(peak, Number(readFileSync(`/proc/${server.pid}/smaps_rollup`, 'utf8').match(/^Pss:\s+(\d+)/m)?.[1] ?? 0));
  } catch {}
}, 250);

const result = { at: new Date().toISOString() };
let browser = null;
let context = null;
try {
  for (let i = 0; !browser; i++) {
    await new Promise((r) => setTimeout(r, 400));
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`).catch((e) => { if (i > 15) throw e; return null; });
  }
  context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('https://www.linkedin.com/messaging/compose/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pause('read');
  await page.waitForTimeout(8000);
  result.path = new URL(page.url()).pathname;
  result.title = (await page.title()).replace(/^\(\d+\)\s*/, '').slice(0, 60);
  result.signedIn = !/login|signup|authwall|checkpoint|challenge|uas\//.test(result.path) && !/log ?in|sign ?(in|up)|security/i.test(result.title) && result.path !== '/';
  if (result.signedIn) {
    result.rows = (await readRows(page)).rows.length;
    // stage 1 needs to know whether the wheel loads more of the list
    await humanScroll(page, page.locator(LIST).first(), 900).catch((e) => (result.scrollError = e.message.split('\n')[0].slice(0, 80)));
    await page.waitForTimeout(3000);
    result.rowsAfterScroll = (await readRows(page)).rows.length;
  }
} catch (e) {
  result.error = e.message.split('\n')[0].slice(0, 160);
}
await context?.close().catch(() => {}); // the session's cookies are written back here
await browser?.close().catch(() => {});
clearInterval(watch);
server.kill();
result.peakMB = Math.round(peak / 1024);

const last = existsSync(log) ? JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1)) : null;
const why = result.signedIn === false ? `signed out or asked for a check (${result.path}, "${result.title}")`
  : !result.rows && last && !last.rows ? 'two readings in a row without chat rows' : null;
appendFileSync(log, JSON.stringify(result) + '\n');
if (why) {
  writeFileSync(stop, `${result.at} ${why}`);
  notice('Lightpanda trial stopped', why);
}
console.log(JSON.stringify(result));
process.exit(0);
