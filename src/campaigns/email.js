// Which companies cold email writes to as well (docs/design/campaign-system.md, "Overlap with cold email"). The email project
// is another folder with its own repository; it is read, never changed. Its sending tool cannot be asked on its present
// plan, so this knows what that project's files record: who is scheduled, who was uploaded, who replied.
//   refresh()     fetch the project and read its lists: once a morning, or by the button
//   overlap()     company -> { people, first_on, uploaded, replied, lists, side, why } for companies we hold
//   writeSkip()   data/exports/skip-for-email.txt: one web address per line, for the project's own upload script
// data/email-project.json (this machine only): { dir, ref, schedule, uploaded, replied, lists: [folder, ...] }
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';
import { open, tx } from '../db.js';

const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
const db = open('people.db');
db.exec(`CREATE TABLE IF NOT EXISTS email_contacts (
  domain TEXT PRIMARY KEY, people INTEGER, first_on TEXT, uploaded INTEGER, replied INTEGER, lists TEXT, roles TEXT, read_at TEXT
);`);
export const project = () => { try { return JSON.parse(readFileSync(path.join(root, 'data', 'email-project.json'), 'utf8')); } catch { return null; } };
const domainOf = (u) => String(u ?? '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0].trim();
// addresses many companies share say nothing about which company it is
const SHARED = /^(linkedin|facebook|instagram|eventbrite|gmail|outlook|hotmail|yahoo|icloud|linktr|google|wixsite|wordpress|bit)\./;
const git = (dir, args) => new Promise((ok, no) => execFile('git', ['-C', dir, ...args], { maxBuffer: 64e6, windowsHide: true, timeout: 60000 }, (e, out) => (e ? no(new Error(String(e.message).split('\n')[0])) : ok(out))));

export function csv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const t = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (t[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift() ?? [];
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h.trim().toLowerCase(), r[i] ?? ''])));
}

export async function refresh({ say = () => {} } = {}) {
  const p = project();
  if (!p?.dir || !existsSync(p.dir)) return { ok: false, error: 'the cold-email project is not set up here (data/email-project.json)' };
  let note = null;
  await git(p.dir, ['fetch', '--quiet', 'origin']).catch((e) => (note = `could not fetch the newest version: ${e.message.slice(0, 120)}`));
  const ref = p.ref ?? 'origin/main';
  const files = (await git(p.dir, ['ls-tree', '-r', '--name-only', ref, ...(p.lists ?? ['.'])])).split('\n').map((f) => f.trim());
  const show = (f) => git(p.dir, ['show', `${ref}:${f}`]).catch(() => '');
  const words = async (f) => new Set((f ? await show(f) : '').split(/\r?\n/).map((x) => x.trim().toLowerCase()).filter(Boolean));
  const [uploaded, replied] = [await words(p.uploaded), await words(p.replied)];
  const by = new Map();
  const put = (d, f) => {
    if (!d || SHARED.test(d)) return;
    const x = by.get(d) ?? by.set(d, { people: new Set(), first_on: null, uploaded: 0, lists: new Set(), roles: new Set() }).get(d);
    f(x);
  };
  const read = (rows, list, dated) => {
    for (const r of rows) {
      const email = String(r.email ?? '').toLowerCase();
      for (const d of new Set([domainOf(r.website ?? r.domain), email.includes('@') ? email.split('@')[1] : ''])) put(d, (x) => {
        if (email) x.people.add(email);
        x.lists.add(list);
        if (r.job_title) x.roles.add(r.job_title.slice(0, 60));
        if (uploaded.has(email)) x.uploaded = 1;
        const on = dated ? String(r.load_date ?? '').slice(0, 10) : '';
        if (/^\d{4}-/.test(on) && (!x.first_on || on < x.first_on)) x.first_on = on;
      });
    }
  };
  for (const f of files.filter((x) => /\.csv$/i.test(x) && (x === p.schedule || new RegExp(p.match ?? '(final-leads|campaign-leads|upload-)', 'i').test(path.posix.basename(x))))) read(csv(await show(f)), f === p.schedule ? 'schedule' : f.split('/').slice(1, -1).join('/') || f, f === p.schedule);
  const at = new Date().toISOString();
  tx(db, () => {
    db.exec('DELETE FROM email_contacts');
    const add = db.prepare('INSERT INTO email_contacts (domain, people, first_on, uploaded, replied, lists, roles, read_at) VALUES (?,?,?,?,?,?,?,?)');
    for (const [d, x] of by) add.run(d, x.people.size, x.first_on, x.uploaded, replied.has(d) ? 1 : 0, [...x.lists].join(', '), [...x.roles].slice(0, 5).join(', '), at);
  });
  const o = await overlap();
  const skip = await writeSkip(o, replied);
  say(`cold email: ${by.size} companies in its lists, ${o.size} of them ours, ${skip.n} on the skip list${note ? ` (${note})` : ''}`);
  return { ok: true, companies: by.size, ours: o.size, note, skip };
}

