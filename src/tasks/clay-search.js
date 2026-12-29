// Asks Clay's own search, signed in as the owner is in this browser: companies or people, 0 credits, no table is made
// (docs/ops/clay-lane.md). Queued by src/enrich/clay.js. It works in the system's own tab and leaves it on about:blank.
// args: { workspace, kind: people | companies, draft?, questions: [{ id, query }], seconds?, to }
// The answers are written to the file `to`: { draft, answers: [{ id, status, rows, why }], left: [ids not asked in time] }
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../settings.js';

export default async function run({ page, log, args }) {
  const { workspace, kind, questions, seconds = 45, to } = args;
  if (!/^\d+$/.test(String(workspace)) || !['people', 'companies'].includes(kind)) throw new Error('which Clay workspace, and people or companies?');
  if (!path.resolve(to).startsWith(path.join(root, 'data') + path.sep)) throw new Error('the answers go into the data folder only');
  const out = { draft: args.draft ?? null, answers: [], left: [] };
  const call = (p, body) => page.evaluate(async ([p, body]) => {
    const r = await fetch('https://api.clay.com' + p, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const text = await r.text();
    try { return { status: r.status, body: JSON.parse(text) }; } catch { return { status: r.status, body: null, text: text.slice(0, 300) }; }
  }, [p, body]).catch((e) => ({ status: 0, text: e.message.split('\n')[0] }));
  const newDraft = async () => { const d = await call(`/v3/workspaces/${workspace}/search-preview`, { provider: 'clay', entityType: kind }); out.draft = d.body?.definition?.id ?? null; return d; };
  try {
    await page.goto(`https://app.clay.com/workspaces/${workspace}/home`, { waitUntil: 'domcontentloaded', timeout: 40000 });
    await page.waitForTimeout(1200);
    if (!out.draft) { const d = await newDraft(); if (!out.draft) throw new Error([401, 403].includes(d.status) ? 'Clay is not signed in in this browser' : `Clay gave no search (${d.status})`); }
    const todo = [...questions];
    const until = Date.now() + seconds * 1000;
    await Promise.all([0, 1, 2, 3].map(async () => {
      while (todo.length && Date.now() < until) {
        const q = todo.shift();
        const ask = () => call(`/v3/workspaces/${workspace}/search-dsl/query`, { query: q.query, selectMode: 'preview', userQueryHasLimit: false, searchSourceConfigurationPreviewId: out.draft });
        let r = await ask();
        if ([0, 429, 500, 502, 503].includes(r.status)) { await page.waitForTimeout(1500).catch(() => {}); r = await ask(); }
        out.answers.push({ id: q.id, status: r.status, rows: r.body?.rows ?? null, why: r.status === 200 ? null : (r.text ?? JSON.stringify(r.body)).slice(0, 900) });
      }
    }));
    out.left = todo.map((q) => q.id);
  } finally {
    writeFileSync(to, JSON.stringify(out));
    await page.goto('about:blank').catch(() => {});
  }
  const bad = out.answers.filter((a) => a.status !== 200).length;
  log(`Clay: ${out.answers.length} questions answered${bad ? `, ${bad} refused` : ''}${out.left.length ? `, ${out.left.length} left for the next turn` : ''}`);
  return { summary: `Clay search (${kind}): ${out.answers.length} answered, ${out.left.length} left` };
}
