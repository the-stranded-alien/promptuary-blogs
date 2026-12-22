import { expect, it, vi } from 'vitest';

vi.mock('virtual:posts', () => ({
  default: [
    { slug: 'one', title: 'Kubernetes probes', dek: 'About agents too', tags: ['ops'], topic: 'cloud', date: '2026-12-21' },
    { slug: 'two', title: 'Résumé of agents', dek: 'x', tags: ['mcp'], topic: 'agents', date: '2026-12-20' },
    { slug: 'three', title: 'Old', dek: 'x', tags: [], topic: 'essays', date: '2026-01-01' },
  ],
}));
const { searchPosts, weekOf, weekLabel, groupByWeek, posts } = await import('./posts');
const slugs = (q: string) => searchPosts(q).map((p) => p.slug);

it('finds posts by every word, ignoring case and accents, with title matches first', () => {
  expect(slugs('AGENTS')).toEqual(['two', 'one']);
  expect(slugs('resume mcp')).toEqual(['two']);
  expect(slugs('nothing here')).toEqual([]);
  expect(slugs('  ')).toHaveLength(3);
});
it('puts Sunday in the week that started on Monday, also across a new year', () => {
  expect(weekOf('2026-12-20')).toBe('2026-12-14');
  expect(weekOf('2026-12-21')).toBe('2026-12-21');
  expect(weekOf('2026-01-01')).toBe('2025-12-29');
  expect(weekLabel('2025-12-29')).toMatch(/29 Dec.*4 Jan 2026/);
  expect(groupByWeek(posts).map((g) => g.posts.length)).toEqual([1, 1, 1]);
});
