// The LinkedIn logins this system works through, and where each one keeps its files (docs/design/control-plane.md).
//   data/logins.json (ignored by git: labels and browser paths are private; example: config/logins.example.json)
//   L1 is the login of the first set-up: its files stay at their old paths in data/. Added logins (L2, L3, ...) keep
//   theirs in data/logins/<id>/. No file means there is only L1, on the browser in config/settings.json.
//   That one is Edge as Windows has it. On any other system L1 has no browser until one is named for it in data/logins.json.
// Which login is acting: AID_LOGIN, set by a login's worker for itself, its broker and every job. The system process
// (dashboard, research) has none, so there every act names its login. Nothing falls back to L1.
// Loads once per process and imports only settings, so the broker can use it. State and rules live in src/logins/*.js.
import { existsSync, readFileSync, statSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { root, settings } from './settings.js';

export const FIRST = 'L1';
export const file = path.join(root, 'data', 'logins.json');
const DEFAULTS = { releaseUnsentDays: 14, releaseClosedDays: 90, restOthersHours: 24, ramp: { startPerDay: 5, addPerWeek: 5 }, dealFlowDeskConfirmed: false };

let was = { stamp: null, v: null };
/** the registry file with its defaults; read again when it changed. A broken file throws: guessing a login is worse. */
export function registry() {
  let stamp = 0;
  try {
    stamp = statSync(file).mtimeMs;
  } catch {} // no file: L1 only
  if (was.v && was.stamp === stamp) return was.v;
  const j = stamp ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const list = (j.logins ?? []).map((l) => ({ enabled: true, ...l }));
  if (!list.some((l) => l.id === FIRST)) list.unshift({ id: FIRST, label: FIRST, enabled: true });
  for (const l of list) {
    l.label ??= l.id;
    if (l.id === FIRST) {
      l.ports = { api: settings.ports.api, wake: settings.ports.spare, ...(l.ports ?? {}) };
      const { cdpHost, cdpPorts } = settings.browser;
      l.browser = l.browser?.userDataDir || l.browser?.attach === 'lightpanda' ? { attach: 'switch', cdpHost, cdpPorts, ...l.browser }
        : l.browser === null || process.platform !== 'win32' ? null : { attach: 'switch', ...settings.browser, ...(l.browser ?? {}) };
    }
  }
  const v = { ...DEFAULTS, ...j, ramp: { ...DEFAULTS.ramp, ...(j.ramp ?? {}) }, logins: list };
  was = { stamp, v };
  return v;
}

export const all = () => registry().logins;
export const ids = () => all().map((l) => l.id);
export function get(id) {
  const l = all().find((x) => x.id === id);
  if (!l) throw new Error(`no login "${id}" in data/logins.json`);
  return l;
}
export const labelOf = (id) => all().find((l) => l.id === id)?.label ?? id ?? null;
export const hasBrowser = (id) => !!get(id).browser;
/** logins a worker should run for */
export const workable = () => all().filter((l) => l.enabled && l.browser);

/** the login this process acts for; null in the system process */
export const current = () => process.env.AID_LOGIN || null;
/** the login an act belongs to: the one passed, else this process's. Throws when there is none. */
export function must(id = null, what = 'this') {
  const l = id ?? current();
  if (!l) throw new Error(`${what} needs a login, and this process has none`);
  return get(l).id;
}

/** a command typed by hand: --login L2, else L1 while it is the only login with a browser. Sets the process's login. */
export function fromArgs(argv = process.argv) {
  const i = argv.indexOf('--login');
  let id = i >= 0 ? argv[i + 1] : current();
  if (!id) {
    const w = workable().map((l) => l.id);
    if (w.length > 1) throw new Error(`say which login: --login ${w.join(' | ')}`);
    id = w[0] ?? FIRST;
  }
  get(id);
  if (i >= 0) argv.splice(i, 2);
  process.env.AID_LOGIN = id;
  return id;
}

/** one of a login's own files (cooldown.json, tab.json, plan-state.json, ...) */
export function pathOf(id, name) {
  if (id === FIRST) return path.join(root, 'data', name);
  const dir = path.join(root, 'data', 'logins', get(id).id);
  mkdirSync(dir, { recursive: true });
  return path.join(dir, name);
}
export const lockOf = (id) => pathOf(id, 'conductor.lock');
export const systemLock = path.join(root, 'data', 'system.lock');

/** added to every seed of a random-but-fixed-for-the-day choice, so two logins never pause and start at the same minutes;
 *  nothing for the first login, whose days stay as they were */
export const seedOf = (id) => (!id || id === FIRST ? '' : `|${id}`);

/** the login tables in control.db; created here so every process finds them */
export const TABLES = `
CREATE TABLE IF NOT EXISTS logins (
  id TEXT PRIMARY KEY,
  desired TEXT NOT NULL DEFAULT 'run', desired_at TEXT, desired_why TEXT,   -- the owner's word: run · paused
  state TEXT, cause TEXT, state_since TEXT,                                 -- what the worker last wrote (src/logins/state.js)
  heartbeat TEXT, worker_pid INTEGER, worker_started TEXT, broker_instance TEXT,
  cleared_at TEXT, cleared_how TEXT,                                        -- may act on LinkedIn (complete · partial · migration)
  account TEXT, account_confirmed_at TEXT, first_run TEXT,                  -- whose account is signed in; progress of the first reads
  rest_until TEXT, rest_by TEXT,                                            -- resting because another login was restricted
  restarts TEXT                                                             -- times the system process restarted the worker (JSON)
);
CREATE TABLE IF NOT EXISTS login_events (id INTEGER PRIMARY KEY AUTOINCREMENT, login TEXT, at TEXT, kind TEXT, state TEXT, cause TEXT);
CREATE INDEX IF NOT EXISTS login_events_login ON login_events (login, at);
`;
/** a row for every registered login; one without a browser says so */
export function register(db) {
  db.exec(TABLES);
  const now = new Date().toISOString();
  for (const l of all()) {
    const old = db.prepare('SELECT state FROM logins WHERE id = ?').get(l.id);
    const state = l.browser ? 'stopped' : 'no_browser';
    if (!old) {
      const added = db.prepare('INSERT OR IGNORE INTO logins (id, state, state_since) VALUES (?,?,?)').run(l.id, state, now).changes;
      if (added) db.prepare(`INSERT INTO login_events (login, at, kind, state) VALUES (?,?,'registered',?)`).run(l.id, now, state);
    } else if ((old.state === 'no_browser') !== !l.browser) {
      db.prepare('UPDATE logins SET state = ?, cause = NULL, state_since = ? WHERE id = ?').run(state, now, l.id);
      db.prepare(`INSERT INTO login_events (login, at, kind, state) VALUES (?,?,'state',?)`).run(l.id, now, state);
    }
  }
}

/** the schema this code needs (scripts/migrate-logins.js brings the databases there, step by step) */
export const SCHEMA = 3;
let checked = false;
/** called by src/db.js before it opens the first database: a process never runs against data it does not fit */
export function checkSchema() {
  if (checked || process.env.AID_MIGRATING) return;
  checked = true;
  const at = (f) => path.join(root, 'data', f);
  const put = (d) => {
    d.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)');
    d.prepare(`INSERT INTO kv (k, v) VALUES ('schema', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`).run(String(SCHEMA));
  };
  // a new installation has nothing to migrate
  const empty = !existsSync(at('people.db')) && !existsSync(at('control.db'));
  if (empty) mkdirSync(path.join(root, 'data'), { recursive: true });
  const d = new DatabaseSync(at('control.db'), { timeout: 5000 });
  let have = 1;
  try {
    if (empty) put(d);
    have = Number(JSON.parse(d.prepare(`SELECT v FROM kv WHERE k = 'schema'`).get()?.v ?? '1'));
  } catch {} finally {
    d.close();
  }
  if (have >= SCHEMA) return;
  console.error(`The databases are at version ${have} and this code needs version ${SCHEMA}. Stop every process, then run: node scripts/migrate-logins.js`);
  process.exit(3);
}

