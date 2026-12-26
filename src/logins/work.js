// Which login works a company, with the figures the choice needs (src/logins/owner.js assignCompany): the logins that may
// invite now, and how many invitations each has left this week.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);

/** the login that works this company, given out now when nobody does. asking: the login that needs it; it is always among
 *  the choices, a paused or uncleared other one is not. */
export async function assign(company, asking) {
  const [ps, state] = await Promise.all([fresh('people-store.js'), fresh('logins/state.js')]);
  const able = [...new Set([asking, ...state.cleared().filter((id) => !state.pausedLogin(id))])];
  return ps.owner.assignCompany(company, able, (id) => ps.inv.caps(ps.db, id).week - ps.inv.counts(ps.db, id).week, asking);
}
