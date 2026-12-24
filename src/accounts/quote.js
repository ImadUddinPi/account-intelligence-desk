// Quotes kept as evidence, as they are shown to the owner. No imports: used by the extractor and the need score.

/** a phrase that matched something else: a picture "extended to 16:9" is not a deadline */
export const notASignal = (type, evidence) => type === 'urgency.extended_deadline' && /\bextended to \d+\s*[:x×]\s*\d+/i.test(evidence ?? '');

/** no link (or the first half of one), cut at a word */
export function clip(text, max = 120) {
  const t = String(text ?? '').replace(/[\s:|·–-]*\bhttps?:\/\/\S*/gi, '').replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max).replace(/\s+\S*$/, '')}…`;
}
