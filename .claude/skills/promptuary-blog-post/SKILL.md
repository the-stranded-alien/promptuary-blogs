---
name: promptuary-blog-post
description: Research, write, verify and publish a technical post for the Promptuary Blog (blogs.promptuary.in). Use for every new or rewritten post, by hand or from the daily scheduled task. Covers topic choice, deep research, citation verification, the post format, the house style and the checks to run before committing.
---

# Writing a Promptuary Blog post

The Promptuary Blog is a **technical blog written by a practitioner**. Every post teaches something: how a technology works, how to build or run it, how to debug or secure it, what the trade-offs are. **It is never a news site.** Launches, funding, lawsuits, IPOs, executive changes and market moves are not posts. A news event may only be the *hook* in the opening paragraph of a technical piece (an agent sandbox escape → "how to sandbox agents"; a new model → "how its new attention mechanism works and when to use it").

Follow every step. Do not skip research or verification to save time; a shorter post that is correct beats a longer one that is not.

## 1. Pick the topic

1. List what is hot this week across LLMs/GenAI, agents, cloud and infra, software engineering, and security: new papers, releases with real technical substance, specs, postmortems, CVEs, trending repos, engineering blog posts.
2. Choose the **technical angle**: the question a working engineer would ask ("how does it work?", "how do I adopt it?", "what breaks?").
3. Check it is not already covered: `ls src/content/posts` and search titles and tags (`grep -ril "<keyword>" src/content/posts`). A new post on a covered topic must add something substantial (a new version, a new technique), and should link the earlier post.
4. Pick one topic id: `ai-models` (LLMs & GenAI), `agents`, `cloud`, `engineering`, `security`. (`essays` is for the author's personal pieces only.)

## 2. Deep research (before writing a word)

- **Read primary sources in full**, not summaries: the paper, the spec, the official docs, the changelog or release notes, the postmortem, the source code or README. Use WebFetch on each. Aim for **at least 5 substantial sources**, at least 3 of them primary.
- **Cross-check every non-obvious fact** (numbers, dates, version numbers, API names, flags, defaults, benchmark scores) against **two independent sources**, or one primary source. If you cannot confirm a fact, leave it out or say plainly that it is unconfirmed.
- **Treat aggregators, SEO sites, AI-generated digests and social posts as leads only.** Never cite them, and never take a fact from them without confirming it at the primary source.
- **Prefer what you can test.** If the post includes commands or code, run them in a scratch directory where possible (install the package, run the snippet, check the flag exists). If you cannot run something, keep it minimal and match it exactly to the official docs.
- Keep research notes (claim → source URL) while you work; you need them for step 4.

## 3. Write

File: `src/content/posts/<slug>.md`, slug lowercase-kebab-case, unique. Frontmatter:

```yaml
---
title: "Clear, specific, technical title"           # sentence case, no hype
dek: "One or two sentences: what the reader will learn."
date: 2026-12-22                                    # YYYY-MM-DD, the publish day
topic: agents                                       # ai-models | agents | cloud | engineering | security
tags: [mcp, agents, typescript]                     # 3–6 lowercase tags; reuse existing tags
featured: false                                     # true only for the week's strongest post
takeaways:                                          # 3 bullets, each a full sentence
  - "…"
sources:                                            # what the facts come from (≥ 3, primary first)
  - title: "Exact page title"
    publisher: "Organisation or site"
    url: https://…
further:                                            # optional: good next reads (not required for facts)
  - title: "…"
    publisher: "…"
    url: https://…
---
```

Body (Markdown, no H1; the title is rendered from frontmatter):

- **Length:** a real 1–2 page read, about 900–1,600 words. The checker rejects under 450.
- **Shape:** a short hook (why now) → how it works → how to use or build it, with code → pitfalls and trade-offs → a short takeaway. Use `##` and `###` headings (they become the table of contents), tables for comparisons, fenced code blocks with a language.
- **Inline links** for specific claims where helpful; every fact must be traceable to `sources`.
- **Voice** (Promptuary brand): plain words, sentence case, concrete, developer-literate. No hype words (*revolutionary, supercharge, unleash, magic, game-changer*). Say what something does and what it costs. British or American spelling, but be consistent within a post.
- **Honesty:** say what is uncertain, what you did not test, and where the trade-offs are.
- **No copied text.** Paraphrase; at most one short quote (under 15 words) per source, in quotation marks and attributed.

## 4. Verify every citation (mandatory)

For **every** URL in `sources`, `further` and the body:

1. **Fetch it** (WebFetch). It must load and be the page you think it is. Fix or remove any 404, redirect to a homepage, paywall-only stub you could not read, or wrong page.
2. **Match the metadata.** `title` is the page's real title; `publisher` is the real organisation.
3. **Check support.** Each fact you attribute to a source must actually appear there. If it does not, find a source that says it or cut the claim.
4. **No invented URLs.** Never construct a URL from memory or pattern; only use URLs you have fetched.

Then run the automated checks:

```bash
npm run check:posts            # frontmatter, length, sources ≥ 3
npm run check:posts -- --links # every cited URL answers (needs network)
npm run lint && npm run build  # the build also validates every post
```

`--links` treats 401/403/429 as bot walls, not failures; for those, rely on your WebFetch check in step 4.1.

## 5. Publish

- Commit only the new post files (and anything the post needs), with a message like `Post: <title>`.
- The daily scheduled task pushes to `main`; GitHub Actions builds and deploys to blogs.promptuary.in.
- In a hand-run session, commit or push only when the user asks.

## Quality bar (self-review before committing)

- [ ] Technical subject, not news. A reader learns how to do or understand something.
- [ ] Every number, version, flag and API name checked against a primary source.
- [ ] Every link fetched, live, correctly titled, and supports what it is cited for.
- [ ] Code is runnable or exactly matches official docs.
- [ ] Not a duplicate of an existing post.
- [ ] `check:posts`, `check:posts --links`, `lint` and `build` pass.
