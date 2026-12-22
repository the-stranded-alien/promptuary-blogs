#!/usr/bin/env node
/**
 * npm run check:posts — validates every post's frontmatter and length.
 * Add --links to also check that every cited URL answers (slow, needs network).
 */
import { fileURLToPath } from 'node:url';
import { loadPosts } from './posts-lib.mjs';

const dir = fileURLToPath(new URL('../src/content/posts', import.meta.url));
const { posts, errors } = loadPosts(dir);

const slugs = new Set();
for (const p of posts) {
  if (slugs.has(p.slug)) errors.push(`${p.slug}: duplicate slug`);
  slugs.add(p.slug);
}

if (process.argv.includes('--links')) {
  const urls = [...new Set(posts.flatMap((p) => [...p.sources, ...p.further].map((l) => l.url)))];
  const bad = [];
  const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36';
  let i = 0;
  async function worker() {
    while (i < urls.length) {
      const url = urls[i++];
      try {
        const res = await fetch(url, { redirect: 'follow', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
        // 401/403/429 usually mean a bot wall, not a dead link.
        if (res.status === 404 || res.status === 410 || res.status >= 500) bad.push(`${res.status} ${url}`);
      } catch (e) {
        bad.push(`ERR ${url} (${e.cause?.code ?? e.name})`);
      }
    }
  }
  await Promise.all(Array.from({ length: 12 }, worker));
  for (const b of bad) {
    const owners = posts.filter((p) => [...p.sources, ...p.further].some((l) => b.includes(l.url))).map((p) => p.slug);
    errors.push(`dead link: ${b} (in ${owners.join(', ')})`);
  }
  console.log(`Checked ${urls.length} links.`);
}

const published = posts.filter((p) => p.status === 'published');
console.log(`${published.length} published posts, ${posts.length - published.length} drafts.`);
if (errors.length) {
  console.error(`\n${errors.length} problem(s):\n- ${errors.join('\n- ')}`);
  process.exit(1);
}
console.log('All posts are valid.');
