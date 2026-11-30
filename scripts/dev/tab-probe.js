// Diagnostic: is the tab the bridge hands to a task alive, and does it stay open?
export default async ({ page, log }) => {
  log('url: ' + page.url() + ' closed: ' + page.isClosed());
  const ctx = page.context();
  log('pages in context: ' + ctx.pages().length + ' | contexts: ' + ctx.browser().contexts().length);
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    log(`t+${(i + 1) * 3}s closed: ${page.isClosed()} url: ${page.isClosed() ? '-' : page.url()}`);
  }
  try { await page.goto('https://www.linkedin.com/mynetwork/', { waitUntil: 'domcontentloaded', timeout: 30000 }); log('goto ok: ' + page.url()); } catch (e) { log('goto failed: ' + e.message.split('\n')[0]); }
  log('closed after goto: ' + page.isClosed());
};
