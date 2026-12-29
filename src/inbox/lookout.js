// The lookout: replies are seen within seconds (docs/design/lookout.md). A second tab stays parked on LinkedIn's "new message"
// page. The whole inbox list stands beside it, LinkedIn puts every new message there by itself, and no conversation is open, so
// nothing is marked as read and nobody is shown "seen". Every few seconds the list is compared with what was saved last
// (login_conversations); only a row that says something new is looked into.
//   look({ login, Q, say, notify })   one look; called every 3 seconds by the login's worker (src/control/lanes.js)
// The tab belongs to the broker (src/broker.js, POST /lookout). Nothing here clicks or types. Settings: config/accounts.json
// conversations.lookout. How it stands is kept under lookout:<login> for the pages and the problems list.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import { state as kept } from '../state.js';
import * as logins from '../logins.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const rand = (a, b) => a + Math.random() * (b - a);
const MIN = 60000;

/** works in the page, beside LinkedIn's own scripts: the first rows of the list, and every row that came by since the last look */
export const LOOK = (LIST, ITEM) => `(() => {
  const g = (globalThis.__lookout ??= { beat: Date.now(), seen: new Set(), came: [] });
  const text = (el, sel) => el.querySelector(sel)?.textContent?.replace(/\\s+/g, ' ').trim() || null;
  const rows = (n) => { const box = document.querySelector(${JSON.stringify(LIST)}); return box ? [...box.querySelectorAll(${JSON.stringify(ITEM)})].slice(0, n).map((el) => {
    const name = text(el, '[class*="participant-names"], h3');
    const preview = text(el, '[class*="message-snippet"], [class*="snippet"]');
    if (!name || !preview) return null;
    const mark = el.querySelector('[class*="unread-count"], [class*="notification-badge"]');
    const n = Number((mark?.textContent ?? '').match(/\\d+/)?.[0] ?? NaN);
    return { name, preview, when: text(el, 'time, [class*="time-stamp"]'), unread: !!el.querySelector('[class*="unread"], [aria-label*="unread" i]'), count: Number.isNaN(n) ? null : n, ad: /sponsored|linkedin offer/i.test(el.textContent) };
  }).filter(Boolean) : null; };
  const id = (r) => r.name + '|' + r.preview;
  if (!g.net) { try { g.net = new PerformanceObserver((l) => { if (l.getEntries().some((e) => e.name.includes('/realtime/'))) g.beat = Date.now(); }); g.net.observe({ type: 'resource', buffered: true }); } catch {} }
  const box = document.querySelector(${JSON.stringify(LIST)});
  if (box && g.box !== box) {
    g.box = box;
    g.dom?.disconnect();
    for (const r of rows(12) ?? []) g.seen.add(id(r));
    g.dom = new MutationObserver(() => { for (const r of rows(4) ?? []) if (!g.seen.has(id(r))) { g.seen.add(id(r)); g.came.push(r); } });
    g.dom.observe(box, { childList: true, subtree: true, characterData: true });
  }
  return { url: location.href, title: document.title, list: rows(12), came: g.came.splice(0), quiet: Date.now() - g.beat };
})()`;

