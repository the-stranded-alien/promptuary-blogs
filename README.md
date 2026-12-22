# Promptuary Blog

blogs.promptuary.in · Technical deep dives on LLMs, agents, cloud and software engineering. Built with React 19, Vite, Tailwind CSS v4, and React Router v7. Deployed to GitHub Pages.

## Stack

- **React 19** + **TypeScript**
- **Vite 7** — build tool
- **Tailwind CSS v4** — styling
- **React Router v7** — client-side routing
- **react-markdown** — renders blog post content written in Markdown
- **GitHub Pages** — hosting

## Development

```bash
npm install
npm run dev
```

## Adding a post

Posts are technical deep dives, never news. Follow `.claude/skills/promptuary-blog-post/SKILL.md`.

Create `src/content/posts/<slug>.md` with YAML frontmatter (`title`, `dek`, `date`, `topic`, `tags`, `takeaways`, `sources`, optional `further`), then:

```bash
npm run check:posts            # validate every post
npm run check:posts -- --links # check every cited URL answers
npm run build                  # also validates posts
```

## Deployment

### Automatic (recommended)

Push to the `main` branch — GitHub Actions will build and deploy automatically.

> Enable GitHub Pages in your repo settings:
> **Settings → Pages → Source → GitHub Actions**

### Manual

```bash
npm run deploy
```

This runs `gh-pages -d dist` after building.

## Project structure

```
src/
  components/      # Layout, Navbar, Footer, PostCard
  context/         # ThemeContext (light/dark mode)
  data/            # posts.ts — all blog content lives here
  pages/           # Home, Blog, Post, About, NotFound
```
