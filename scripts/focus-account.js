// One account, every lane, now: technology and email set-up, page snapshot, news and edition dates from the web (Serper/Exa),
// and a LinkedIn pass (About, Posts, Jobs) queued ahead of the routine batches. Deliberately ignores tier and freshness.
// Deep research (scripts/deep-dossier.js), rival sponsors (competitor-sponsors.js) and people sheets (person-facts.js) are run separately.
//   node scripts/focus-account.js company/<key>
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../src/settings.js';
import { codeStamp } from '../src/stamp.js';
import { fromArgs } from '../src/logins.js';
const login = fromArgs(); // --login L2: whose browser reads the LinkedIn part
const imp = (rel) => import(pathToFileURL(path.join(root, rel)).href + `?t=${codeStamp()}`);
const key = process.argv[2];
if (!key) { console.log('usage: node scripts/focus-account.js company/<key>'); process.exit(1); }
const say = (t) => console.log(t);
const edge = await imp('src/accounts/edgelane.js');
say('edge lane: ' + JSON.stringify(await edge.run({ say, only: [key] })));
const search = await imp('src/accounts/searchlane.js');
say('search lane: ' + JSON.stringify(await search.run({ say, only: [key] })));
const Q = await imp('src/control/queue.js');
Q.enqueue({ login, kind: 'assets', task: 'src/tasks/collect-assets.js', args: { companies: [key], ignoreQuiet: false }, priority: 25, source: 'adhoc', dedupe: 'focus:' + key });
say('LinkedIn pass (About, Posts, Jobs) queued ahead of the batches');
