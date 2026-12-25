// One-time migration to several LinkedIn logins (docs/OPERATIONS.md, "The logins migration").
//   node scripts/migrate-logins.js --figures    only print the figures; opens the databases read-only, changes nothing
//   node scripts/migrate-logins.js              back up, migrate what is not migrated yet, print the figures before and after
// Every existing row belongs to L1, the login in use when this was built. Old tables whose key changes (my_connections,
// conversations, page_views) are copied into new ones and left as they were. Run with every process stopped: it refuses
// while a lock names a live process or one of our ports answers. Each step has a number in control.db kv 'schema'; a
// step that is done is skipped, so running it twice changes nothing. To go back: stop everything and copy the files of
// the backup it names over data/ (delete the matching *-wal and *-shm files first).
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { root, settings } from '../src/settings.js';

process.env.AID_MIGRATING = '1'; // the schema check in src/db.js lets this script through
const L = 'L1';
const data = (f) => path.join(root, 'data', f);
const SENT = "('sent','accepted','left_sent','closed')";

// ---------------------------------------------------------------- the figures that must not change
export function figures() {
  const out = {};
  const dbs = {};
  const db = (f) => (dbs[f] ??= new DatabaseSync(data(f), { readOnly: true }));
  const has = (f, t) => existsSync(data(f)) && !!db(f).prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t);
  const cols = (f, t) => db(f).prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const by = (rows) => rows.map((r) => `${r.k} ${r.n}`).join(', ');
  const one = (f, sql, ...a) => db(f).prepare(sql).get(...a).n;
  // before the logins every row was L1's; afterwards only L1's rows count
  const mine = (f, t) => (cols(f, t).includes('login') ? `(login = '${L}' OR login IS NULL)` : '1=1');
  const week = new Date(Date.now() - 7 * 86400000).toISOString();
  const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit' }).formatToParts(new Date());
  const mk = `${month.find((p) => p.type === 'year').value}-${month.find((p) => p.type === 'month').value}`;
  if (has('people.db', 'connect_queue')) {
    const w = mine('people.db', 'connect_queue');
    out['invitations by state'] = by(db('people.db').prepare(`SELECT state k, count(*) n FROM connect_queue WHERE ${w} GROUP BY 1 ORDER BY 1`).all());
    out['sent in 7 days, from connect_queue'] = one('people.db', `SELECT count(*) n FROM connect_queue WHERE ${w} AND state IN ${SENT} AND done_at >= ?`, week);
    out['sent in 7 days, from invite_log'] = has('people.db', 'invite_log') ? one('people.db', `SELECT count(*) n FROM invite_log WHERE login = '${L}' AND voided_at IS NULL AND at >= ?`, week) : 'no table yet';
  }
  if (has('quota.db', 'quota')) out['counted views this month'] = by(db('quota.db').prepare(`SELECT share k, count(*) n FROM quota WHERE ${mine('quota.db', 'quota')} AND month = ? AND counts = 1 GROUP BY 1 ORDER BY 1`).all(mk)) || '0';
  const pv = has('companies.db', 'login_page_views') && one('companies.db', 'SELECT count(*) n FROM login_page_views') ? [`login_page_views WHERE login = '${L}'`] : ['page_views WHERE 1=1'];
  if (has('companies.db', 'page_views')) out['pages, last 3 days'] = by(db('companies.db').prepare(`SELECT day k, n FROM ${pv[0]} ORDER BY day DESC LIMIT 3`).all());
  if (has('people.db', 'outreach')) {
    out['desk by stage'] = by(db('people.db').prepare('SELECT stage k, count(*) n FROM outreach GROUP BY 1 ORDER BY 1').all());
    out['desk events'] = by(db('people.db').prepare('SELECT kind k, count(*) n FROM outreach_events GROUP BY 1 ORDER BY 1').all());
  }
  if (has('people.db', 'my_connections')) out['connections'] = has('people.db', 'login_connections') ? one('people.db', `SELECT count(*) n FROM login_connections WHERE login = '${L}'`) : one('people.db', 'SELECT count(*) n FROM my_connections');
  if (has('people.db', 'person_owner')) {
    out['people held, by reason'] = by(db('people.db').prepare('SELECT via k, count(*) n FROM person_owner GROUP BY 1 ORDER BY 1').all()) || '0';
    out['people held, total'] = one('people.db', 'SELECT count(*) n FROM person_owner');
  }
  out['schema'] = has('control.db', 'kv') ? JSON.parse(db('control.db').prepare(`SELECT v FROM kv WHERE k = 'schema'`).get()?.v ?? '1') : 'none';
  for (const d of Object.values(dbs)) d.close();
  return out;
}
const show = (title, f) => {
  console.log(`\n${title}`);
  for (const [k, v] of Object.entries(f)) console.log(`  ${k}: ${v}`);
};

