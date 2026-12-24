// The touch gate: may this person be written to now? One function, asked when the queue is built, before a message is
// pasted and when a message is marked sent (docs/design/outreach-desk.md). Plain functions, no Node imports, like rules.js.
//   gate(facts, settings) -> null (go ahead) or { code, text, until }   the first hold that applies
// facts, collected by store.js:
//   blocked      why the person or company must not be contacted, or null
//   accountHold  the owner's own question or hold written in the account's copy file
//   replied      true while a reply from them waits to be classified
//   colleague    { name, at } someone at the account replied and the owner has not released the others
//   connected    a confirmed connection
//   step         messages sent in this cycle; touches: every touch in this cycle
//   readAt       when the conversations were last read in full (null = never)
//   event        the account's own show { starts_on, ends_on }; momentOk: the owner allows this show window
//   capFull      text when the monthly cap is reached and this account is not open yet
//   employer     text when a headline or profile names another employer
//   own          true for the owner's own network
//   turn         text when a colleague comes first
const { moment } = await import('./rules.js' + new URL(import.meta.url).search);

export const LIMITS = { replyCheckStaleHours: 36, maxTouchesPerCycle: 5 };

export function gate(f, settings = {}, now = Date.now()) {
  const c = { ...LIMITS, ...settings };
  const hold = (code, text, until = null) => ({ code, text, until });
  if (f.blocked) return hold('do_not_contact', `do not contact: ${f.blocked}`);
  if (f.replied) return hold('replied', 'they replied: say what kind of reply it is first');
  if (f.colleague) return hold('colleague_replied', `${f.colleague.name} at this account replied ${String(f.colleague.at).slice(0, 10)}: release the others when you are ready`);
  if (!f.connected) return hold('not_connected', 'not confirmed as a connection yet');
  if (f.accountHold) return hold('account_hold', `your decision first: ${f.accountHold}`);
  if (f.step > 0 && (!f.readAt || now - new Date(f.readAt).getTime() > c.replyCheckStaleHours * 3600000))
    return hold('reply_check_stale', f.readAt ? `reply check is out of date (last good read ${String(f.readAt).slice(0, 16).replace('T', ' ')} UTC): they may have answered` : 'your conversations have not been read yet: they may have answered');
  if (f.event && !f.momentOk) {
    const m = moment(f.event, new Date(now).toISOString().slice(0, 10));
    if (m?.until) return hold('show_window', m.msg, m.until);
  }
  if ((f.touches ?? 0) >= c.maxTouchesPerCycle) return hold('touch_limit', `${f.touches} messages in this round already (limit ${c.maxTouchesPerCycle})`);
  if (f.step === 0 && f.capFull) return hold('monthly_cap', f.capFull);
  if (f.employer) return hold('employer', `${f.employer}: check before writing`);
  if (f.own) return hold('own_network', 'your own network: no event message');
  if (f.turn) return hold('turn', f.turn);
  return null;
}
