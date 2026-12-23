/**
 * Vite plugin for the blog's content.
 *
 * - `virtual:posts` exports the metadata of every published post, newest
 *   first. Post bodies stay out of it and load per page.
 * - `virtual:post-details` holds each post's takeaways, sources and further
 *   reading. Only the post page needs them, so it loads with that page.
 * - On build it writes a static HTML shell per route (so links share with the
 *   right title, description and preview, and deep links need no 404 hop),
 *   plus rss.xml and sitemap.xml.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';
// @ts-expect-error plain ESM helper shared with scripts/check-posts.mjs
import { loadPosts } from '../scripts/posts-lib.mjs';

const SITE = 'https://blogs.promptuary.in';
const SITE_NAME = 'Promptuary Blog';
const SITE_DESC = 'Technical deep dives on LLMs, agents, cloud and software engineering, with code and sources. Part of Promptuary.';
const VIRTUAL = 'virtual:posts';
const RESOLVED = '\0' + VIRTUAL;
const DETAILS = 'virtual:post-details';
const RESOLVED_DETAILS = '\0' + DETAILS;

interface Meta {
  slug: string; title: string; dek: string; date: string; topic: string;
  tags: string[]; status: string; updated?: string;
  takeaways: string[]; sources: unknown[]; further: unknown[];
}

const TOPIC_LABEL: Record<string, string> = {
  'ai-models': 'LLMs & GenAI',
  agents: 'Agentic AI',
  cloud: 'Cloud & Infra',
  engineering: 'Software Engineering',
  security: 'Security',
  essays: 'Essays',
};

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function shell(html: string, o: { title: string; share?: string; desc: string; path: string; type?: string; date?: string }) {
  const url = SITE + o.path;
  const tags = [
    `<title>${esc(o.title)}</title>`,
    `<meta name="description" content="${esc(o.desc)}" />`,
    `<link rel="canonical" href="${url}" />`,
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:type" content="${o.type ?? 'website'}" />`,
    `<meta property="og:title" content="${esc(o.share ?? o.title)}" />`,
    `<meta property="og:description" content="${esc(o.desc)}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:image" content="${SITE}/share.png" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="${SITE_NAME}: logo and address" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    o.date ? `<meta property="article:published_time" content="${o.date}" />` : '',
  ].filter(Boolean).join('\n    ');
  return html
    .replace(/<title>[\s\S]*?<\/title>/, '')
    .replace(/<meta name="description"[^>]*>/, '')
    .replace('<!--head-meta-->', tags);
}

export default function postsPlugin(): Plugin {
  let root = process.cwd();
  let outDir = 'dist';
  let isBuild = false;
  const dir = () => resolve(root, 'src/content/posts');

  return {
    name: 'promptuary-posts',
    configResolved(c) {
      root = c.root;
      outDir = resolve(c.root, c.build.outDir);
      isBuild = c.command === 'build';
    },
    resolveId(id) {
      return id === VIRTUAL ? RESOLVED : id === DETAILS ? RESOLVED_DETAILS : undefined;
    },
    load(id) {
      if (id !== RESOLVED && id !== RESOLVED_DETAILS) return;
      const { posts, errors } = loadPosts(dir()) as { posts: Meta[]; errors: string[] };
      if (errors.length) {
        const msg = `Post problems:\n- ${errors.join('\n- ')}`;
        if (isBuild) this.error(msg);
        else this.warn(msg);
      }
      const visible = posts.filter((p) => p.status === 'published');
      if (id === RESOLVED_DETAILS) {
        return `export default ${JSON.stringify(Object.fromEntries(visible.map(({ slug, takeaways, sources, further }) => [slug, { takeaways, sources, further }])))};`;
      }
      return `export default ${JSON.stringify(visible.map((p) => ({ ...p, sourceCount: p.sources.length, takeaways: undefined, sources: undefined, further: undefined })))};`;
    },
    configureServer(server) {
      const d = dir();
      server.watcher.add(d);
      const reload = (file: string) => {
        if (!file.startsWith(d)) return;
        for (const id of [RESOLVED, RESOLVED_DETAILS]) {
          const mod = server.moduleGraph.getModuleById(id);
          if (mod) server.moduleGraph.invalidateModule(mod);
        }
        server.ws.send({ type: 'full-reload' });
      };
      server.watcher.on('add', reload);
      server.watcher.on('change', reload);
      server.watcher.on('unlink', reload);
    },
    closeBundle() {
      if (!isBuild) return;
      const { posts } = loadPosts(dir()) as { posts: Meta[] };
      const visible = posts.filter((p) => p.status === 'published');
      const index = readFileSync(join(outDir, 'index.html'), 'utf8');

      const write = (path: string, html: string) => {
        const folder = join(outDir, path);
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, 'index.html'), html);
      };

      writeFileSync(join(outDir, 'index.html'), shell(index, { title: 'Blog', share: `${SITE_NAME}: technical deep dives on AI, agents, cloud and engineering`, desc: SITE_DESC, path: '/' }));
      write('latest', shell(index, { title: `Latest · Blog`, desc: 'Every post, newest first, grouped by week.', path: '/latest' }));
      write('blog', shell(index, { title: `Latest · Blog`, desc: 'Every post, newest first, grouped by week.', path: '/latest' }));
      write('about', shell(index, { title: `About · Blog`, desc: 'Who writes the Promptuary Blog and how posts are researched, tested and sourced.', path: '/about' }));
      for (const [id, label] of Object.entries(TOPIC_LABEL)) {
        write(`topic/${id}`, shell(index, { title: `${label} · Blog`, desc: `Posts on ${label}.`, path: `/topic/${id}` }));
      }
      for (const p of visible) {
        write(`blog/${p.slug}`, shell(index, { title: `${p.title} · Blog`, share: p.title, desc: p.dek, path: `/blog/${p.slug}`, type: 'article', date: p.date }));
      }

      const items = visible.slice(0, 50).map((p) => `    <item>
      <title>${esc(p.title)}</title>
      <link>${SITE}/blog/${p.slug}</link>
      <guid isPermaLink="true">${SITE}/blog/${p.slug}</guid>
      <pubDate>${new Date(p.date + 'T06:00:00Z').toUTCString()}</pubDate>
      <category>${esc(TOPIC_LABEL[p.topic] ?? p.topic)}</category>
      <description>${esc(p.dek)}</description>
    </item>`).join('\n');
      writeFileSync(join(outDir, 'rss.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${SITE_NAME}</title>
    <link>${SITE}</link>
    <description>${esc(SITE_DESC)}</description>
    <language>en</language>
    <atom:link href="${SITE}/rss.xml" rel="self" type="application/rss+xml" />
${items}
  </channel>
</rss>
`);

      const urls = ['/', '/latest', '/about', ...Object.keys(TOPIC_LABEL).map((t) => `/topic/${t}`), ...visible.map((p) => `/blog/${p.slug}`)];
      const lastmod = (u: string) => visible.find((p) => `/blog/${p.slug}` === u)?.date ?? visible[0]?.date;
      writeFileSync(join(outDir, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${SITE}${u}</loc>${lastmod(u) ? `<lastmod>${lastmod(u)}</lastmod>` : ''}</url>`).join('\n')}
</urlset>
`);
      writeFileSync(join(outDir, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${SITE}/sitemap.xml\n`);
    },
  };
}