export const readAt = () => db.prepare('SELECT max(read_at) t FROM email_contacts').get().t ?? null;

/** company -> what email plans there, and which side goes on: whoever wrote first; nobody yet: LinkedIn takes Focus, email the rest */
export async function overlap() {
  const cs = await fresh('company-store.js');
  const tiers = new Map((await fresh('accounts/store.js')).db.prepare('SELECT company_key, tier FROM accounts').all().map((r) => [r.company_key, r.tier]));
  const mail = new Map(db.prepare('SELECT * FROM email_contacts').all().map((r) => [r.domain, r]));
  if (!mail.size) return new Map();
  // the first message that went out on LinkedIn, per company; an invitation alone is not a conversation, but it is a start
  const wrote = new Map(db.prepare(`SELECT account_key k, min(coalesce(occurred_at, at)) t FROM outreach_events WHERE kind = 'sent' AND account_key IS NOT NULL GROUP BY 1`).all().map((r) => [r.k, r.t]));
  const invited = new Map(db.prepare(`SELECT company_key k, min(done_at) t FROM connect_queue WHERE done_at IS NOT NULL AND company_key IS NOT NULL GROUP BY 1`).all().map((r) => [r.k, r.t]));
  const today = new Date().toISOString().slice(0, 10);
  const out = new Map();
  for (const c of (await cs.companiesByKey()).values()) {
    const m = mail.get(domainOf(c.website));
    if (!m || (!tiers.has(c.company_key) && !invited.has(c.company_key))) continue;
    const mailed = m.replied || (m.uploaded && m.first_on && m.first_on <= today) ? m.first_on ?? today : null;
    const ours = wrote.get(c.company_key) ?? invited.get(c.company_key) ?? null;
    const focus = tiers.get(c.company_key) === 'focus';
    const quiet = mailed && !m.replied && mailed < new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10); // a month without an answer by email
    const [side, why] = quiet ? ['linkedin', `email got no answer since ${mailed}`] : mailed && (!ours || mailed < ours.slice(0, 10)) ? ['email', `email wrote first (${mailed})`] : ours ? ['linkedin', `${wrote.has(c.company_key) ? 'written to' : 'invited'} on LinkedIn first (${ours.slice(0, 10)})`] : focus ? ['linkedin', 'a Focus company nobody has written to yet'] : m.first_on ? ['email', 'scheduled for email, and not a Focus company'] : ['linkedin', 'only on an email list, with nothing scheduled'];
    out.set(c.company_key, { key: c.company_key, name: c.name, domain: m.domain, tier: tiers.get(c.company_key) ?? 'explore', people: m.people, first_on: m.first_on, uploaded: !!m.uploaded, replied: !!m.replied, lists: m.lists, roles: m.roles, side, why, soon: side === 'linkedin' && !m.uploaded && !!m.first_on && m.first_on <= new Date(Date.now() + 21 * 86400000).toISOString().slice(0, 10) });
  }
  return out;
}

/** the companies email should leave out: everyone LinkedIn is with, and whoever the email project already lists as answered */
export async function writeSkip(o, replied = new Set()) {
  const file = path.join(root, 'data', 'exports', 'skip-for-email.txt');
  mkdirSync(path.dirname(file), { recursive: true });
  const ours = [...(o ?? (await overlap())).values()].filter((x) => x.side === 'linkedin').map((x) => x.domain);
  const all = [...new Set([...replied, ...ours])].sort();
  writeFileSync(file, all.join('\n') + '\n');
  return { file, n: ours.length };
}
