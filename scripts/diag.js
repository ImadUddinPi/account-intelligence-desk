// npm run diag [reset]: memory of each process first, then the control process's live counters (time per route, event-loop delay).
import { settings } from '../src/settings.js';

const base = `http://127.0.0.1:${settings.ports.dashboard}`;
const d = await (await fetch(`${base}/api/diag${process.argv[2] === 'reset' ? '?reset=1' : ''}`)).json();
const b = d.bridge;
const rows = [{ process: 'control (conductor + dashboard)', pid: d.pid, 'resident MB': d.memory?.rss, 'heap used MB': d.memory?.heapUsed }];
if (b) rows.push({ process: b.relay ? 'broker' : 'bridge', pid: b.pid, 'resident MB': b.memory?.rss, 'heap used MB': b.memory?.heapUsed, 'last job peak MB': b.lastJob?.peakRssMB });
console.log('memory');
console.table(rows);
if (b?.relay) console.log(`broker: Edge attached ${b.attached}, tabs attached between jobs ${b.attachedTabs}, relay ${JSON.stringify(b.relay)}, last job ${JSON.stringify(b.lastJob)}`);
console.log(`control pid ${d.pid}  up ${d.uptimeMin} min  counting for ${d.sinceMin} min`);
console.log('memory MB', JSON.stringify(d.memory));
console.log('event-loop delay ms', JSON.stringify(d.loopMs));
if (b?.playwright) console.log('playwright objects (bridge)', JSON.stringify(b.playwright));
console.table(d.timings);
