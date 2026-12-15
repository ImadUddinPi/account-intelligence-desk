// node scripts/posts-digest.js [out=data/posts-digest.md]
// Groups stored on-topic posts by CV area and keeps only the sentences that carry numbers, with author,
// headline, age, engagement and link, so evidence can be read quickly and traced back to the post.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../src/settings.js';
import { allPosts, metricsIn, exportPosts } from '../src/post-store.js';

const out = process.argv[2] ?? path.join(root, 'data', 'posts-digest.md');
exportPosts();
const posts = allPosts().filter((p) => p.on_topic && p.metrics.length);
const byArea = new Map();
for (const p of posts) for (const a of p.cv_areas.length ? p.cv_areas : ['(earlier trial queries)']) {
  if (!byArea.has(a)) byArea.set(a, []);
  byArea.get(a).push(p);
}

const sentences = (t) =>
  t
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3 && metricsIn(s).length)
    .slice(0, 14);

let md = `# LinkedIn post evidence digest\n\nGenerated ${new Date().toISOString()} — ${posts.length} on-topic posts with numbers.\n`;
for (const [area, list] of [...byArea.entries()].sort()) {
  md += `\n## ${area} (${list.length})\n`;
  for (const p of list.sort((a, b) => (b.reactions ?? 0) - (a.reactions ?? 0))) {
    md += `\n### ${p.author ?? '?'} — ${p.age_text ?? '?'} ago, ${p.reactions ?? 0} reactions, ${p.comments ?? 0} comments\n`;
    md += `${(p.headline ?? '').slice(0, 160)}\n${p.link ? `Link: ${p.link}` : `Author: ${p.author_url ?? '?'}`} · key ${p.post_key}\n\n`;
    for (const s of sentences(p.text)) md += `- ${s.slice(0, 300)}\n`;
  }
}
writeFileSync(out, md);
console.log(`${posts.length} posts -> ${out}`);
