# Promptuary Blog

Technical blog at **blogs.promptuary.in**, part of Promptuary (amber facet). React 19 + Vite 7 + Tailwind v4, static on GitHub Pages. Repo: the-stranded-alien/promptuary-blogs.

## The one rule about content

**Technical posts only, never news.** Every post teaches how something works or how to build, run, debug or secure it. A news event may only be the hook for a technical piece. Before writing or editing any post, load the **`promptuary-blog-post`** skill (`.claude/skills/promptuary-blog-post/SKILL.md`) and follow it: deep research first, verify every citation, then run the checks.

## Layout

Follow `../CLAUDE.md` and the root `promptuary` skill. `npm run check` = lint, types, unit tests.

- `src/content/posts/<slug>.md`: one file per post, YAML frontmatter (title, dek, date, topic, tags, takeaways, sources, further). Bodies load per page.
- `plugins/posts.ts`: Vite plugin. `virtual:posts` metadata index, and `virtual:post-details` (takeaways, sources, further reading), which only the post page loads; on build writes per-route HTML shells (titles, descriptions, canonical), `rss.xml`, `sitemap.xml`, `robots.txt`.
- `scripts/posts-lib.mjs` + `scripts/check-posts.mjs`: parsing and validation (`npm run check:posts`, add `-- --links` to check URLs).
- `src/data/posts.ts`: topics (facet per topic), date helpers, related posts.
- `src/components/Cover.tsx`: generated cover art per post (topic motif, seeded by slug). No stock images.
- Pages: Home (`/`), Latest (`/latest`, grouped by week), Topic (`/topic/:id`), Post (`/blog/:slug`), Saved (`/saved`), About.
- `src/settings.ts` + `src/context/ThemeContext.tsx`: reader settings (look, theme, accessibility, reading, features). `cleanSettings` checks everything that is read. The pre-paint script in `index.html` mirrors `applySettings`; keep them in sync.
- `src/styles/themes.css`: 12 colour themes (`data-theme`) and 4 looks (`data-look`: glass, brutal, retro, minimal). Themes set colour tokens only; looks set shape and decoration tokens only.
- `src/components/{Dialog,SettingsDialog,HelpDialog,Palette,WhatsNew,ToastRegion}.tsx`: the family's standard pieces. A dialog has its own toast, because nothing outside an open dialog can be clicked.
- `src/sw.js` + `scripts/offline.mjs`: the offline copy. `blog-shell-<build>` is replaced by every build, `blog-posts` (the text of posts) stays. The build puts post bodies in `assets/posts/`.
- `scripts/keep-previous-assets.mjs`: keeps the last build's files on each deploy, for tabs that are still open.
- `src/lib/releases.ts`: version and release notes. Same number as `package.json` (tested). New posts are not a release.
- `src/lib/library.ts` (saved posts, reading history, backup and restore) and `src/lib/onDevice.ts` (read aloud, Chrome built-in Summarizer/Translator), all local to the browser.

## Saved in readers' browsers: these names never change

All in localStorage, listed in `src/lib/keys.ts`: `promptuary-blog:settings`, `promptuary-blog:library` (and `-unreadable`), `promptuary-blog:last-version`, `promptuary-blog:last-backup`, and `promptuary-blog:theme` (before 2.1.0, only read). `onDeviceAi` is saved the other way round from its switch, Hide AI features.

## Brand

Follow the root `../CLAUDE.md` and `../brand/BRAND.md` when working inside the Promptuary folder: tokens only (no hard-coded colours), Inter / JetBrains Mono, IconPark through `src/icons.tsx`, every look × theme combination must pass contrast; high contrast, reduce motion and reduce transparency switch decoration off.

## Checks before calling anything done

`npm run check`, `npm run build` (also validates posts), `npm run test:browser` (real Chrome: reading, saved data, offline, every look and theme with axe), and a look in the browser in Glass/Light, Brutal/Dark and Retro/Neon at desktop and 390px (no horizontal overflow).
