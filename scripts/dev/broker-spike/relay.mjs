// Broker prototype: one upstream CDP connection (Node's built-in WebSocket); a local endpoint that shows a
// Playwright client the system's own tab, plus tabs a task is explicitly allowed to see. Root-level handling
// follows Playwright's own cdpRelay.ts.
import http from 'node:http';
import { acceptWebSocket } from './ws-server.mjs';

export async function startRelay({ browserWs, targetId, expose = null }) {
  const up = new WebSocket(browserWs);
  await new Promise((ok, no) => { up.onopen = ok; up.onerror = (e) => no(new Error('upstream: ' + (e.message ?? 'error'))); });
  let own = 1e9; // ids of commands the broker itself sends; the client's ids start at 1
  const waiting = new Map();
  let client = null;
  let sessions = new Set(); // sessions opened for the current client
  let tabs = new Set();     // targets the current client may see
  let poll = null;
  const stats = { toClient: 0, toEdge: 0, refused: 0, events: {} };
  const call = (method, params = {}) => new Promise((ok, no) => { const id = own++; waiting.set(id, { ok, no }); up.send(JSON.stringify({ id, method, params })); });
  up.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id !== undefined && waiting.has(m.id)) { const w = waiting.get(m.id); waiting.delete(m.id); return m.error ? w.no(new Error(m.error.message)) : w.ok(m.result); }
    if (!m.sessionId && m.method === 'Target.attachedToTarget') sessions.add(m.params.sessionId);
    if (!m.sessionId && m.method === 'Target.detachedFromTarget') sessions.delete(m.params.sessionId);
    if (m.method) stats.events[m.method.split('.')[0]] = (stats.events[m.method.split('.')[0]] ?? 0) + 1;
    if (client) { stats.toClient++; client.send(ev.data); }
  };
  const attachTab = async (id) => { tabs.add(id); await call('Target.attachToTarget', { targetId: id, flatten: true }); };
  const reply = (id, result) => client?.send(JSON.stringify({ id, result }));
  const refuse = (id, why) => { stats.refused++; client?.send(JSON.stringify({ id, error: { message: why } })); };
  async function fromClient(text) {
    const c = JSON.parse(text);
    if (!c.sessionId) {
      switch (c.method) {
        case 'Target.setAutoAttach': // never browser-wide: the system's tab first, allowed extras after it
          reply(c.id, {});
          await attachTab(targetId).catch(() => {});
          if (expose) poll = setInterval(async () => {
            const all = await call('Target.getTargets').catch(() => null);
            for (const t of all?.targetInfos ?? []) if (t.type === 'page' && !tabs.has(t.targetId) && expose(t.url)) await attachTab(t.targetId).catch(() => {});
          }, 700);
          return;
        case 'Browser.setDownloadBehavior': return reply(c.id, {}); // Edge's own download setting is left alone
        case 'Browser.close': return reply(c.id, {});               // never close the owner's browser
        case 'Browser.getVersion': case 'Target.getTargetInfo': break; // forwarded
        case 'Target.closeTarget': case 'Target.activateTarget':
          if (!tabs.has(c.params?.targetId)) return refuse(c.id, 'not a tab this job may touch');
          break;
        default: return refuse(c.id, `${c.method} is not available through the broker`);
      }
    }
    stats.toEdge++;
    up.send(text);
  }
  const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  server.on('upgrade', (req, socket, head) => {
    if (client) return socket.destroy(); // one job at a time
    const conn = acceptWebSocket(req, socket, head);
    if (!conn) return;
    client = conn;
    conn.onmessage = (t) => fromClient(t).catch(() => {});
    conn.onclose = async () => {
      client = null;
      clearInterval(poll);
      for (const s of sessions) await call('Target.detachFromTarget', { sessionId: s }).catch(() => {});
      sessions = new Set(); tabs = new Set();
    };
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `ws://127.0.0.1:${server.address().port}/cdp`, call, stats, close: () => { server.close(); up.close(); } };
}