export async function look({ login, Q, say, notify }) {
  const W = (kept[`look ${login}`] ??= { busy: false, sig: null, okAt: 0, loadedAt: 0, reloadAt: 0, restUntil: 0, savedAt: 0, allowed: { at: 0, ok: false, why: null }, last: null });
  if (W.busy || Date.now() < W.restUntil) return;
  W.busy = true;
  const api = `http://127.0.0.1:${logins.get(login).ports.api}`;
  const post = (b) => fetch(`${api}/lookout`, { method: 'POST', body: JSON.stringify(b), signal: AbortSignal.timeout(30000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  /** written down when it changes, and otherwise twice a minute */
  const stand = (ok, why = null) => {
    if (W.last?.ok === ok && W.last?.why === why && Date.now() - W.savedAt < 30000) return;
    const since = W.last?.ok === ok && W.last?.why === why ? W.last.since : new Date().toISOString();
    if (W.last && W.last.ok !== ok) say(`lookout: ${ok ? 'the inbox is watched live' : `not watching (${why})`}`);
    W.last = { ok, why, since, at: new Date().toISOString() };
    W.savedAt = Date.now();
    Q.kvSet(`lookout:${login}`, W.last);
  };
  const rest = (minutes, why) => { W.restUntil = Date.now() + minutes * MIN; stand(false, why); };
  try {
    const rc = await fresh('tasks/read-conversations.js');
    const cfg = { enabled: true, from: '08:00', to: '24:00', reloadMinutes: [45, 75], ...(rc.config().lookout ?? {}) };
    const st = await fetch(`${api}/status`, { signal: AbortSignal.timeout(4000) }).then((r) => r.json()).catch(() => null);
    if (!st?.connected) return rest(0.25, 'the browser is not connected');
    if (!st.lookout) return rest(1, 'the browser connection has to be restarted once for it (npm run stop, npm start)');
    if (Date.now() - W.allowed.at > 20000) {
      const c = await (await fresh('control/policy.js')).can('adhoc', { __login: login, ignoreQuiet: true });
      W.allowed = { at: Date.now(), ok: c.ok, why: c.reason ?? null };
    }
    const hm = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    const why = !cfg.enabled ? 'switched off (config/accounts.json)' : !(hm >= cfg.from && hm < cfg.to) ? `it looks from ${cfg.from} to ${cfg.to}` : !W.allowed.ok ? W.allowed.why : null;
    if (why) { // paused, resting or night: the tab goes, so LinkedIn does not show the owner as being there
      if (W.loadedAt) await post({ away: true });
      Object.assign(W, { loadedAt: 0, sig: null });
      return rest(0.5, why);
    }
    const load = async (go) => {
      const r = await post(go ? { go: true } : { expression: '1' });
      if (!r?.ok) return rest(0.5, r?.why ?? 'the browser does not answer');
      if (!r.made && !go) return true;
      (await fresh('company-store.js')).countView(1, login);
      Object.assign(W, { loadedAt: Date.now(), reloadAt: Date.now() + rand(...cfg.reloadMinutes) * MIN, sig: null });
      return false;
    };
    if (!W.loadedAt) {
      if (!(await load(false))) return;
      Object.assign(W, { loadedAt: Date.now(), reloadAt: Date.now() + rand(...cfg.reloadMinutes) * MIN }); // it was open already, from before a restart
    }
    const r = await post({ expression: LOOK(rc.LIST, rc.ITEM) });
    if (!r?.ok) return rest(0.25, r?.why ?? 'the browser does not answer');
    if (r.made) return void Object.assign(W, { loadedAt: Date.now(), sig: null }); // the owner closed the tab: a new one is loading
    const v = r.value;
    if (/\/(login|authwall|checkpoint|uas)/.test(v.url)) { await post({ away: true }); W.loadedAt = 0; return rest(20, 'LinkedIn asks to sign in or to prove something'); }
    if (!v.list?.length) {
      if (Date.now() - W.loadedAt > 60000) { await load(true); if (++W.empty > 3) { W.empty = 0; return rest(15, 'LinkedIn shows no list of conversations there'); } }
      return;
    }
    W.empty = 0;
    // once in a while the page is loaded anew, and at once when LinkedIn has said nothing for long: then its line is dead
    const dead = v.quiet > 12 * MIN;
    if ((Date.now() > W.reloadAt || dead) && !v.came.length) { if (dead) say('lookout: LinkedIn went quiet, the page is loaded anew'); await load(true); return; }
    const sig = JSON.stringify(v.list);
    const gap = Date.now() - W.okAt;
    W.okAt = Date.now();
    stand(true);
    if (sig === W.sig && !v.came.length) return;
    const first = W.sig === null;
    W.sig = sig;
    await news({ login, Q, say, notify, rc, came: v.came, list: v.list, watched: !first && gap < 15000 });
  } finally { W.busy = false; }
}

/** what is new against the saved state: the ones that came by in their order, then the rest of the list from the oldest up */
async function news({ login, Q, say, notify, rc, came, list, watched }) {
  const talks = await fresh('outreach/talks.js');
  const at = new Date().toISOString();
  const item = (r, now) => { const s = rc.parseStamp(r.when); return { ...r, ...(now || !s.at ? { at, precision: 'time' } : s), ...rc.whoWrote(r.preview, r.name), login }; };
  const todo = [...came.map((r) => [item(r, true), true]), ...[...list].reverse().map((r) => [item(r, false), false])];
  const done = new Set();
  let who = null;
  let open = false;
  const wrote = [];
  for (const [x, live] of todo) {
    const id = `${x.name}|${x.snippet}`;
    if (x.ad || done.has(id) || talks.saved(login, x).same) continue;
    done.add(id);
    who ??= talks.matcher(login);
    const m = who(x.name);
    if (!m) { talks.note(x, null); continue; }
    if (m.ask) { if (talks.ask(x, m.ask)) say(`lookout: which ${x.name} was it? It stands in Decide`); continue; }
    if (!talks.keeps(m.key, login)) { talks.note(x, m.key); continue; }
    const r = talks.live(m.key, x, { watched: live || watched });
    if (r.open) open = true;
    if (r.reply) wrote.push(r.reply);
    say(`lookout: ${x.name}, ${r.open ? 'the conversation has to be read' : r.what}`);
  }
  if (open) { // several at once, or a file: the usual read opens the conversation, when it is allowed to
    Q.enqueue({ login, kind: 'network', task: 'src/tasks/read-conversations.js', args: { mode: 'read' }, priority: Q.PRIORITY.button, source: 'button', dedupe: 'conversations' });
    Q.wake(login);
  }
  if (!wrote.length) return;
  Q.kvSet('morningAt', '0'); // the draft of an answer is started at the next pass instead of within the hour
  for (const w of wrote) notify(w.text.slice(0, 180), true, `${w.name} wrote`);
}
