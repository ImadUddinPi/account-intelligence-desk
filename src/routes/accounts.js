// Routes: accounts. Split out of src/web.js; loaded fresh per request by web.js.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import { fresh, readBody } from './util.js';
import { unchanged } from './etag.js';

/** with several logins: who holds each person and their open flags, for rows that are about to be sent (copies) */
async function withHolders() {
  const L = await fresh('logins.js');
  const names = L.all().map((l) => ({ id: l.id, label: l.label }));
  if (names.length < 2) return { logins: names, mark: (people) => people };
  const { owner } = await fresh('people-store.js');
  const facts = owner.locker();
  const flags = owner.flagsFor();
  return { logins: names, mark: (people) => people.map((p) => {
    const f = facts(p.person_key, null);
    return { ...p, holder: f.holder && { ...f.holder, contested: !!f.contested }, flags: (flags.get(p.person_key) ?? []).map(owner.flagText) };
  }) };
}

export async function handle({ req, res, url, sendJson }) {
  // accounts: coverage ladder per events company (docs/design/account-coverage.md), computed on read
  if (url.pathname === '/accounts') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(path.join(root, 'src', 'accounts.html')));
    return true;
  }
  // Focus 50 (Phase C): the approval queue, team actions (approve, reject, owner, pause, …) and a re-rank
  if (url.pathname === '/api/accounts' && url.searchParams.get('include') === 'queue') return sendJson(200, await (await fresh('accounts/focus.js')).queue());
  if (url.pathname === '/api/accounts/act' && req.method === 'POST') {
    const b = await readBody(req);
    // the login that works this company from now on; what the other one had only planned there is dropped
    if (b.action === 'login') {
      const { owner } = await fresh('people-store.js');
      const r = owner.handCompany(String(b.key ?? ''), String(b.login ?? ''));
      return sendJson(r.ok ? 200 : 400, r);
    }
    const r = await (await fresh('accounts/focus.js')).act(String(b.key ?? ''), String(b.action ?? ''), { by: b.by ? String(b.by).slice(0, 40) : null, reason: b.reason ?? null, owner: b.owner ?? null, note: b.note != null ? String(b.note).slice(0, 2000) : null });
    return sendJson(r.ok ? 200 : 400, r);
  }
  // the weekly review: acceptance by role, tier, wave and experiment arm (src/accounts/review.js)
  if (url.pathname === '/accounts/review') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(await (await fresh('accounts/review.js')).html());
    return true;
  }
  // the morning digest, live (src/accounts/digest.js; the conductor also writes data/digests/<day>.md each morning)
  if (url.pathname === '/accounts/digest') {
    const { text } = await (await fresh('accounts/digest.js')).markdown();
    const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    const body = esc(text).split('\n').map((l) => l.startsWith('# ') ? `<h1>${l.slice(2)}</h1>` : l.startsWith('## ') ? `<h2>${l.slice(3)}</h2>` : l.startsWith('  - ') ? `<li class="sub">${l.slice(4)}</li>` : l.startsWith('- ') ? `<li>${l.slice(2)}</li>` : l ? `<p>${l}</p>` : '').join('\n').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Morning digest</title><style>
:root { --bg:#f4f5f7; --card:#fff; --ink:#18202c; --mute:#5d6878; --line:#e1e5eb; --accent:#0a66c2; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg:#0f1217; --card:#181d25; --ink:#e7eaf0; --mute:#9aa5b5; --line:#29303b; --accent:#62acff; } }
:root[data-theme="dark"] { --bg:#0f1217; --card:#181d25; --ink:#e7eaf0; --mute:#9aa5b5; --line:#29303b; --accent:#62acff; }
body { margin:0; background:var(--bg); color:var(--ink); font:15px/1.6 "Segoe UI", system-ui, sans-serif; } main { max-width:820px; margin:0 auto; padding:20px 16px 60px; }
h1 { font-size:22px; } h2 { font-size:12px; text-transform:uppercase; letter-spacing:.06em; color:var(--mute); margin:22px 0 6px; } li { margin:3px 0; } li.sub { margin-left:22px; color:var(--mute); font-size:13px; } a { color:var(--accent); } p { color:var(--mute); font-size:13px; }
</style></head><body><main><a href="/accounts">← Accounts</a>${body}</main><script src="/nav.js" defer></script></body></html>`);
    return true;
  }
  // the market view: selling windows and shared buyers (src/accounts/market.js)
  if (url.pathname === '/accounts/market') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(await (await fresh('accounts/market.js')).html());
    return true;
  }
  // the account brief: one printable page per account (src/accounts/brief.js)
  if (url.pathname === '/accounts/brief') {
    const page = await (await fresh('accounts/brief.js')).html(url.searchParams.get('key') ?? '');
    res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(page ?? 'unknown account');
    return true;
  }
  if (url.pathname === '/api/accounts/refresh' && req.method === 'POST') return sendJson(200, await (await fresh('accounts/focus.js')).refresh());
  if (url.pathname === '/api/accounts') {
    if (await unchanged(req, res, url)) return true;
    const r = await (await fresh('accounts/ladder.js')).compute({ include: url.searchParams.get('include') ?? 'touched' });
    // the ladder is shared between callers: copy the rows before trimming their people
    const view = url.searchParams.get('login'); // the companies this login works, and those where it holds somebody
    const h = await withHolders();
    const list = r.accounts.map((a) => ({ ...a, people: h.mark(a.people) })).filter((a) => !view || a.login === view || a.people.some((p) => p.holder?.login === view));
    if (!url.searchParams.get('people')) return sendJson(200, { ...r, logins: h.logins, accounts: list.map((a) => ({ ...a, people: a.people.filter((p) => p.state !== 'known').slice(0, 6) })) });
    if (view || h.logins.length > 1) return sendJson(200, { ...r, logins: h.logins, accounts: list });
    return sendJson(200, r);
  }
  if (url.pathname === '/api/accounts/one') {
    if (await unchanged(req, res, url)) return true;
    const key = url.searchParams.get('key');
    const r = await (await fresh('accounts/ladder.js')).compute({ include: 'all' });
    const a = r.accounts.find((x) => x.company_key === key);
    if (!a) return sendJson(404, { error: 'unknown account' });
    const as = await fresh('accounts/store.js');
    // timeline: invitations sent / accepted, outreach messages, account events
    const tl = [];
    for (const p of a.people) {
      if (p.invited_at) tl.push({ at: p.invited_at, kind: 'invited', text: `Invited ${p.name} (${p.slot})${p.source ? ` · ${p.source}` : ''}` });
      if (p.accepted_at) tl.push({ at: p.accepted_at, kind: 'accepted', text: `${p.name} accepted` });
    }
    try {
      const pst = await fresh('people-store.js');
      const keys = a.people.map((p) => p.person_key);
      if (keys.length) for (const e of pst.db.prepare(`SELECT e.*, p.name FROM outreach_events e LEFT JOIN people p USING (person_key) WHERE e.person_key IN (${keys.map(() => '?').join(',')}) AND e.kind IN ('sent','replied','meeting','client','closed')`).all(...keys))
        tl.push({ at: e.at, kind: `message-${e.kind}`, text: `${e.kind === 'sent' ? 'Message sent to' : e.kind === 'closed' ? 'Closed:' : e.kind[0].toUpperCase() + e.kind.slice(1) + ':'} ${e.name ?? e.person_key}` });
    } catch {}
    for (const e of as.events(key)) tl.push({ at: e.at, kind: `account-${e.kind}`, text: `${e.kind}: ${e.detail ?? ''}` });
    // research findings (Phase B): signals, events, organisations, jobs, facts
    const research = (await fresh('accounts/research.js')).dossier(key);
    for (const s of research.signals) tl.push({ at: s.at, kind: 'signal', text: `Signal ${s.type}: “${s.evidence.slice(0, 140)}”` });
    tl.sort((x, y) => String(y.at).localeCompare(String(x.at)));
    const F = (await fresh('accounts/pool.js')).config().focus ?? {};
    const h = await withHolders();
    return sendJson(200, { ...a, people: h.mark(a.people), logins: h.logins, research, timeline: tl.slice(0, 80), stages: r.stages, team: { owners: F.owners ?? [], rejectReasons: Object.keys(F.rejectReasons ?? {}), cap: F.cap } });
  }
  return false;
}
