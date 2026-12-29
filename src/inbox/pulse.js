// What an open desk page asks every few seconds: did somebody write since I last asked, and is the inbox watched live?
//   since(id, login) -> { last, news: [{ id, key, name, text, at, deal }], chats: changes with any chat, watch: { ok, text } }
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import * as logins from '../logins.js';
import * as Q from '../control/queue.js';

const { db } = await import(pathToFileURL(path.join(root, 'src', 'people-store.js')).href + `?t=${codeStamp()}`);
const { stamp } = await import(pathToFileURL(path.join(root, 'src', 'inbox', 'chats.js')).href + `?t=${codeStamp()}`);

export function since(id = null, login = null) {
  const last = db.prepare("SELECT max(id) n FROM outreach_events WHERE kind = 'replied'").get().n ?? 0;
  const news = id == null || !(last > Number(id)) ? [] : db.prepare(`SELECT e.id, e.person_key key, p.name, e.text, coalesce(e.occurred_at, e.at) at, (SELECT max(d.id) FROM deals d WHERE d.person_key = e.person_key AND d.outcome IS NULL) deal
    FROM outreach_events e LEFT JOIN people p USING (person_key) WHERE e.kind = 'replied' AND e.id > ? AND (? IS NULL OR e.login = ?) ORDER BY e.id LIMIT 20`).all(Number(id), login, login).map((r) => ({ ...r, name: r.name ?? 'Somebody', text: r.text ?? '' }));
  const all = (login ? [login] : logins.workable().map((l) => l.id)).map((l) => ({ l, s: Q.kvGet(`lookout:${l}`) })).filter((x) => x.s);
  const fresh = (s) => s.ok && Date.now() - new Date(s.at).getTime() < 60000;
  const bad = all.find((x) => !fresh(x.s));
  return { last, news, chats: stamp(login), watch: { ok: all.length > 0 && !bad, text: !all.length ? '' : bad ? (bad.s.why ?? 'the inbox is not being watched right now') : 'Your LinkedIn inbox is watched. A new message shows here within seconds' } };
}
