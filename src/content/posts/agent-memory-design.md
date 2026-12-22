---
title: "Giving agents memory that lasts: file-based memory, what to store, and how to keep it safe"
dek: "A context window is working memory: it empties when the session ends or overflows. Long-running and recurring agents need somewhere durable to keep progress, decisions and preferences. This post covers the memory hierarchy idea behind MemGPT, file-based memory tools, what's worth remembering, and the security rules for a store the model writes to."
date: 2026-12-21
topic: agents
tags: [agents, memory, context-engineering, llm, security]
takeaways:
  - "Treat the context window as fast, small memory and an external store as slow, large memory; the agent moves information between them, as MemGPT proposed with its OS-style memory hierarchy."
  - "File-based memory (like Claude's client-side memory tool) lets the agent view, create, edit and delete notes it reads at the start of each session; Anthropic measured a 39% gain on an agentic search eval with memory plus context editing."
  - "Store durable, decision-relevant facts (progress logs, preferences, lessons), not transcripts; validate every path, cap sizes, expire stale files and treat memory as untrusted input."
sources:
  - title: "MemGPT: Towards LLMs as Operating Systems"
    publisher: arXiv (Packer et al., 2023)
    url: https://arxiv.org/abs/2310.08560
  - title: "Managing context on the Claude Developer Platform"
    publisher: Claude blog
    url: https://claude.com/blog/context-management
  - title: "Memory tool"
    publisher: Claude API documentation
    url: https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool
---

An agent's context window is its working memory. Everything it knows about the current task (instructions, files read, tool results, its own reasoning) has to fit there, and all of it disappears when the session ends or the window fills up. For a one-shot question that's fine. For an agent that works on a codebase across many sessions, handles a customer over weeks, or runs a nightly job that should improve over time, it's a serious limitation. Agents need **memory that outlives the context window**.

## The memory hierarchy idea

*MemGPT* (Packer et al., 2023) framed the problem with an operating-systems analogy: computers give programs the illusion of large memory by moving data between **fast, small** memory and **slow, large** storage. MemGPT applies "virtual context management" to LLMs: the context window is the fast tier, external storage is the slow tier, and the model itself decides what to page in and out.

Most practical agent memory designs follow the same shape:

| Tier | Holds | Lifetime |
|---|---|---|
| **Context window** | The current task: instructions, recent turns, tool results | One request or session |
| **Session state** | Summaries, scratchpads, compacted history | One long session |
| **Long-term memory** | Progress, decisions, preferences, lessons learned | Across sessions |
| **Knowledge base** | Documents, code, records (usually retrieved, not written by the agent) | Independent of the agent |

What makes long-term memory distinctive is that **the agent writes it**. That's both its power and its main risk.

## File-based memory

The simplest effective design is a **directory of files** the agent can read and edit with a small tool. Claude's **memory tool** is a concrete example:

- The model can `view` a directory or file, `create` files, `str_replace` and `insert` text, and `delete` or `rename` files under `/memories`.
- It's **client-side**: the model only *requests* operations. Your application runs them against storage you choose (a per-user directory, database rows, encrypted blobs), so you control location, retention and access.
- When the tool is enabled, the API adds a system-prompt instruction telling the model to **view its memory directory before doing anything else**, record progress as it goes, and "ASSUME INTERRUPTION": its context may be reset at any moment.

Why files rather than a vector database of past conversations? Files are **legible**: humans can read, edit and audit them. They're **structured by the agent** into meaningful notes instead of raw transcripts. And reading a few small files is cheaper and more precise than retrieving fragments of old chats.

Memory pairs naturally with **context editing**, which clears stale tool results from a long session, and with **compaction**, which summarizes older history. Editing and compaction keep the working set small, and memory keeps what must survive. Anthropic reported, on an internal agentic search evaluation, a **39%** improvement from memory plus context editing over baseline, **29%** from context editing alone, and an **84%** cut in token use on a 100-turn web search eval.

## What's worth remembering

The quality of memory depends on what the agent writes. Useful categories:

- **Progress logs** for multi-session work: what's done, what's next, what's blocked. The memory tool docs describe a pattern where an initial session sets up a progress log and a feature checklist, each later session starts by reading them, and every session ends by updating them.
- **Decisions and their reasons**: "Chose Postgres over DynamoDB because of reporting needs." The reason stops a later session from reopening a settled question.
- **Preferences and conventions**: "User wants British spelling", "Tests live next to source files".
- **Lessons from failures**: "The staging deploy needs `--no-cache`; without it the build uses stale assets."

What *not* to store:

- **Raw transcripts or tool output**: they're large, mostly irrelevant, and belong in logs, not memory.
- **Things derivable from the source of truth**, such as file contents or database rows, which go stale the moment they're copied.
- **Secrets and sensitive personal data**, unless your storage and policy are built for it.

Steer the agent explicitly: "Only record information relevant to this project's build and deployment" works better than hoping it chooses well. Ask it to **update and consolidate** existing notes rather than adding new files every time.

## Security: memory is an attack surface

The agent writes files, and your code runs those writes. Treat the handler like any file API exposed to untrusted input:

- **Path traversal.** A path like `/memories/../../secrets.env` must not escape the memory root. Resolve every path to its canonical form, verify it stays within the root, and reject traversal sequences, including URL-encoded ones. The memory tool docs list exactly these checks.
- **Size limits.** Cap file sizes and how much a `view` returns, so a runaway agent can't fill your disk or its own context.
- **Expiry.** Delete files that haven't been read in a long time, so outdated "facts" don't steer future sessions.
- **Tenant isolation.** One user's memory must never be visible to another user's agent. Key storage by user or tenant, not just by agent.
- **Memory poisoning.** If an agent reads untrusted content (web pages, emails, issues), a prompt injection can persuade it to *write* attacker instructions into memory, and every future session then reads them. Treat memory as **untrusted input**: don't give memory contents more authority than the system prompt, review memory written during sessions that touched untrusted data, and keep a history so bad writes can be rolled back.

## Making memory observable

- **Version it.** Store memory in git or keep an append-only log of changes, so you can see when and why a note appeared.
- **Let humans edit it.** A user correcting a wrong memory is the fastest way to fix recurring mistakes.
- **Evaluate with and without it.** Run your agent evals from an empty memory and from a realistic one. Memory should help, and if it hurts, it's storing the wrong things.

## In short

Context windows are working memory. Durable agents also need long-term memory they read at the start of each session and update as they work. File-based memory, run client-side so you control storage, is simple, legible and effective, especially combined with context editing and compaction. Store progress, decisions, preferences and lessons rather than transcripts, and treat the store as an attack surface: validate paths, cap sizes, expire stale notes, isolate tenants, and assume a prompt injection may try to write itself into memory.