/** what is wrong in the registry file, for the configuration check: [{ level, text }] */
export function registryProblems() {
  const bad = (text) => ({ level: 'bad', text: `data/logins.json: ${text}` });
  let r;
  try {
    r = registry();
  } catch (e) {
    return [bad(`does not parse (${e.message.split('\n')[0]})`)];
  }
  const out = [];
  const seen = new Set();
  const ports = new Map(Object.entries(settings.ports ?? {}).filter(([k, v]) => k === 'dashboard' && v).map(([, v]) => [v, 'the dashboard']));
  for (const l of r.logins) {
    if (!/^L[1-9]\d*$/.test(l.id ?? '')) out.push(bad(`"${l.id}" is not a login id (L and a number)`));
    if (seen.has(l.id)) out.push(bad(`${l.id} is there twice`));
    seen.add(l.id);
    if (l.id !== FIRST && l.browser && !(l.ports?.api && l.ports?.wake)) out.push(bad(`${l.id} has a browser but no ports (api and wake)`));
    if (l.id !== FIRST && l.browser && !l.browser.userDataDir) out.push(bad(`${l.id}: browser.userDataDir is missing, so its worker would not know which browser is its own`));
    if (l.id !== FIRST && l.browser?.cdpPorts) out.push(bad(`${l.id}: only ${FIRST} may have fallback ports (browser.cdpPorts)`));
    for (const [k, p] of Object.entries(l.ports ?? {})) {
      if (!Number.isInteger(p)) out.push(bad(`${l.id}: port ${k} must be a whole number`));
      else if (ports.has(p)) out.push(bad(`port ${p} of ${l.id} is already used by ${ports.get(p)}`));
      else if (l.id !== FIRST && p >= 9340 && p <= 9345) out.push(bad(`port ${p} of ${l.id} is reserved (9340 to 9345 belong to ${FIRST} and deal-flow-desk)`));
      ports.set(p, ports.get(p) ?? l.id);
    }
  }
  const dirs = r.logins.map((l) => l.browser?.userDataDir).filter(Boolean).map((d) => d.toLowerCase());
  if (new Set(dirs).size !== dirs.length) out.push(bad('two logins share one browser data folder'));
  return out;
}
