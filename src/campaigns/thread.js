// A conversation as people read it, from the events written down about it: for the pages and for the writer.
//   thread(events) -> [{ id, by: us | them, text, at, timed, label, suggested }], in the order they were written down
// Two things are put right here. A reply that was read together with the one before it stands with its new words only, and
// LinkedIn's own line "You sent an attachment" is no message when the words it went with are there.
const parse = (s) => { try { return typeof s === 'string' ? JSON.parse(s) : s ?? null; } catch { return null; } };
export const BARE = /^you (?:sent|shared) (?:an?|\d+) [a-z ]{3,40}\.?$/i;
const HOUR = 3600000;

export function thread(events) {
  const out = [];
  for (const e of events) {
    if (!['sent', 'replied', 'answered'].includes(e.kind) || !e.text) continue;
    const m = { id: e.id, by: e.kind === 'replied' ? 'them' : 'us', text: e.text, at: e.occurred_at ?? e.at, timed: (e.occurred_precision ?? 'time') === 'time', label: e.reply_class ?? null, suggested: parse(e.suggested) };
    if (m.by === 'us' && BARE.test(m.text.trim()) && out.some((x) => x.by === 'us' && Math.abs(new Date(x.at) - new Date(m.at)) < HOUR)) continue;
    const before = m.by === 'them' ? out.findLast((x) => x.by === 'them' && x.full) : null;
    m.full = m.text;
    if (before && m.text !== before.full && m.text.startsWith(before.full)) m.text = m.text.slice(before.full.length).trim();
    out.push(m);
  }
  return out.map(({ full, ...m }) => m);
}
