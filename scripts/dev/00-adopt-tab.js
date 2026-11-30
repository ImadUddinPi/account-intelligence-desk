// One-off: adopt the "revenue operations" tab we opened earlier as our tab, close the stray /jobs/ tab we opened.
import { writeFileSync } from 'node:fs';
import { connect } from '../../src/browser.js';
import { targetId } from '../../src/tab.js';

const { browser, context } = await connect();
for (const p of context.pages()) {
  const u = p.url();
  if (u === 'https://www.linkedin.com/jobs/') {
    await p.close();
    console.log('closed stray', u);
  } else if (u.includes('keywords=revenue%20operations')) {
    writeFileSync('data/tab.json', JSON.stringify({ targetId: await targetId(context, p) }));
    console.log('adopted', u);
  }
}
await browser.close();