// ---------------------------------------------------------------- may it run
const alive = (f) => {
  try {
    const t = readFileSync(data(f), 'utf8').trim();
    const pid = Number(t.startsWith('{') ? JSON.parse(t).pid : t);
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
};
const answers = (port) => new Promise((r) => {
  const s = net.connect({ host: '127.0.0.1', port }, () => (s.destroy(), r(true)));
  s.on('error', () => r(false));
  s.setTimeout(2000, () => (s.destroy(), r(false)));
});
async function running() {
  const out = [];
  const own = existsSync(data('logins')) ? readdirSync(data('logins')).map((id) => `logins/${id}/conductor.lock`) : [];
  for (const f of ['conductor.lock', 'conductor-shadow.lock', 'system.lock', 'web.lock', 'web-assets.lock', ...own]) {
    const pid = alive(f);
    if (pid) out.push(`data/${f} names a running process (${pid})`);
  }
  for (const [name, port] of Object.entries(settings.ports).filter(([k]) => !k.startsWith('_'))) if (await answers(port)) out.push(`something answers on port ${port} (${name})`);
  return out;
}

// ---------------------------------------------------------------- the steps
/** logins on every act and observation, the new tables filled for L1 (schema 2) */
async function step2() {
  // importing the stores creates the new tables and columns
  const [ps, , qt, cs, as, Q] = [await import('../src/people-store.js'), await import('../src/outreach/store.js'), await import('../src/quota.js'), await import('../src/company-store.js'), await import('../src/accounts/store.js'), await import('../src/control/queue.js')];
  const { tx } = await import('../src/db.js');
  const now = new Date().toISOString();
  const pdb = ps.db;
  const run = (db, sql, ...a) => Number(db.prepare(sql).run(...a).changes);
  tx(pdb, () => {
    for (const t of ['connect_queue', 'outreach_events', 'outreach_channel', 'vis_obs', 'people_runs', 'seen_cards', 'inventory_reads', 'conversation_reads', 'conversation_questions']) run(pdb, `UPDATE ${t} SET login = '${L}' WHERE login IS NULL`);
    run(pdb, `INSERT OR IGNORE INTO login_connections (login, slug, name, headline, first_seen, last_seen, connected_on, member_id) SELECT '${L}', slug, name, headline, first_seen, last_seen, connected_on, member_id FROM my_connections`);
    // what L1's LinkedIn shows about each person: the first known distance and mutual line, from the person or a card
    run(pdb, `INSERT OR IGNORE INTO person_login (login, person_key, degree, mutual, seen_at) SELECT '${L}', person_key, degree, mutual, last_seen FROM people WHERE degree IS NOT NULL OR mutual IS NOT NULL`);
    for (const c of pdb.prepare('SELECT person_key, degree, mutual, last_seen FROM seen_cards WHERE degree IS NOT NULL OR mutual IS NOT NULL ORDER BY rowid').all())
      run(pdb, `INSERT INTO person_login (login, person_key, degree, mutual, seen_at) VALUES ('${L}',?,?,?,?) ON CONFLICT(login, person_key) DO UPDATE SET degree = coalesce(degree, excluded.degree), mutual = coalesce(mutual, excluded.mutual)`, c.person_key, c.degree, c.mutual, c.last_seen);
    const mark = (key, sets, ...v) => {
      run(pdb, `INSERT OR IGNORE INTO person_login (login, person_key) VALUES ('${L}', ?)`, key);
      run(pdb, `UPDATE person_login SET ${sets} WHERE login = '${L}' AND person_key = ?`, ...v, key);
    };
    for (const c of pdb.prepare(`SELECT p.person_key, c.connected_on, c.first_seen FROM people p JOIN login_connections c ON c.login = '${L}' AND (c.slug = p.person_key OR (c.member_id IS NOT NULL AND c.member_id = p.member_id))`).all()) mark(c.person_key, 'connected = 1, connected_on = coalesce(connected_on, ?)', c.connected_on ?? c.first_seen);
    run(pdb, `UPDATE person_login SET connected = 1 WHERE login = '${L}' AND degree = '1st'`);
    for (const q of pdb.prepare(`SELECT person_key, state, done_at, last_on_sent, accepted_at FROM connect_queue WHERE state NOT IN ('queued','sending','failed')`).all()) {
      mark(q.person_key, 'invited_at = coalesce(invited_at, ?), last_on_sent = ?', q.done_at, q.last_on_sent);
      if (['accepted', 'connected'].includes(q.state)) mark(q.person_key, 'connected = 1, connected_on = coalesce(connected_on, ?)', q.accepted_at ?? q.done_at);
    }
    for (const c of pdb.prepare('SELECT * FROM conversations').all()) {
      const wrote = c.last_by === 'me' || !!pdb.prepare(`SELECT 1 FROM outreach_events WHERE person_key = ? AND kind = 'sent'`).get(c.person_key);
      run(pdb, `INSERT OR IGNORE INTO login_conversations (login, thread_key, person_key, name, last_by, last_at, precision, snippet, unread, seen_at, settled, wrote, matched) VALUES ('${L}',?,?,?,?,?,?,?,?,?,?,?,'person')`,
        ps.threadKey(c.name), c.person_key, c.name, c.last_by, c.last_at, c.precision, c.snippet, c.unread, c.seen_at, c.settled, wrote ? 1 : 0);
      mark(c.person_key, 'talk_by = ?, talk_at = ?, wrote = ?, they_wrote = ?', c.last_by, c.last_at, wrote ? 1 : 0, c.last_by === 'them' ? 1 : 0);
    }
    for (const e of pdb.prepare(`SELECT person_key, max(CASE WHEN kind = 'sent' THEN coalesce(occurred_at, at) END) sent, max(CASE WHEN kind = 'replied' THEN coalesce(occurred_at, at) END) back FROM outreach_events WHERE kind IN ('sent','replied') GROUP BY 1`).all())
      mark(e.person_key, `wrote = max(wrote, ?), they_wrote = max(they_wrote, ?), talk_by = coalesce(talk_by, ?), talk_at = coalesce(talk_at, ?)`, e.sent ? 1 : 0, e.back ? 1 : 0, (e.back ?? '') > (e.sent ?? '') ? 'them' : 'me', e.back ?? e.sent);
    // every invitation that went out
    run(pdb, `INSERT INTO invite_log (login, person_key, at, how, source, company_key, noted_at) SELECT '${L}', person_key, done_at, CASE source WHEN 'manual' THEN 'seen' ELSE 'system' END, source, company_key, '${now}' FROM connect_queue q
      WHERE state IN ${SENT} AND done_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM invite_log i WHERE i.login = '${L}' AND i.person_key = q.person_key)`);
    // who holds whom: everyone L1 has approached or is about to. The first group that fits names the reason.
    const own = (via, sql) => {
      const n = run(pdb, `INSERT OR IGNORE INTO person_owner (person_key, login, since, via, state) SELECT person_key, '${L}', since, '${via}', 'held' FROM (${sql})`);
      if (n) run(pdb, `INSERT INTO owner_events (at, person_key, to_login, via, by) SELECT '${now}', person_key, '${L}', '${via}', 'migration' FROM person_owner WHERE via = '${via}'`);
    };
    own('desk', 'SELECT person_key, entered_at AS since FROM outreach');
    own('invitation', `SELECT person_key, coalesce(done_at, requested_at) AS since FROM connect_queue WHERE state IN ('queued','sending','sent','pending','accepted','connected')`);
    own('closed invitation', `SELECT person_key, coalesce(done_at, requested_at) AS since FROM connect_queue WHERE state IN ('closed','left_sent')`);
    own('failed invitation', `SELECT q.person_key, coalesce(q.done_at, q.requested_at) AS since FROM connect_queue q JOIN people p USING (person_key) WHERE q.state = 'failed' AND p.status = 'invited'`);
    const away = pdb.prepare(`SELECT v FROM outreach_settings WHERE k = 'away_until'`).get();
    if (away) {
      run(pdb, `INSERT OR IGNORE INTO outreach_settings (k, v) VALUES ('${L}:away_until', ?)`, away.v);
      run(pdb, `DELETE FROM outreach_settings WHERE k = 'away_until'`);
    }
  });
  tx(cs.db, () => run(cs.db, `INSERT OR IGNORE INTO login_page_views (login, day, n) SELECT '${L}', day, n FROM page_views`));
  tx(qt.db, () => run(qt.db, `UPDATE quota SET login = '${L}' WHERE login IS NULL`));
  // every company with an invitation or a desk row is worked by L1
  const worked = new Set(pdb.prepare(`SELECT company_key FROM connect_queue WHERE company_key IS NOT NULL AND coalesce(scope, 'account') <> 'network'
    UNION SELECT l.company_key FROM people_links l JOIN outreach o USING (person_key) UNION SELECT l.company_key FROM people_links l JOIN connect_queue q USING (person_key)`).all().map((r) => r.company_key));
  tx(as.db, () => {
    run(as.db, `UPDATE allocator_log SET login = '${L}' WHERE login IS NULL`);
    for (const k of worked) as.setLogin(k, L, 'migration');
  });
  tx(Q.db, () => {
    run(Q.db, `UPDATE work SET login = '${L}' WHERE login IS NULL AND kind <> 'web'`);
    run(Q.db, `UPDATE logins SET cleared_at = coalesce(cleared_at, ?), cleared_how = coalesce(cleared_how, 'migration') WHERE id = '${L}'`, now);
  });
  return { worked: worked.size };
}
/** each login keeps its own clocks: L1's get its name (schema 3) */
async function step3() {
  const { db } = await import('../src/control/queue.js');
  const { tx } = await import('../src/db.js');
  const keys = ['batchRestUntil', 'batchesSinceLong', 'batchTurn', 'longEvery', 'personPosts', 'conversations', 'lastJobPeak'];
  let renamed = 0;
  tx(db, () => {
    for (const k of keys) renamed += Number(db.prepare('UPDATE OR REPLACE kv SET k = ? WHERE k = ?').run(`${L}:${k}`, k).changes);
  });
  return { renamed };
}
const STEPS = [[2, step2], [3, step3]];

// ---------------------------------------------------------------- run
if (process.argv[1]?.endsWith('migrate-logins.js')) {
  if (process.argv.includes('--figures')) {
    show('figures now', figures());
    process.exit(0);
  }
  const why = await running();
  if (why.length) {
    console.error(`Not migrated. Stop every process first:\n  ${why.join('\n  ')}`);
    process.exit(1);
  }
  const before = figures();
  const todo = STEPS.filter(([n]) => n > Number(before.schema === 'none' ? 1 : before.schema));
  if (!todo.length) {
    show('nothing to do: already migrated', before);
    process.exit(0);
  }
  for (const [n, step] of todo) {
    const dir = path.join(root, 'data', 'backups', `pre-logins-${n}-${new Date().toISOString().replace(/\D/g, '').slice(0, 12)}`);
    mkdirSync(dir, { recursive: true });
    for (const f of ['people.db', 'companies.db', 'quota.db', 'accounts.db', 'control.db']) {
      const d = new DatabaseSync(data(f), { readOnly: true });
      d.exec(`VACUUM INTO '${path.join(dir, f).replace(/'/g, "''")}'`);
      d.close();
    }
    console.log(`backup: ${dir}`);
    const r = await step();
    const { db } = await import('../src/control/queue.js');
    db.prepare(`INSERT INTO kv (k, v) VALUES ('schema', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`).run(String(n));
    console.log(`step ${n} done ${JSON.stringify(r ?? {})}`);
  }
  const after = figures();
  show('before', before);
  show('after', after);
  const same = ['invitations by state', 'sent in 7 days, from connect_queue', 'counted views this month', 'pages, last 3 days', 'desk by stage', 'desk events', 'connections'].filter((k) => String(before[k]) !== String(after[k]));
  if (String(after['sent in 7 days, from connect_queue']) !== String(after['sent in 7 days, from invite_log'])) same.push('sent in 7 days, from invite_log');
  console.log(same.length ? `\nDIFFERENT: ${same.join('; ')}. Do not start anything: restore the backup.` : '\nEvery figure is the same.');
  process.exit(same.length ? 2 : 0);
}
