// Open the viewer and dashboard in a temporary tab, screenshot them, close the tab.
export default async ({ context, log }) => {
  const p = await context.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto('http://127.0.0.1:9340/jobs');
  await p.waitForSelector('.item');
  await p.fill('#q', 'engineer');
  await p.waitForTimeout(500);
  await p.screenshot({ path: 'data/viewer.png' });
  log('viewer count:', await p.textContent('#count'), '| items:', await p.locator('.item').count(), '| marks:', await p.locator('mark').count());
  await p.goto('http://127.0.0.1:9340/');
  await p.waitForTimeout(2500);
  await p.screenshot({ path: 'data/dashboard.png' });
  log('dashboard store line:', await p.textContent('#store'));
  log('page errors:', JSON.stringify(errors));
  await p.close();
};
