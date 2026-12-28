// Plays a second login on a COPY of the data, so the rules between logins can be tried without a second browser.
// It writes what that login's reads would have written, through the same functions the tasks use. Refuses to run without
// the file data/DRYRUN, which only a copy has. The last argument may be a person key (in/...) or a name.
//   node scripts/dev/login-dryrun.js register L2 [label]          add the login to data/logins.json, without a browser
//   node scripts/dev/login-dryrun.js clear L2                     let it act, as after its first reads
//   node scripts/dev/login-dryrun.js connection L2 <person>       it is connected to them
//   node scripts/dev/login-dryrun.js sent L2 <person> [days]      an invitation to them is on its Sent page
//   node scripts/dev/login-dryrun.js talk L2 <name> me|them [hours]   a conversation in its list (hours ago)
//   node scripts/dev/login-dryrun.js reads L2 [connections|sent|conversations] [partial]   a read finished now
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../../src/settings.js';

if (!existsSync(path.join(root, 'data', 'DRYRUN'))) {
  console.error('This writes invented rows. It runs only on a copy of the data that has the file data/DRYRUN.');
  process.exit(1);
}
const [cmd, login, ...rest] = process.argv.slice(2);
const file = path.join(root, 'data', 'logins.json');
if (cmd === 'register') {
  const j = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { logins: [] };
  if (!j.logins.some((l) => l.id === login)) j.logins.push({ id: login, label: rest[0] ?? login });
  writeFileSync(file, JSON.stringify(j, null, 2));
}
process.env.AID_LOGIN = login;
const ps = await import('../../src/people-store.js');
const Q = await import('../../src/control/queue.js');
const talks = await import('../../src/outreach/talks.js');
const { db } = ps;
const now = () => new Date().toISOString();
const ago = (h) => new Date(Date.now() - h * 3600000).toISOString();
const person = (x) => {
  const p = db.prepare('SELECT person_key, name, headline, member_id FROM people WHERE person_key = ? OR name = ?').get(x, x);
  return p ?? { person_key: x.startsWith('in/') ? x : `in/${x.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, name: x, headline: null, member_id: null };
};
const after = async (keys) => { // what a read does at its end (src/logins/owner.js, when it is there)
  if (existsSync(path.join(root, 'src', 'logins', 'owner.js'))) for (const k of keys) (await import('../../src/logins/owner.js')).reconcile(k, `${login} dry run`);
};
if (cmd === 'register') Q.db.prepare('SELECT 1').get();
// clear also says that the right account is signed in
else if (cmd === 'clear') Q.db.prepare(`UPDATE logins SET cleared_at = ?, cleared_how = 'dry run', account = 'in/dry-run', account_seen = 'in/dry-run', account_seen_at = '9999', account_confirmed_at = ? WHERE id = ?`).run(now(), now(), login);
else if (cmd === 'connection') {
  const p = person(rest.join(' '));
  db.prepare(`INSERT OR REPLACE INTO login_connections (login, slug, name, headline, first_seen, last_seen, connected_on, member_id) VALUES (?,?,?,?,?,?,?,?)`).run(login, p.person_key, p.name, p.headline, now(), now(), ago(24 * 200), p.member_id);
  if (db.prepare('SELECT 1 FROM people WHERE person_key = ?').get(p.person_key)) {
    ps.connectedBy(login, p.person_key, ago(24 * 200));
    await after([p.person_key]);
  }
} else if (cmd === 'sent') {
  const days = Number(/^\d+$/.test(rest.at(-1)) ? rest.pop() : 3);
  const p = person(rest.join(' '));
  ps.onSentOf(login, p.person_key, ago(24 * days), now());
  ps.inv.logSent(db, p.person_key, { login, at: ago(24 * days), how: 'seen' });
  await after([p.person_key]);
} else if (cmd === 'talk') {
  const hours = Number(/^\d+$/.test(rest.at(-1)) ? rest.pop() : 2);
  const by = rest.pop();
  const item = { login, name: rest.join(' '), by, at: ago(hours), precision: 'time', snippet: 'dry run message', unread: by === 'them' };
  const m = talks.matcher(login)(item.name);
  if (m?.ask) console.log('asked:', talks.ask(item, m.ask), m.ask.join(', '));
  else if (m && talks.keeps(m.key, login)) console.log(talks.settle(m.key, item, { messages: [{ by, text: item.snippet, at: item.at, precision: 'time' }] }));
  else talks.note(item, m?.key ?? null);
  await after(m?.ask ?? [m?.key].filter(Boolean));
} else if (cmd === 'reads') {
  const ok = rest.at(-1) === 'partial' ? 0 : 1;
  const which = rest.filter((x) => x !== 'partial');
  if (!which.length || which.includes('connections')) db.prepare(`INSERT INTO inventory_reads (started_at, finished_at, mode, rows, complete, login) VALUES (?,?,'full',1,?,?)`).run(now(), now(), ok, login);
  if (!which.length || which.includes('conversations')) db.prepare(`INSERT INTO conversation_reads (started_at, finished_at, mode, rows, complete, login) VALUES (?,?,'read',1,?,?)`).run(now(), now(), ok, login);
} else {
  console.error('see the top of scripts/dev/login-dryrun.js');
  process.exit(1);
}
console.log('done');
process.exit(0);
