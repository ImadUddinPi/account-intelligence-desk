// Asking Claude something without a session (docs/design/campaign-system.md, "Morning preparation"). One call in, one JSON
// answer out, through the Claude Code installed on this laptop and the owner's own login, so it uses the normal allowance.
//   ask({ what, system, prompt, schema, model, web, timeoutMs }) -> the answer, checked against the schema
// The text we send holds what other people wrote (profiles, posts, replies). So no call can touch the laptop: it gets no
// tools at all, or with web: true only the two that search and read public pages. No settings, plugins or notes are loaded.
// Every call is written down in ai_runs. data/ai.json (this machine only): { bin, configDir }, both optional.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { root } from './settings.js';
import { open } from './db.js';

const db = open('people.db');
db.exec(`CREATE TABLE IF NOT EXISTS ai_runs (id INTEGER PRIMARY KEY, at TEXT, what TEXT, model TEXT, ms INTEGER, tokens_in INTEGER, tokens_out INTEGER, ok INTEGER, error TEXT)`);

const machine = () => {
  try { return JSON.parse(readFileSync(path.join(root, 'data', 'ai.json'), 'utf8')); } catch { return {}; }
};
const binary = () => [machine().bin, path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude')].find((f) => f && existsSync(f)) ?? 'claude';
/** the owner's login, never an API key left in the environment, and nothing of a session this may be started from */
function env() {
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (/^(ANTHROPIC_|CLAUDE)/i.test(k)) delete e[k];
  const dir = machine().configDir ?? process.env.CLAUDE_CONFIG_DIR;
  return dir ? { ...e, CLAUDE_CONFIG_DIR: dir } : e;
}

// worth asking again: nothing came back, or the service was busy. Not a wrong login, a used-up allowance or a bad answer
const PASSING = /did not answer|overloaded|\b(?:429|500|502|503|529)\b|timed? ?out|ECONN|network|socket/i;
/** the answer; asked again twice, after 5 and 20 seconds, when it failed for a passing reason */
export async function ask(q) {
  for (const wait of [5000, 20000, 0]) {
    try {
      return await once(q);
    } catch (e) {
      if (!wait || !PASSING.test(e.message)) throw e;
      await new Promise((ok) => setTimeout(ok, wait));
    }
  }
}
async function once({ what = 'question', system, prompt, schema, model = 'sonnet', web = false, timeoutMs = 180000 }) {
  const cwd = path.join(os.tmpdir(), 'desk-ai'); // an empty folder: nothing there to be read as instructions
  mkdirSync(cwd, { recursive: true });
  // the instructions go in a file: Windows takes 32,767 characters on a command line, and the style guide alone is most of that
  const told = path.join(os.tmpdir(), 'desk-ai-told');
  mkdirSync(told, { recursive: true });
  const file = path.join(told, `${randomUUID()}.txt`);
  writeFileSync(file, system);
  const tools = web ? 'WebSearch,WebFetch' : '';
  const args = ['-p', '--model', model, '--tools', tools, ...(web ? ['--allowedTools', tools] : []), '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence', '--output-format', 'json', '--system-prompt-file', file, '--json-schema', JSON.stringify(schema)];
  const t0 = Date.now();
  let out = '';
  let err = '';
  let code = null;
  let failed = null;
  let j = null;
  try {
    await new Promise((ok, no) => {
      const p = spawn(binary(), args, { cwd, env: env(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      const kill = setTimeout(() => { p.kill(); no(new Error(`no answer in ${Math.round(timeoutMs / 1000)} s`)); }, timeoutMs);
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (err += d));
      p.on('error', (e) => { clearTimeout(kill); no(e); });
      p.on('close', (c) => { clearTimeout(kill); code = c; ok(); }); // closed, not only ended: the last of its answer has arrived
      p.stdin.on('error', () => {});
      p.stdin.end(prompt);
    });
    try { j = JSON.parse(out.slice(out.indexOf('{'))); } catch { throw new Error(`Claude did not answer (ended with ${code}): ${(err || out).trim().slice(0, 200)}`); }
    if (j.is_error || !j.structured_output) throw new Error(String(j.result ?? j.subtype ?? 'no answer').slice(0, 200));
    return j.structured_output;
  } catch (e) {
    failed = e.message;
    throw e;
  } finally {
    rmSync(file, { force: true });
    const u = j?.usage ?? {};
    db.prepare('INSERT INTO ai_runs (at, what, model, ms, tokens_in, tokens_out, ok, error) VALUES (?,?,?,?,?,?,?,?)').run(new Date().toISOString(), what, model, Date.now() - t0, (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), u.output_tokens ?? 0, failed ? 0 : 1, failed);
  }
}

/** the calls of the last days, for the System page */
export const runs = (days = 7) => db.prepare(`SELECT substr(at, 1, 10) day, what, model, count(*) n, sum(ok) ok, sum(tokens_in) tokens_in, sum(tokens_out) tokens_out, max(error) error FROM ai_runs WHERE at >= ? GROUP BY 1, 2, 3 ORDER BY 1 DESC, 2`).all(new Date(Date.now() - days * 86400000).toISOString());
