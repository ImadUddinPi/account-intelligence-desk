// The Focus 50 campaign as one workspace: accounts by what to do next, their people with the message for each, every
// written wording, and the facts behind them. This file gathers it; src/campaign.html shows it. Nothing is sent from
// here: the page copies and pastes a message like the Outreach page does, and the owner presses Send.
//   data()   GET /api/campaign     everything the page shows
//   csv()    GET /campaign.csv     one row per message (account, role, message, text, sources)
import path from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const slug = (k) => String(k).replace(/^company\//, '').replace(/[^a-z0-9]+/gi, '-');
const DAY = 86400000;
const { fingerprint } = await import('./rules.js' + new URL(import.meta.url).search);

function readJson(f) {
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

/** the finished list (scripts/build-gap-list.js), or the unchecked candidates from the older rival research */
function gapCount(key) {
  const done = readJson(path.join(root, 'data', 'assets', slug(key) + '.gap.json'));
  if (done) return { n: done.n ?? 0, checked: true };
  const j = readJson(path.join(root, 'data', 'dossiers', slug(key) + '.competitors.json'));
  return { n: (j?.gap ?? []).length, checked: false };
}

export async function rows() {
  const [ladder, as, V, desk, Q] = await Promise.all([fresh('accounts/ladder.js'), fresh('accounts/store.js'), fresh('outreach/verdict.js'), fresh('outreach/store.js').then((m) => m.list()).catch(() => ({ contacts: [] })), fresh('control/queue.js').catch(() => null)]);
  const lint = readJson(path.join(root, 'config', 'outreach.json'))?.lint;
  const refresh = new Map((Q?.kvGet?.('copyRefresh')?.items ?? []).map((x) => [x.key, x.why]));
  // confirmed, first message not sent yet, per account
  const waiting = new Map();
  for (const c of desk.contacts) if (c.stage === 'to_message' && c.audience !== 'network' && c.entered_via !== 'unconfirmed') waiting.set(c.account?.key ?? c.person.company_key, (waiting.get(c.account?.key ?? c.person.company_key) ?? 0) + 1);
  const r = await ladder.compute({ include: 'all' });
  const meta = as.all();
  const byKey = new Map(r.accounts.map((a) => [a.company_key, a]));
  const focus = [...meta.values()].filter((m) => m.tier === 'focus').sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999));
  return focus.map((m) => {
    const a = byKey.get(m.company_key) ?? { name: m.company_key, people: [], need: {} };
    const copy = readJson(path.join(root, 'data', 'copy', slug(m.company_key) + '.json'));
    // the date in the copy was read on the organiser's own page and confirmed; the need score's may come from a calendar site
    const mine = copy?.version === 3 && copy.event?.starts_on && (copy.claims ?? []).find((c) => c.id === copy.event.claim)?.verified_at ? copy.event : null;
    const next = mine ?? a.need?.show ?? null;
    const people = a.people ?? [];
    return {
      key: m.company_key,
      rank: m.rank,
      approved: m.decision === 'approved',
      name: a.name,
      next: next ? { name: next.name, on: next.starts_on, weeks: Math.round((new Date(next.starts_on) - Date.now()) / (7 * DAY)) } : null,
      connected: people.filter((p) => p.state === 'accepted').length,
      pending: people.filter((p) => p.state === 'pending').length,
      known: people.length,
      gap: gapCount(m.company_key),
      stage: a.stage_label ?? null,
      reasons: a.need?.top ?? [],
      copy,
      status: V.stateOf(copy, lint),
      waiting: waiting.get(m.company_key) ?? 0,
      refresh: refresh.get(m.company_key) ?? null,
    };
  });
}

/** the writer's worklist (plan 6.1): people waiting and no approved copy, then copy to refresh, then no copy */
export function queue(list) {
  const done = new Set(['ready', 'timing']);
  return [
    ...list.filter((x) => x.waiting && !done.has(x.status.state)).sort((a, b) => b.waiting - a.waiting).map((x) => ({ ...x, why: `${x.waiting} waiting for a first message · ${x.status.label}` })),
    ...list.filter((x) => x.refresh && !(x.waiting && !done.has(x.status.state))).map((x) => ({ ...x, why: `refresh: ${x.refresh}` })),
    ...list.filter((x) => !x.waiting && !x.refresh && ['none', 'old'].includes(x.status.state)).map((x) => ({ ...x, why: x.status.label })),
  ];
}

