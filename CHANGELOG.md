# Changelog

Readers see the short version of this in Settings → Versions (`src/lib/releases.ts`).

## 2.2.2 (2026-12-23)

- Shared links show a picture (`share.png`, drawn by `brand/share/build.mjs` in the hub's repo).

## 2.2.1 (2026-12-23)

- Fixed: “The blog was updated” could appear after an error that had nothing to do with an update.

## 2.2.0 (2026-12-23)

- **Offline and installable**: the newest 12 posts, and any that were opened or saved, open without a connection.
- **Search does more**: ⌘K / Ctrl+K also finds actions, themes and Settings sections. `?` opens Help.
- **Back up and restore** saved posts, history and settings. Deleting has Undo. Reads the file from "Export my data" in 2.1.0.
- **Settings** in the family's standard form, with Storage, App, Versions and About. A System theme, which is the default for new readers.
- The blog has its own logo. The tab says "Blog", or the page and "Blog".
- Faster start: source lists load with the post page only (202 KB to 151 KB of JavaScript, compressed).
- Fixed: reading tools had no names for screen readers on phones, sideways scrolling at 320px, low contrast in Nord and Sepia, a day in the history that could be off by one, and links in the footer.
- Unit tests, real-Chrome checks and CI that runs them before every deploy.

## 2.1.0 (2026-12-22)

- **Settings** (gear in the header, or press `,`): everything is stored in this browser only.
- **Four looks**: Glass (frosted cards over a drifting colour field), Brutal (ink outlines, hard shadows), Retro (neon sun, grid floor, mono labels) and Minimal.
- **Twelve colour themes**: Light, Sepia, Forest, Sun, Solarized, Marble, Dark, Midnight, Ocean, Nord, Monokai and Neon. Any look works with any theme.
- **Accessibility**: high contrast, reduce motion and reduce transparency, each System / On / Off.
- **Reading**: text size (S–XL), line spacing, column width, justified text, and switches for takeaways and cover art.
- **On device**: Listen (read aloud with your system voices), plus Summarize and Translate with Chrome's built-in AI. Posts never leave your computer.
- **Your library**: Save posts, a Saved page, "Continue reading" on the home page, data export and clearing.
- Light/dark quick switch in the header.

## 2.0.0 (2026-12-22)

- Rebuilt as a technical blog in the Promptuary editorial style: aurora masthead, generated cover art per post, topic facets (LLMs & GenAI, Agentic AI, Cloud & Infra, Software Engineering, Security, Essays).
- New pages: Today, Latest (grouped by week, filters), one page per topic, ⌘K search.
- Posts: one Markdown file each with frontmatter; key takeaways, table of contents, numbered sources and further reading.
- Build writes a static page per route (titles, descriptions, canonical links), `rss.xml`, `sitemap.xml` and `robots.txt`.
- `npm run check:posts` validates every post; `-- --links` checks every cited URL.
- Smaller bundles: the post page and code highlighting load on demand.
