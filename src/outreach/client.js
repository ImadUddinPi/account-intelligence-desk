// What a page does to send one message by hand: ask, copy, have it pasted into the chat, record. Shared by the Outreach,
// Campaign and People pages (served at /outreach-client.js), so all follow the same steps. No page sends by itself, and nothing
// here opens a chat: the login that holds the person does that in its own browser (src/outreach/paste.js), and the same
// job sends when the owner presses Send on Today or a deal page (sendNow).

/** the login chosen in the top bar (?login= in the address); null = all of them */
export const viewLogin = () => new URLSearchParams(location.search).get('login') || null;
/** an address with the chosen login on it */
export const forLogin = (u) => (viewLogin() ? `${u}${u.includes('?') ? '&' : '?'}login=${encodeURIComponent(viewLogin())}` : u);
/** which login holds a person, and what else links them to several logins; empty while there is one login */
export const loginTag = (p, esc) => (p.holder || p.flags?.length ? `<div class="mute mu note">${[p.holder ? `${p.holder.contested ? 'Contested, held by' : 'Held by'} ${esc(p.holder.label)}: ${esc(p.holder.why)}` : '', ...(p.flags ?? []).map((f) => `⚑ ${esc(f)}`)].filter(Boolean).join(' · ')}</div>` : '');
const LOCKS = ['other_login', 'contested']; // never written down against the lock between logins (src/outreach/gate.js)
/** what the desk remembers about a draft, with the text as it goes out */
export function draftOf(c, text) {
  const d = c.draft;
  if (!d) return { step: c.next_step };
  const edited = !!text && text !== d.text;
  return { step: c.next_step, template: d.template, variant: d.variant, message_id: d.message_id, fp: d.fp, reason: d.reason, opens_with: d.opens_with, claims: d.uses ?? [], drafted: edited ? d.text : null, edited, signal_type: c.why?.type ?? null, signal_ref: c.why?.url ?? null, account_key: c.account?.key ?? null, tier: c.account?.tier ?? null, role: c.role };
}

/** record an action; a held "sent" asks first. true when it was saved. */
export async function post(key, action, extra = {}, { toast = () => {}, reload = () => {} } = {}) {
  const r = await fetch('/api/outreach/act', { method: 'POST', body: JSON.stringify({ key, action, login: viewLogin(), ...extra }) }).catch(() => null);
  const j = (await r?.json().catch(() => null)) ?? {};
  if (j.held && LOCKS.includes(j.hold.code)) {
    toast(`Not recorded: ${j.hold.text}`);
    reload();
    return false;
  }
  if (j.held && !extra.force) {
    if (confirm(`On hold: ${j.hold.text}.\n\nHave you already sent it? OK writes it down anyway.`)) return post(key, action, { ...extra, force: true }, { toast, reload });
    reload();
    return false;
  }
  if (!r?.ok || !j.ok) {
    toast('Could not save: ' + (j.error ?? r?.status ?? 'no answer'));
    return false;
  }
  return true;
}

export async function approve(d) {
  const body = d.source === 'account copy' ? { slug: d.copy_slug, id: d.message_id, fp: d.fp } : { template: d.template, variant: d.variant };
  return fetch('/api/outreach/approve', { method: 'POST', body: JSON.stringify(body) }).then((x) => x.json()).catch(() => ({ ok: false, error: 'no answer' }));
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  const t = document.createElement('textarea');
  t.value = text;
  t.style.cssText = 'position:fixed;opacity:0';
  document.body.append(t);
  t.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch {}
  t.remove();
  return ok;
}

const askFor = (body) => fetch('/api/outreach/fill', { method: 'POST', body: JSON.stringify({ login: viewLogin(), ...body }) }).then((x) => x.json()).catch(() => null);
/** ask for the chat; a yes only the owner can give is asked for here. null when it does not go on */
async function queueFor(body, { toast, reload }) {
  let r = await askFor(body);
  if (r?.confirm) {
    if (!confirm(`${r.confirm.text}.\n\nWrite to them anyway?`)) return null;
    r = await askFor({ ...body, pass: r.confirm.code });
  }
  if (r?.queued) return r;
  toast(!r ? 'Could not check whether they may be written to. Try again.' : r.held ? `On hold: ${r.hold.text}` : `Nothing was copied: ${r.reason ?? r.error ?? 'no answer'}`);
  if (r?.held) reload();
  return null;
}
const ended = (id) => fetch('/api/outreach/paste?id=' + id).then((x) => x.json()).catch(() => null);

