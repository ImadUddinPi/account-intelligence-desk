// node scripts/run.js <task.js> [json-args] [--login L2] — starts a task on the running bridge (npm run bridge) and streams its log.
import * as logins from '../src/logins.js';

const login = logins.fromArgs(); // --login L2, else the only one with a browser
const base = `http://127.0.0.1:${logins.get(login).ports.api}`;
const args = process.argv[3] ? JSON.parse(process.argv[3]) : {};
const start = await fetch(`${base}/run`, { method: 'POST', body: JSON.stringify({ file: process.argv[2], args }) }).catch(() => null);
if (!start) {
  console.error('Bridge is not running. Start it with: npm run bridge');
  process.exit(1);
}
if (start.status === 200) {
  // bridge started before the job API existed: it answers synchronously
  const out = await start.json();
  for (const l of out.log ?? []) console.log(l);
  if (out.result !== undefined) console.log('RESULT:', JSON.stringify(out.result, null, 1));
  if (!out.ok) console.error('ERROR:', out.error);
  process.exit(out.ok ? 0 : 1);
}
if (start.status !== 202) {
  console.error('ERROR:', (await start.json()).error);
  process.exit(1);
}
let from = 0;
for (;;) {
  const j = await (await fetch(`${base}/job?from=${from}`)).json();
  for (const l of j.log) console.log(l);
  from = j.next;
  if (j.done) {
    if (j.result !== undefined) console.log('RESULT:', JSON.stringify(j.result, null, 1));
    if (!j.ok) console.error('ERROR:', j.error);
    process.exit(j.ok ? 0 : 1);
  }
  await new Promise((r) => setTimeout(r, 1000));
}
