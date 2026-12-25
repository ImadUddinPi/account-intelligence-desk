// What a page does to send one message by hand: ask the gate, copy, open the chat, paste, record. Shared by the Outreach
// page and the campaign page (served at /outreach-client.js), so both follow the same steps. Nothing here sends.
/** what the desk remembers about a draft, with the text as it goes out */
export function draftOf(c, text) {
  const d = c.draft;
  if (!d) return { step: c.next_step };
  const edited = !!text && text !== d.text;
  return { step: c.next_step, template: d.template, variant: d.variant, message_id: d.message_id, fp: d.fp, reason: d.reason, opens_with: d.opens_with, claims: d.uses ?? [], drafted: edited ? d.text : null, edited, signal_type: c.why?.type ?? null, signal_ref: c.why?.url ?? null, account_key: c.account?.key ?? null, tier: c.account?.tier ?? null, role: c.role };
}

/** record an action; a held "sent" asks first. true when it was saved. */
export async function post(key, action, extra = {}, { toast = () => {}, reload = () => {} } = {}) {
  const r = await fetch('/api/outreach/act', { method: 'POST', body: JSON.stringify({ key, action, ...extra }) }).catch(() => null);
  const j = (await r?.json().catch(() => null)) ?? {};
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

/** copy the text, open their chat and have it pasted there. The owner presses Send. */
export async function openChat(c, text, { toast, reload, readerOffline = false }) {
  if (!text) return toast('Nothing to copy: the message is empty');
  // the page may be hours old: ask again whether they may be written to, before anything is copied or opened
  const g = await fetch('/api/outreach/gate?key=' + encodeURIComponent(c.key)).then((r) => r.json()).catch(() => null);
  if (!g) return toast('Could not check whether they may be written to. Try again.');
  if (!g.ok) { toast(`On hold: ${g.hold.text}`); return reload(); }
  const copied = await copy(text);
  const url = c.person.message_url || c.person.profile_url;
  if (url) Object.assign(document.createElement('a'), { href: url, target: '_blank', rel: 'noopener' }).click();
  const left = [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))];
  toast(!copied ? 'Could not copy: select the text and press Ctrl+C'
    : left.length ? `Copied, but fill in ${left.join(', ')} before you send it`
    : !url ? 'Copied. No LinkedIn link for this person' : 'Copied. Pasting it into the chat for you...');
  if (!url || !copied || left.length) return;
  const r = await fetch('/api/outreach/fill', { method: 'POST', body: JSON.stringify({ key: c.key, url, text, ...draftOf(c, text) }) }).then((x) => x.json()).catch(() => null);
  toast(r?.pasted ? `Pasted into the chat. Check it and send it.${readerOffline ? ' Then click Mark sent.' : ' The desk will see that it went out.'}`
    : r?.held ? r.reason : `Copied (could not paste: ${r?.reason ?? 'no answer'}). Press Ctrl+V in the chat and send it.`);
  reload();
}
