// Quotes kept as evidence, as they are shown to the owner. No imports: used by the extractor and the need score.

/** a phrase that matched something else: a picture "extended to 16:9" is not a deadline */
export const notASignal = (type, evidence) => type === 'urgency.extended_deadline' && /\bextended to \d+\s*[:x×]\s*\d+/i.test(evidence ?? '');

/** no link (or the first half of one), cut at a word */
export function clip(text, max = 120) {
  const t = String(text ?? '').replace(/[\s:|·–-]*\bhttps?:\/\/\S*/gi, '').replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max).replace(/\s+\S*$/, '')}…`;
}

const ENTITY = { amp: '&', quot: '"', apos: "'", '#39': "'", nbsp: ' ', lt: '<', gt: '>' };

/** a stored signal in plain words: "added on /exhibitor-list: Exhibitor profile image for A, ..." -> "New on /exhibitor-list: A, B, C and more" */
export function saying(type, text, max = 160) {
  const t = String(text ?? '').replace(/&(amp|quot|apos|#39|nbsp|lt|gt);/g, (m, k) => ENTITY[k]);
  const m = /^change\.sponsor/.test(type ?? '') ? t.match(/^(added on|removed from) (\S+): ([\s\S]*)$/) : null;
  if (!m) return clip(t, max).replace(/[\s:([]+$/, '');
  const names = m[3].split(',').map((x) => x.replace(/^\s*(?:exhibitor profile image for|logo of)\s+/i, '').replace(/\s+logo\s*$/i, '').trim()).filter((x) => x && !/…$/.test(x));
  const page = m[2] === '/' ? 'their home page' : m[2];
  return `${m[1] === 'added on' ? 'New on' : 'No longer on'} ${page}: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ' and more' : ''}`;
}
