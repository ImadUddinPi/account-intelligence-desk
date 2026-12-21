// Everything we hold about one Focus account, on one screen, for writing its single message:
//   node scripts/dev/account-pack.js <slug>      (slug = data/copy/<slug>.json)
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { root } from '../../src/settings.js';
import * as rs from '../../src/accounts/research.js';

const slug = process.argv[2];
const copy = JSON.parse(readFileSync(path.join(root, 'data', 'copy', `${slug}.json`), 'utf8'));
const d = rs.dossier(copy.company_key);
const cmp = path.join(root, 'data', 'dossiers', `${slug}.competitors.json`);
const trim = (x, n = 1400) => JSON.stringify(x, null, 1).slice(0, n);
console.log(`# ${copy.name} (${copy.company_key})`);
console.log('\n## research store (signals, editions, facts)\n' + trim({ signals: (d.signals ?? []).slice(0, 12), editions: d.editions?.slice(0, 5), facts: d.facts }, 3500));
console.log('\n## competitor / rival-show gap data\n' + (existsSync(cmp) ? trim(JSON.parse(readFileSync(cmp, 'utf8')), 3500) : '(none)'));
console.log('\n## current copy: hook, asset, people\n' + trim({ hook: copy.hook, asset: copy.asset, people: copy.people, hold: copy.hold }, 3000));
