// Clay's own search as a source for the enrichment: companies by web address, people by employer and title. 0 credits: only
// the search is asked, no table is made and no Clay enrichment is run. The questions wait in the queue for the browser that is
// signed in to Clay (src/tasks/clay-search.js) and go out in turns, so LinkedIn work can go on between them.
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';
import * as logins from '../logins.js';
import * as Q from '../control/queue.js';
import { keep, known, settings } from './keep.js';

const DAYS = 14;
export const ready = () => (settings().clay?.workspace ? { ok: true } : { ok: false, why: 'no Clay workspace is set (data/enrich.json)' });
const l = (a) => `(${a.map((x) => JSON.stringify(String(x).replace(/["\\\n]/g, ' ').trim())).join(', ')})`;

/** the fields of a company: name, industry, size, location, country, linkedin_url, description */
export const companyQuestion = (domain) => `select from companies where domain in ${l([domain])} limit 3`;
/** where: { titles, domains | company, countries?, limit? } */
export const peopleQuestion = ({ titles, domains = null, company = null, countries = null, limit = 25 }) => `select from people\nwhere experiences.count(is_current = true and job_title contains ${l(titles)} and ${domains?.length ? `company.domain in ${l(domains)}` : `company_name contains ${l([company])}`}) >= 1${countries?.length ? `\n  and location_country in ${l(countries)}` : ''} limit ${limit}`;
/** a row of a people answer in the shape the enrichment uses */
export const person = (r) => { const e = (r.matched_experiences ?? []).find((x) => x[5] !== false) ?? r.matched_experiences?.[0] ?? []; return { name: r.name, title: e[1] ?? r.latest_experience_title ?? '', at: e[0] ?? r.latest_experience_company ?? '', since: e[3] ?? '', place: r.location_name ?? '', url: String(r.url ?? '').replace('https://linkedin.com', 'https://www.linkedin.com'), followers: r.num_followers ?? null, latest_at: r.latest_experience_company ?? '', by: 'Clay' }; };

/** questions: [{ id, query }] -> Map(id -> rows). onDone(n) after every turn. Throws when Clay cannot be asked at all */
export async function ask(kind, questions, { say = () => {}, stopped = () => false, onDone = () => {} } = {}) {
  const out = new Map();
  let todo = [];
  for (const q of questions) { const have = known(`clay.${kind}`, q.query, DAYS); have === undefined ? todo.push(q) : out.set(q.id, have); }
  onDone(out.size);
  let draft = null;
  let refused = 0;
  const dir = path.join(root, 'data', 'enrich');
  mkdirSync(dir, { recursive: true });
  while (todo.length && !stopped()) {
    const to = path.join(dir, `clay-${process.pid}-${Date.now()}.json`);
    const w = Q.enqueue({ login: logins.FIRST, kind: 'adhoc', task: 'src/tasks/clay-search.js', args: { ignoreQuiet: true, workspace: settings().clay.workspace, kind, draft, questions: todo.slice(0, 160), seconds: 45, to }, priority: Q.PRIORITY.button, source: 'button' });
    Q.wake(logins.FIRST);
    let row;
    for (const since = Date.now(); ; ) {
      await new Promise((ok) => setTimeout(ok, 700));
      row = Q.get(w.id);
      if (!['queued', 'running'].includes(row.state)) break;
      if (row.state === 'queued' && (stopped() || Date.now() - since > 8 * 60000)) { Q.cancel(w.id, 'not needed any more'); if (stopped()) return out; throw new Error(`the browser was not free for Clay${row.waiting ? ` (${row.waiting})` : ''}`); }
    }
    const got = existsSync(to) ? JSON.parse(readFileSync(to, 'utf8')) : null;
    rmSync(to, { force: true });
    if (!got?.answers.length) throw new Error(row.error ?? row.summary ?? 'Clay gave no answer');
    draft = got.draft;
    const query = new Map(todo.map((q) => [q.id, q.query]));
    for (const a of got.answers) if (a.status === 200) out.set(a.id, keep(`clay.${kind}`, query.get(a.id), a.rows ?? [])); else { refused++; if (refused < 3) say(`Clay refused a question: ${a.why?.slice(0, 160)}`); }
    if (refused > 10 && !out.size) throw new Error('Clay refuses the questions');
    const asked = new Set(got.answers.map((a) => a.id));
    todo = todo.filter((q) => !asked.has(q.id));
    onDone(questions.length - todo.length);
  }
  return out;
}
