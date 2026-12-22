# Changelog

## 2.0.0 (2026-12-22)

- Rebuilt as a technical blog in the Promptuary editorial style: aurora masthead, generated cover art per post, topic facets (LLMs & GenAI, Agentic AI, Cloud & Infra, Software Engineering, Security, Essays).
- New pages: Today, Latest (grouped by week, filters), one page per topic, ⌘K search.
- Posts: one Markdown file each with frontmatter; key takeaways, table of contents, numbered sources and further reading.
- Build writes a static page per route (titles, descriptions, canonical links), `rss.xml`, `sitemap.xml` and `robots.txt`.
- `npm run check:posts` validates every post; `-- --links` checks every cited URL.
- Smaller bundles: the post page and code highlighting load on demand.
