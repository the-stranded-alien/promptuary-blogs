/**
 * Reads and validates every post in src/content/posts.
 *
 * One file per post: src/content/posts/<slug>.md, with YAML frontmatter
 * (see README.md › Writing a post). Used by the Vite plugin (build index,
 * RSS, sitemap, per-post HTML) and by `npm run check:posts`.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { parse } from 'yaml';

export const TOPIC_IDS = ['ai-models', 'agents', 'cloud', 'engineering', 'security', 'essays'];
const FM = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function stripFrontmatter(raw) {
  return raw.replace(FM, '');
}

function wordCount(md) {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`[\]()!|-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean).length;
}

function asDate(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v ?? '');
}

/** Parse one file. Returns { meta, errors }. */
export function parsePost(file, raw) {
  const errors = [];
  const slug = basename(file, '.md');
  const m = raw.match(FM);
  if (!m) return { meta: null, errors: [`${slug}: missing --- frontmatter ---`] };

  let fm;
  try {
    fm = parse(m[1]) ?? {};
  } catch (e) {
    return { meta: null, errors: [`${slug}: frontmatter is not valid YAML (${e.message.split('\n')[0]})`] };
  }
  const body = raw.slice(m[0].length);
  const words = wordCount(body);

  const link = (l, i, list) => {
    if (!l || typeof l !== 'object' || !l.title || !l.url) {
      errors.push(`${slug}: ${list}[${i}] needs title and url`);
      return null;
    }
    if (!/^https?:\/\//.test(l.url)) errors.push(`${slug}: ${list}[${i}] url must start with http(s)://`);
    let publisher = l.publisher;
    if (!publisher) {
      try { publisher = new URL(l.url).hostname.replace(/^www\./, ''); } catch { publisher = ''; }
    }
    return { title: String(l.title), url: String(l.url), publisher: String(publisher) };
  };

  const meta = {
    slug,
    title: String(fm.title ?? ''),
    dek: String(fm.dek ?? ''),
    date: asDate(fm.date),
    updated: fm.updated ? asDate(fm.updated) : undefined,
    topic: String(fm.topic ?? ''),
    tags: Array.isArray(fm.tags) ? fm.tags.map(String) : [],
    featured: fm.featured === true,
    status: fm.status === 'draft' ? 'draft' : 'published',
    takeaways: Array.isArray(fm.takeaways) ? fm.takeaways.map(String) : [],
    sources: (Array.isArray(fm.sources) ? fm.sources : []).map((l, i) => link(l, i, 'sources')).filter(Boolean),
    further: (Array.isArray(fm.further) ? fm.further : []).map((l, i) => link(l, i, 'further')).filter(Boolean),
    words,
    readingTime: Math.max(1, Math.round(words / 230)),
  };

  if (!SLUG.test(slug)) errors.push(`${slug}: file name must be lowercase-kebab-case`);
  if (!meta.title) errors.push(`${slug}: title is required`);
  if (!meta.dek) errors.push(`${slug}: dek (one-line summary) is required`);
  if (!DATE.test(meta.date)) errors.push(`${slug}: date must be YYYY-MM-DD`);
  if (!TOPIC_IDS.includes(meta.topic)) errors.push(`${slug}: topic must be one of ${TOPIC_IDS.join(', ')}`);
  if (meta.topic !== 'essays') {
    if (meta.sources.length < 3) errors.push(`${slug}: cite at least 3 sources`);
    if (words < 450) errors.push(`${slug}: body is ${words} words; write at least 450`);
  }
  return { meta, errors };
}

/** Load every post. Sorted newest first (then by title for a stable order). */
export function loadPosts(dir) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.md'));
  const posts = [];
  const errors = [];
  for (const f of files) {
    const { meta, errors: e } = parsePost(f, readFileSync(join(dir, f), 'utf8'));
    errors.push(...e);
    if (meta) posts.push(meta);
  }
  posts.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.title.localeCompare(b.title)));
  return { posts, errors };
}