/** what the owner should do next at one account; the page's left column is sorted by this */
const GROUPS = ['reply', 'send', 'approve', 'later', 'waiting', 'held', 'nobody', 'write'];
function nextStep(x, people) {
  const free = people.filter((p) => ['overdue', 'first', 'follow', 'later'].includes(p.q));
  const names = (l) => l.map((p) => p.first).slice(0, 3).join(', ') + (l.length > 3 ? ` and ${l.length - 3} more` : '');
  const reply = people.filter((p) => p.reply_open);
  if (reply.length) return { group: 'reply', text: `${names(reply)} replied` };
  const today = free.filter((p) => p.q !== 'later');
  const ready = today.filter((p) => p.draft?.ready);
  if (ready.length) return { group: 'send', text: `Send to ${names(ready)}` };
  const read = free.filter((p) => p.draft && !p.draft.ready);
  if (read.length) return { group: 'approve', text: `Read the message for ${names(read)}` };
  if (free.length) return { group: 'later', text: `Planned: ${names(free)}` };
  const out = people.filter((p) => ['waiting', 'replied', 'meeting', 'client'].includes(p.stage) || p.q === 'pasted');
  if (out.length) return { group: 'waiting', text: out.some((p) => p.stage === 'waiting') ? `Waiting for ${names(out)}` : `In conversation with ${names(out)}` };
  const held = people.filter((p) => p.gate);
  if (held.length) return { group: 'held', text: `${names(held)}: ${held[0].gate.text}` };
  if (x.status.state === 'none' || x.status.state === 'old') return { group: 'write', text: x.connected ? 'Connected, but no current message' : 'No current message yet' };
  return { group: 'nobody', text: x.pending ? `${x.pending} ${x.pending === 1 ? 'invitation' : 'invitations'} open` : 'Nobody has accepted yet' };
}

const personOf = (c, firstName) => ({
  key: c.key, first: firstName(c.person.name) || c.person.name || c.key, role: c.role, stage: c.stage, q: c.q ?? null, step: c.step, next_step: c.next_step, connected: c.connected,
  gate: c.gate ? { code: c.gate.code, text: c.gate.text, until: c.gate.until ?? null } : null, due_at: c.due_at ?? null, overdue: !!c.overdue, planned_for: c.planned_for ?? null, send_after: c.send_after ?? null,
  pasted_at: c.pasted_at, last_sent_at: c.last_sent_at ?? null, next_due_at: c.next_due_at ?? null, reply_open: !!c.reply_open, reply: c.reply ?? null, no_copy: c.no_copy ?? null, employer_seen: c.employer_seen ?? null,
  why: c.why ?? null, draft: c.draft ?? null, account: c.account ? { key: c.account.key, name: c.account.name, tier: c.account.tier, slot: c.account.slot } : null,
  person: { name: c.person.name, title: c.person.title || c.person.headline || '', location: c.person.location ?? null, profile_url: c.person.profile_url, message_url: c.person.message_url },
  last_sent: (c.history ?? []).filter((e) => e.kind === 'sent').at(-1)?.text ?? null,
});

