import index from 'virtual:posts';
import { fold, wordsOf } from '../lib/platform';

export type TopicId = 'ai-models' | 'agents' | 'cloud' | 'engineering' | 'security' | 'essays';
export type Facet = 'violet' | 'magenta' | 'coral' | 'amber' | 'teal' | 'ink';

export interface SourceLink { title: string; url: string; publisher: string }

export interface PostMeta {
  slug: string;
  title: string;
  dek: string;
  date: string;
  updated?: string;
  topic: TopicId;
  tags: string[];
  featured: boolean;
  status: 'published' | 'draft';
  sourceCount: number;
  words: number;
  readingTime: number;
}

/** Only the post page needs these, so they load with it. */
export interface PostDetails { takeaways: string[]; sources: SourceLink[]; further: SourceLink[] }

export interface Topic {
  id: TopicId;
  label: string;
  short: string;
  facet: Facet;
  blurb: string;
}

export const TOPICS: Topic[] = [
  { id: 'ai-models', label: 'LLMs & GenAI', short: 'LLMs', facet: 'violet', blurb: 'How models work and how to use them well: reasoning, RAG, fine-tuning, inference and evals.' },
  { id: 'agents', label: 'Agentic AI', short: 'Agents', facet: 'magenta', blurb: 'Building agents that act: tool use, MCP, multi-agent design, sandboxing and oversight.' },
  { id: 'cloud', label: 'Cloud & Infra', short: 'Cloud', facet: 'teal', blurb: 'Serving, GPUs, Kubernetes, data platforms and the cost of running it all, plus lessons from outages.' },
  { id: 'engineering', label: 'Software Engineering', short: 'Engineering', facet: 'coral', blurb: 'Languages, frameworks, tooling and practice: how software gets built now, with code.' },
  { id: 'security', label: 'Security', short: 'Security', facet: 'amber', blurb: 'Supply chain, prompt injection, cryptography and defending systems that now include AI.' },
  { id: 'essays', label: 'Essays', short: 'Essays', facet: 'ink', blurb: 'Longer personal pieces on engineering, careers and craft.' },
];

export const TOPIC_BY_ID = Object.fromEntries(TOPICS.map((t) => [t.id, t])) as Record<TopicId, Topic>;

/** Every published post, newest first (sorted at build time). */
export const posts: PostMeta[] = index;

export function getPost(slug: string) {
  return posts.find((p) => p.slug === slug);
}

export function postsInTopic(topic: TopicId) {
  return posts.filter((p) => p.topic === topic);
}

/** Posts with every word in the title, summary, tags or topic. Title matches come first. */
export function searchPosts(query: string, list = posts) {
  const words = wordsOf(query);
  if (!words.length) return list;
  return list
    .map((p) => {
      const title = fold(p.title);
      const all = `${title} ${fold(`${p.dek} ${p.tags.join(' ')} ${TOPIC_BY_ID[p.topic].label}`)}`;
      return { p, hit: words.every((w) => all.includes(w)), inTitle: words.filter((w) => title.includes(w)).length };
    })
    .filter((x) => x.hit)
    .sort((a, b) => b.inTitle - a.inTitle)
    .map((x) => x.p);
}

/* ── Bodies load on demand, one chunk per post ─────────────────── */
const bodies = import.meta.glob('../content/posts/*.md', { query: '?raw', import: 'default' }) as Record<string, () => Promise<string>>;

export async function loadBody(slug: string): Promise<string> {
  const load = bodies[`../content/posts/${slug}.md`];
  if (!load) throw new Error(`No post body for ${slug}`);
  const raw = await load();
  return raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
}

/* ── Dates ─────────────────────────────────────────────────────── */
const parse = (d: string) => new Date(d + 'T12:00:00');

export function fmtDate(d: string, style: 'long' | 'short' | 'day' = 'long') {
  const date = parse(d);
  if (style === 'short') return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  if (style === 'day') return date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

/** Monday of the post's week, as YYYY-MM-DD. */
export function weekOf(d: string) {
  const date = parse(d);
  const day = (date.getDay() + 6) % 7; // Monday = 0
  date.setDate(date.getDate() - day);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

export function weekLabel(monday: string) {
  const start = parse(monday);
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  const sameMonth = start.getMonth() === end.getMonth();
  const a = start.toLocaleDateString('en-GB', { day: 'numeric', month: sameMonth ? undefined : 'short' });
  const b = end.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return `${a} – ${b}`;
}

export function groupByWeek(list: PostMeta[]) {
  const groups: { week: string; posts: PostMeta[] }[] = [];
  for (const p of list) {
    const w = weekOf(p.date);
    const last = groups[groups.length - 1];
    if (last && last.week === w) last.posts.push(p);
    else groups.push({ week: w, posts: [p] });
  }
  return groups;
}

/** Tags used most across the latest posts: the "trending" strip. */
export function trendingTags(limit = 10, window = 30) {
  const counts = new Map<string, number>();
  for (const p of posts.slice(0, window)) for (const t of p.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([t]) => t);
}

export function related(post: PostMeta, n = 3) {
  const score = (p: PostMeta) =>
    p.tags.filter((t) => post.tags.includes(t)).length * 2 + (p.topic === post.topic ? 1 : 0);
  return posts
    .filter((p) => p.slug !== post.slug)
    .map((p) => ({ p, s: score(p) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || (a.p.date < b.p.date ? 1 : -1))
    .slice(0, n)
    .map((x) => x.p);
}
