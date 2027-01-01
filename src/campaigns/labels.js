// The reply labels: what each one does, and a first guess at which one a reply is (docs/design/campaign-system.md).
// The guess here is plain word rules, there the moment a reply is read; the morning run replaces it with a better one
// (writer.js). The owner confirms with a click: nothing happens on a guess. Served to the page at /campaign-labels.js, so
// no Node imports.
export const LABELS = [
  { id: 'interested', act: 'interested', name: 'Interested', does: 'Opens a deal page. The campaign stops for everyone else there.' },
  { id: 'question', act: 'question', name: 'Question', does: 'Stays in Today until you have answered.' },
  { id: 'not_now', act: 'notnow', name: 'Not now', does: 'Comes back on a date: theirs, or in 60 days.', asks: 'date' },
  { id: 'wrong_person', act: 'wrongperson', name: 'Wrong person', does: 'The next person there gets a turn, or the one they name.', asks: 'name' },
  { id: 'out_of_office', act: 'ooo', name: 'Away', does: 'Waits until two working days after they are back.', asks: 'back' },
  { id: 'not_interested', act: 'notinterested', name: 'Not interested', does: 'Closes the company as Lost. Only you can reopen it.' },
  { id: 'do_not_contact', act: 'dnc', name: 'Do not contact', does: 'They are never contacted again.' },
];
export const labelOf = (id) => LABELS.find((l) => l.id === (id === 'referral' ? 'wrong_person' : id)) ?? null;

const RULES = [
  ['do_not_contact', /\b(unsubscribe|remove me|stop (?:messaging|contacting|writing)|do(?:n'?t| not) (?:contact|message|write)|leave me alone|reported? (?:you|this)|spam)\b/i, 'asks not to be written to'],
  ['out_of_office', /\b(out of (?:the )?office|on (?:annual |maternity |paternity |parental |sick )?leave|on (?:holiday|vacation)|away (?:until|till|from)|back (?:on|in the office)|automatic reply|auto[- ]?reply)\b/i, 'an absence note'],
  ['wrong_person', /\b(not the right (?:person|contact)|wrong person|(?:speak|talk|reach out|get in touch) (?:to|with) (?:my colleague|our)|no longer (?:work|with)|(?:i )?(?:left|have left) the company|i don'?t (?:handle|deal with|look after)|(?:looks after|handles|responsible for) (?:this|that|sponsor))\b/i, 'points to somebody else'],
  ['interested', /\b((?:let['’]?s|can we|could we|shall we|happy to|(?:we|you) (?:can|could|should)) (?:arrange|schedule|set up|book|have|do|jump on|get on|hop on)\b[^.?!\n]{0,50}\b(?:call|meeting|google meet|meet|zoom|teams|chat))\b/i, 'wants to talk'],
  // a month alone is no other time: "in September" is mostly when their show is
  ['not_now', /\b(not (?:right )?now|not at (?:the|this) moment|maybe later|(?:next|later (?:this|in the)) (?:year|quarter|month)|after the (?:show|event|summit)|too (?:early|busy)|get back to (?:you|me) (?:in|after)|circle back|check back|(?:again|back|touch|out|(?:me|us)|talk|speak|write|revisit|reconnect|discuss|look at (?:it|this))[^.?!\n]{0,25} in (?:january|february|march|april|may|june|july|august|september|october|november|december))\b/i, 'asks for another time'],
  ['not_interested', /\b(not interested|no,? thank(?:s| you)|no interest|we(?:'re| are) (?:all set|covered|happy with)|not (?:looking|something we|for us|a fit|relevant)|we(?: already)? (?:have|use) (?:an agency|a partner|in-?house|our own))\b/i, 'says no'],
  ['interested', /\b(yes(?:,| please| that)|sounds (?:good|great|interesting)|interested|send (?:it|me|that|the list)|please (?:send|share)|would (?:love|like) to|happy to (?:see|chat|talk|have a look)|let['’]?s (?:talk|chat|connect|do (?:this|it|that))|tell me more|how (?:would|does) (?:it|that|this) work|go ahead|(?<!\b(?:make|making|made|not|be|am|i['’]m) )sure)\b/i, 'wants to hear more'],
];
/** { label, why, by } or null when the words say nothing clear */
export function guess(text) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  for (const [label, re, why] of RULES) {
    const m = t.match(re);
    if (m) return { label, why: `${why}: "${m[0]}"`, by: 'rules' };
  }
  if (/\?/.test(t)) return { label: 'question', why: 'asks something', by: 'rules' };
  return null;
}
