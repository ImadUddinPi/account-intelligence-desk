// npm run diag [reset]: prints the dashboard process's live counters (time per route, event-loop delay, memory).
import { settings } from '../src/settings.js';

const base = `http://127.0.0.1:${settings.ports.dashboard}`;
const d = await (await fetch(`${base}/api/diag${process.argv[2] === 'reset' ? '?reset=1' : ''}`)).json();
console.log(`web/bridge pid ${d.pid}  up ${d.uptimeMin} min  counting for ${d.sinceMin} min`);
console.log('memory MB', JSON.stringify(d.memory));
console.log('event-loop delay ms', JSON.stringify(d.loopMs));
if (d.playwright) console.log('playwright objects', JSON.stringify(d.playwright));
console.table(d.timings);
if (d.conductor) {
  console.log(`conductor pid ${d.conductor.pid}  memory MB`, JSON.stringify(d.conductor.memory), ' loop', JSON.stringify(d.conductor.loopMs));
  console.table(d.conductor.timings);
}
