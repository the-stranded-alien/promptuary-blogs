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
npm ci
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

## Checks

```bash
npm run check          # lint, types, unit tests
npm run build          # validates posts, then builds to dist/
npm run test:browser   # real Chrome on that build
```

## Deployment

Push to `main`. GitHub Actions runs every check, builds and deploys. Nothing is deployed if a check fails.

See `CLAUDE.md` for how the code is laid out.