/** everything the page needs, in one answer (GET /api/campaign) */
export async function data() {
  const [list, desk, D, settings] = await Promise.all([rows(), fresh('outreach/store.js').then((m) => m.list()), fresh('outreach/drafts.js'), readJson(path.join(root, 'config', 'outreach.json')) ?? {}]);
  const byAccount = new Map();
  for (const c of desk.contacts) {
    if (c.audience === 'network' || c.gate?.code === 'not_connected' || c.stage === 'closed') continue;
    const k = c.account?.key ?? c.person.company_key;
    if (k) byAccount.set(k, [...(byAccount.get(k) ?? []), personOf(c, D.firstName)]);
  }
  const ORDER = { reply: 0, overdue: 1, first: 1, follow: 1, pasted: 2, later: 3, held: 5 };
  const place = (p) => (p.reply_open ? 0 : ORDER[p.q] ?? 4);
  const accounts = list.map((x) => {
    const c = x.copy?.version === 3 ? x.copy : null;
    const ok = new Set(c?.approved?.ids ?? []);
    const waits = new Set(x.status.waiting ?? []);
    const people = (byAccount.get(x.key) ?? []).sort((a, b) => place(a) - place(b));
    const text = (m, role) => ({ id: m.id, role, text: D.fillFor(m.text, c), fp: fingerprint(m.text), uses: m.uses ?? [], approved: ok.has(m.id) && !waits.has(m.id), faults: (x.status.faults ?? []).filter((f) => f.where === m.id) });
    return {
      key: x.key, slug: slug(x.key), name: x.name, rank: x.rank, focus: true, next: x.next, connected: x.connected, pending: x.pending, known: x.known, stage: x.stage, reasons: x.reasons,
      status: { state: x.status.state, label: x.status.label, faults: (x.status.faults ?? []).filter((f) => ['timing', 'dm', 'champion', 'messages'].includes(f.where)) },
      refresh: x.refresh, hold: x.copy?.hold ?? null, notes: c?.notes ?? [], claims: (c?.claims ?? []).map(({ id, kind, says, source, evidence, look_for, verified_at, verified_by, expires_on, why_not }) => ({ id, kind, says, source, evidence, look_for, verified_at, verified_by, expires_on, why_not })),
      list: c?.asset?.file ? { slug: slug(x.key), n: c.asset.n, built_at: c.asset.built_at, rivals: c.asset.rivals ?? [], top: c.asset.top ?? [], exists: existsSync(path.join(root, c.asset.file)) } : null,
      messages: c ? [...Object.entries(c.messages ?? {}).flatMap(([role, l]) => l.map((m) => text(m, role))), ...(c.people ?? []).filter((p) => p.text).map((p) => ({ ...text({ ...p, id: p.id ?? `p-${p.person_key}` }, 'person'), person_key: p.person_key })), ...(c.delivery?.text ? [text({ ...c.delivery, id: 'delivery' }, 'delivery')] : [])] : [],
      older: !c && x.copy ? { angle: x.copy.hook?.angle ?? null, summary: x.copy.hook?.summary ?? null, first: x.copy.sequences?.champion?.steps?.[0]?.text ?? null } : null,
      people, todo: nextStep(x, people),
    };
  });
  // people to write to at accounts outside the Focus 50: they have a question per role, no account copy
  const focus = new Set(list.map((x) => x.key));
  for (const [k, people] of byAccount) {
    if (focus.has(k) || !people.some((p) => p.reply_open || ['overdue', 'first', 'follow', 'later', 'pasted'].includes(p.q) || p.stage !== 'to_message')) continue;
    const x = { status: { state: 'question', label: 'one question per role' }, connected: people.length, pending: 0 };
    accounts.push({ key: k, slug: slug(k), name: people[0].account?.name ?? k, rank: null, focus: false, tier: people[0].account?.tier ?? null, next: null, connected: people.length, pending: 0, known: people.length, status: { ...x.status, faults: [] }, notes: [], claims: [], list: null, messages: [], people: people.sort((a, b) => place(a) - place(b)), reasons: [], todo: nextStep(x, people) });
  }
  accounts.sort((a, b) => GROUPS.indexOf(a.todo.group) - GROUPS.indexOf(b.todo.group) || (a.rank ?? 999) - (b.rank ?? 999));
  const okText = readJson(path.join(root, 'data', 'copy-approvals.json')) ?? {};
  const days = settings.cadence?.followUpBusinessDays ?? [];
  const followUps = Object.entries(settings.followUps ?? {}).filter(([, s]) => typeof s === 'object').map(([role, s]) => ({ role, texts: Object.entries(s).flatMap(([id, l]) => l.map((text, i) => ({ id, template: `${role}:${id}`, variant: i, text, approved: !!okText[fingerprint(text)] }))) }));
  return { at: new Date().toISOString(), accounts, followUps, followUpDays: days, offer: settings.offer ?? null, replyLines: settings.replyLines ?? {}, queue: desk.queue, reader: desk.reader, lint: settings.lint ?? {} };
}

export async function csv() {
  const list = await rows();
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const out = [['rank', 'account', 'sequence', 'step', 'person', 'profile', 'role', 'text', 'voice_note', 'chars', 'facts', 'checks'].join(',')];
  for (const x of list) {
    const c = x.copy;
    if (!c) continue;
    if (c.version === 3) {
      const cl = new Map((c.claims ?? []).map((k) => [k.id, `${k.says} (${k.source})`]));
      const rowsOf = [...Object.entries(c.messages ?? {}).flatMap(([role, l]) => l.map((m) => ({ ...m, role }))), ...(c.delivery?.text ? [{ ...c.delivery, id: 'delivery', role: 'with the list' }] : [])];
      for (const m of rowsOf) out.push([x.rank, x.name, m.role, m.id, '', '', '', m.text, '', String(m.text).length, (m.uses ?? []).map((u) => cl.get(u)).filter(Boolean).join(' | '), (x.status.faults ?? []).filter((f) => f.where === m.id).map((f) => f.msg).join(' | ')].map(q).join(','));
      continue;
    }
    const facts = new Map((c.facts_used ?? []).map((f) => [f.id, `${f.fact} (${f.source})`]));
    const checks = (c.check_before_sending ?? []).join(' | ');
    for (const [k, s] of Object.entries(c.sequences ?? {}))
      for (const st of s.steps ?? []) out.push([x.rank, x.name, k, st.step, '', '', s.who, st.text, st.voice ?? '', String(st.text).length, (st.uses ?? []).map((u) => facts.get(u)).filter(Boolean).join(' | '), checks].map(q).join(','));
    for (const p of c.people ?? []) if (p.step1) out.push([x.rank, x.name, p.sequence, 1, p.name, p.person_key ? `https://www.linkedin.com/${p.person_key}/` : '', p.role, p.step1, '', String(p.step1).length, (p.uses ?? []).map((u) => facts.get(u)).filter(Boolean).join(' | '), checks].map(q).join(','));
    if (c.email) out.push([x.rank, x.name, 'email', 0, '', '', `Subject: ${c.email.subject}`, c.email.body, '', String(c.email.body).length, '', checks].map(q).join(','));
  }
  return '﻿' + out.join('\r\n');
}
