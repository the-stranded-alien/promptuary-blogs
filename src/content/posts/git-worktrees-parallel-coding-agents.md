---
title: "Running coding agents in parallel with git worktrees: isolation, setup and cleanup"
dek: "Two agents editing one checkout will trample each other. Git worktrees give each task its own directory and branch on one shared repository. Here is how they work, a small script that sets up a worktree per task, the traps (gitignored files, ports, dirty removals), and how agent tools build on the same idea."
date: 2026-01-12
topic: engineering
tags: [git, agents, coding-agents, developer-tools, workflows]
takeaways:
  - "A worktree is an extra checkout of the same repository: its own files, HEAD and index, sharing the object store and branches, so commits in one are visible to all without fetching."
  - "Git refuses to check out one branch in two worktrees, which is exactly the guard parallel agents need; give every task its own branch."
  - "A fresh worktree has no gitignored files, dependencies or free ports; script that setup, and review and remove worktrees deliberately."
sources:
  - title: "git-worktree documentation"
    publisher: Git
    url: https://git-scm.com/docs/git-worktree
  - title: "Run parallel sessions with worktrees"
    publisher: Claude Code docs
    url: https://code.claude.com/docs/en/worktrees
  - title: "Introducing Codex"
    publisher: OpenAI
    url: https://openai.com/index/introducing-codex/
---

Coding agents are now good enough that the bottleneck is often *you*: one agent fixes a bug while you wait. The obvious next step is to run several at once, one on the login bug, one on search and one on the flaky test. The obvious problem is that they share a working directory. One agent's half-finished edit breaks the other's test run, and two `git checkout`s fight over `HEAD`.

Cloud agents avoid this by giving every task its own sandbox. OpenAI's Codex, for example, runs "each task … in its own cloud sandbox environment, preloaded with your repository." On your own machine, the tool for the job is one that has been in git for years: **worktrees**.

## What a worktree is

`git worktree add` creates a **linked worktree**: another directory with its own checked-out files, attached to the same repository as your main checkout. The git docs spell out what is shared and what isn't:

| Per worktree | Shared by all worktrees |
|---|---|
| The files on disk | The object database (all commits, trees, blobs) |
| `HEAD` | Branches and tags (`refs/heads`, `refs/tags`) |
| The index (staging area) | Remotes and, by default, `.git/config` |

So a commit made in one worktree is immediately visible from every other without a fetch, because it went into the shared object store. A worktree costs only its checked-out files; nothing is cloned.

Git also enforces one rule that matters a lot for parallel agents: **a branch can be checked out in only one worktree at a time.**

```text
$ git worktree add .worktrees/again agent/add-search
fatal: 'agent/add-search' is already used by worktree at '.../.worktrees/x'
```

Two agents can never be on the same branch by accident.

## A worktree per task

Here's a small script that gives each task its own worktree and branch, copies the gitignored `.env` across, and assigns a port:

```bash
#!/usr/bin/env bash
set -euo pipefail
base=${BASE:-main}
port=4100
for task in "$@"; do
  dir=".worktrees/$task"
  git worktree add -q -b "agent/$task" "$dir" "$base"
  [ -f .env ] && cp .env "$dir/.env"          # gitignored files don't come along
  echo "PORT=$port" >> "$dir/.env"; port=$((port + 1))
  echo "ready: $dir on agent/$task"
done
```

Running it in a test repository with git 2.50:

```text
$ ./agents-up.sh fix-login add-search
ready: .worktrees/fix-login on agent/fix-login (PORT=4100)
ready: .worktrees/add-search on agent/add-search (PORT=4101)

$ git worktree list
.../app                         ec964b2 [main]
.../app/.worktrees/add-search   ec964b2 [agent/add-search]
.../app/.worktrees/fix-login    ec964b2 [agent/fix-login]
```

Then start one agent in each directory. A commit made in `add-search` shows up straight away in `git log agent/add-search` from the main checkout, and the main checkout's files stay untouched.

Add `.worktrees/` to `.gitignore` so the nested checkouts don't show as untracked files.

## The traps

**Gitignored files don't come along.** A worktree is a fresh checkout of *tracked* files. `.env`, local config, `node_modules` and build caches are missing. Copy the small config files, as the script does, and install dependencies in each worktree. With pnpm or uv, the shared package store keeps that cheap.

**Shared resources still collide.** Worktrees isolate files, not ports, databases, Docker container names or caches in your home directory. Two agents both running `npm run dev` on port 3000, or both resetting one local test database, will still fight. Give each worktree its own port, database name or schema, and container prefix.

**Removing a worktree can lose work.** `git worktree remove` refuses if there are modified or untracked files:

```text
fatal: '.worktrees/fix-login' contains modified or untracked files, use --force to delete it
```

That's a good default. Don't script `--force` blindly: check `git -C <dir> status` first, and remember that removing the directory doesn't delete the branch, which is where the committed work lives. If you delete a worktree directory by hand, run `git worktree prune` to clean up git's records.

**Configuration is shared.** By default every worktree reads the same `.git/config`. If one task needs, say, sparse checkout, enable `extensions.worktreeConfig` and use `git config --worktree`.

## How agent tools use the same idea

Agent tools now build this in. Claude Code, for example, has a `--worktree` (`-w`) flag that creates a worktree under `.claude/worktrees/<name>/` on a new `worktree-<name>` branch, and a `.worktreeinclude` file (in `.gitignore` syntax) listing gitignored files such as `.env` to copy into each new worktree. Its subagents can run in worktrees of their own. When you exit, it checks for changes, untracked files and new commits before offering to remove the worktree. These are the same steps as the script above: a branch per task, copy the local config, clean up carefully.

Whichever tool you use, the human part is the same:

1. **Keep tasks small and independent.** Agents on overlapping files will produce merge conflicts, just as people would.
2. **Review each branch like a pull request.** Run the tests in that worktree, read the diff with `git diff main...agent/<task>`, and merge or discard.
3. **Clean up deliberately.** `git worktree list` shows what's still around. Remove each worktree once its branch is merged or abandoned.

## In short

Worktrees give each agent its own directory, `HEAD` and index on one shared repository. Git's one-branch-per-worktree rule keeps agents from colliding. Script the setup that a fresh checkout lacks (env files, dependencies, ports), and treat removal as a review step, not a cleanup command.
