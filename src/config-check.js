// Checks config/*.json so a typo fails loudly instead of silently changing behaviour: each file must parse, only
// known top-level keys are allowed (keys starting with "_" are notes), and the settings the system cannot run
// without must be present and the right type. Read-only. Used by the dashboard banner (src/problems.js) and
// `npm run config:check`. When you add a top-level key to a config file, add it to KNOWN here (and config/README.md).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from './settings.js';
import { registryProblems } from './logins.js';

const KNOWN = {
  'accounts.json': ['about', 'pool', 'focus', 'allocator', 'collect', 'weights', 'signals', 'hiring', 'timing', 'search', 'conversations', 'personSignals'],
  'company-searches.json': ['defaults', 'campaign', 'geos', 'companySizes', 'industries', 'categories', 'terms'],
  'icp.json': ['weights', 'tiers', 'capacity', 'geo', 'sectors', 'themes', 'profile_questions', 'excludeFromSponsorICP'],
  'outreach.json': ['agency', 'cadence', 'lint', 'templates', 'groups', 'offer', 'queue', 'followUps', 'replyLines', 'writer'],
  'pacing.json': ['quietWindows', 'restMinutes', 'workMix', 'longBreakEveryBatches', 'longBreakMinutes', 'cooldownHours', 'allowances', 'stretchDates', 'stretch'],
  'people-searches.json': ['tiers', 'regions', 'companiesPerBatch', 'dailyPageBudget', 'maxPerCompany', 'minPersonScore', 'scanUpTo', 'readAllUpTo', 'maxShowMore', 'maxShowMoreKeyword', 'keywordsBySize', 'keywords', 'focus', 'connectPerDay', 'connectPerWeek', 'fill', 'acceptCheck', 'readAboutIfMissing', 'retryFailedAfterHours'],
  'plan.json': ['entries'],
  'post-searches.json': ['defaults', 'queries'],
  'schedule.json': ['entries'],
  'searches.json': ['searches'],
  'settings.json': ['browser', 'ports', 'delays', 'linkedin'],
  'visibility.json': ['regions', 'quota', 'send', 'weights', 'portfolio', 'experiment'],
  'work.json': ['off'],
};
const read = (f) => {
  try {
    return { j: JSON.parse(readFileSync(path.join(root, 'config', f), 'utf8')) };
  } catch (e) {
    return { error: e.message.split('\n')[0] };
  }
};
const secrets = () => {
  try {
    return JSON.parse(readFileSync(path.join(root, 'data', 'secrets.json'), 'utf8'));
  } catch {
    return {};
  }
};

/** [{ level: 'bad'|'warn', text }] */
export function configProblems() {
  const out = [];
  const bad = (text) => out.push({ level: 'bad', text: `config: ${text}` });
  const warn = (text) => out.push({ level: 'warn', text: `config: ${text}` });
  const dir = path.join(root, 'config');
  if (!existsSync(dir)) return [];
  const J = {};
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const r = read(f);
    if (r.error) {
      bad(`${f} does not parse (${r.error})`);
      continue;
    }
    J[f] = r.j;
    const known = KNOWN[f];
    if (!known) continue; // example files and per-client files are not checked for keys
    for (const k of Object.keys(r.j)) if (!k.startsWith('_') && !known.includes(k) && !['about', 'help'].includes(k)) warn(`${f}: unknown key "${k}" (typo? it is ignored) — known: ${known.join(', ')}`);
  }

  const ports = Object.entries(J['settings.json']?.ports ?? {}).filter(([k]) => !k.startsWith('_'));
  if (ports.some(([, v]) => !Number.isInteger(v))) bad('settings.json: every port must be a whole number');
  if (new Set(ports.map(([, v]) => v)).size !== ports.length) bad('settings.json: two ports are the same');

  out.push(...registryProblems());

  const A = J['accounts.json'];
  if (A) {
    if (!Array.isArray(A.focus?.owners) || !A.focus.owners.length) bad('accounts.json: focus.owners must list at least one person');
    if (!Number.isFinite(A.focus?.cap)) bad('accounts.json: focus.cap must be a number');
    const s = A.search;
    if (s?.enabled) {
      for (const k of ['monthlyCap', 'perRun', 'everyMinutes']) if (!Number.isFinite(s[k])) bad(`accounts.json: search.${k} must be a number`);
      const sec = secrets();
      if (!sec.serper) bad('search lane is on but data/secrets.json has no "serper" key');
      if (!sec.exa) warn('data/secrets.json has no "exa" key: page search (Exa) is skipped');
    }
  }
  const O = J['outreach.json'];
  if (O && !(O.templates && Object.keys(O.templates).length)) bad('outreach.json: no templates');
  const P = J['pacing.json'];
  if (P && !Array.isArray(P.quietWindows)) bad('pacing.json: quietWindows must be a list');
  return out;
}