/** copy the text and have it pasted into their chat. Nothing is copied until the holding login's browser has taken it.
 *  The owner presses Send. */
export async function openChat(c, text, { toast, reload, readerOffline = false }) {
  if (!text) return toast('Nothing to copy: the message is empty');
  const left = [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))];
  // the page may be hours old: the answer is worked out again before anything is copied or opened
  const r = await queueFor({ key: c.key, ...(left.length ? {} : { text, answer: !!c.answer, file: c.file ?? null, ...draftOf(c, text) }) }, { toast, reload });
  if (!r) return;
  const copied = await copy(text);
  toast(!copied ? 'Could not copy: select the text and press Ctrl+C' : left.length ? `Copied, but fill in ${left.join(', ')} before you send it` : r.file ? 'Copied. Opening the chat, attaching the list, then the text goes in...' : 'Copied. Pasting it into the chat for you...', r.file ? { stay: true } : {});
  if (left.length) return;
  const d = await ended(r.id);
  toast(d?.pasted && r.file ? (d.attached ? 'The list is attached and the text is in the chat. Check both and press Send.' : `The text is in the chat, but the list is not attached: ${d.no_file ?? 'no answer'}. Save the spreadsheet and drag it into the chat.`)
    : d?.pasted ? `Pasted into the chat. Check it and send it.${readerOffline ? ' Then click Mark sent.' : ' The desk will see that it went out.'}`
    : d?.waiting ? `Copied. The paste is queued: ${d.reason}.`
    : d?.opened ? `Copied (${d.reason}). Press Ctrl+V in the chat and send it.${r.file ? ' The list is not attached yet.' : ''}` : `Not pasted: ${d?.reason ?? 'no answer'}`);
  reload();
}
/** send it: one press here, and that login's browser does the rest. seen: their newest message, when the owner was shown it.
 *  queued(id) is called when it is on its way, waits(why) while something holds it up. -> { state: sent | already | not_sent | unclear, why, theirs, attached } */
export async function sendNow(c, text, { seen = null, queued = () => {}, waits = () => {} } = {}) {
  const left = [...new Set([...(text ?? '').matchAll(/\{(\w+)\}/g)].map((m) => m[1]))];
  if (left.length) return { state: 'not_sent', why: `fill in ${left.join(', ')} first` };
  let why = null;
  const r = await queueFor({ key: c.key, ...(c.chat ? { chat: c.chat } : {}), text, send: true, seen, answer: !!c.answer, file: c.file ?? null, ...draftOf(c, text) }, { toast: (t) => (why = t.replace(/^Nothing was copied: /, '')), reload: () => {} });
  if (!r) return why ? { state: 'not_sent', why } : null; // null: the owner said no to a question
  queued(r.id);
  for (let lost = 0; lost < 20; ) {
    const d = await ended(r.id);
    if (d?.state) return d;
    if (d?.waiting) { waits(d.running ? null : d.reason ?? null); continue; } // the desk held this question open for a while itself
    lost++;
    await new Promise((ok) => setTimeout(ok, 3000));
  }
  return { state: 'unclear', why: 'the desk does not answer' };
}
/** only open their chat, to read it or answer by hand */
export async function showChat(key, { toast, reload = () => {} }) {
  const r = await queueFor({ key }, { toast, reload });
  if (!r) return;
  toast('Opening their chat...');
  const d = await ended(r.id);
  toast(d?.opened ? 'Their chat is open in the browser' : d?.waiting ? `Queued: ${d.reason}` : `Not opened: ${d?.reason ?? 'no answer'}`);
}
