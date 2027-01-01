// node scripts/check-connection.js  — verifies we can attach to Edge and lists open tabs.
import { connect, debugEndpoint, liveEndpoint } from '../src/browser.js';
import { fromArgs } from '../src/logins.js';

const login = fromArgs(); // --login L2

const ep = (await liveEndpoint(login)) ?? debugEndpoint(login);
console.log('endpoint:', ep.ws);
const { browser, context } = await connect();
console.log('connected. browser version:', browser.version());
for (const p of context.pages()) console.log(' -', (await p.title().catch(() => '?')).slice(0, 70), '|', p.url().slice(0, 90));
await browser.close(); // detaches only; does not close Edge
