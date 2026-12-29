// The labels of a reply as flags. They are the real signal flags ships speak with, each with the meaning it has at sea
// (International Code of Signals), so the seven stay apart at a glance. The name always stands beside them.
//   flag(id)    the flag as a picture; '' for no label
//   atSea(id)   what it says at sea
const B = '#1d4f9f', R = '#c8202f', Y = '#f4c400', W = '#fff';
const r = (x, y, w, h, c) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}"/>`;
const FLAGS = {
  interested: ['C', 'Affirmative', r(0, 0, 30, 20, B) + r(0, 4, 30, 12, W) + r(0, 8, 30, 4, R)],
  question: ['K', 'I wish to communicate with you', r(0, 0, 15, 20, Y) + r(15, 0, 15, 20, B)],
  not_now: ['X', 'Stop, and watch for my signals', r(0, 0, 30, 20, W) + r(12.5, 0, 5, 20, B) + r(0, 7.5, 30, 5, B)],
  wrong_person: ['U', 'You are running into danger', r(0, 0, 30, 20, W) + r(0, 0, 15, 10, R) + r(15, 10, 15, 10, R)],
  out_of_office: ['M', 'My vessel is stopped', `${r(0, 0, 30, 20, B)}<path d="M0 0L30 20M30 0L0 20" stroke="${W}" stroke-width="4.4"/>`],
  not_interested: ['N', 'Negative', r(0, 0, 30, 20, W) + Array.from({ length: 16 }, (_, i) => ((i % 4) + (i >> 2)) % 2 ? '' : r((i % 4) * 7.5, (i >> 2) * 5, 7.5, 5, B)).join('')],
  do_not_contact: ['D', 'Keep clear of me', r(0, 0, 30, 20, Y) + r(0, 5, 30, 10, B)],
};
const of = (id) => FLAGS[id === 'referral' ? 'wrong_person' : id];
export const flag = (id) => (of(id) ? `<svg class="flag" viewBox="0 0 30 20" aria-hidden="true">${of(id)[2]}<rect x=".4" y=".4" width="29.2" height="19.2" fill="none" stroke="#0b1a1d" stroke-opacity=".32" stroke-width=".8"/></svg>` : '');
export const atSea = (id) => (of(id) ? `Flag ${of(id)[0]}. At sea it says: ${of(id)[1]}` : '');
