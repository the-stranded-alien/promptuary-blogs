---
title: "Context engineering for long-running agents: compaction, notes, sub-agents and just-in-time retrieval"
dek: "Bigger context windows didn't make long agent tasks easy. Models get less reliable as input grows, so an agent that keeps everything eventually drowns in its own history. These are the techniques that keep an agent's context small and useful over hours of work."
date: 2026-01-01
topic: agents
tags: [agents, context-engineering, memory, llm, architecture]
takeaways:
  - "Context is a budget, not a bucket: research across 18 models found performance becomes less reliable as input length grows, even on simple tasks."
  - "Load information just in time: keep paths, IDs and queries in context and fetch the content when needed, instead of preloading everything."
  - "For long tasks, combine compaction (summarize and restart), structured notes outside the window, tool-result clearing and sub-agents that return short summaries."
sources:
  - title: "Effective context engineering for AI agents"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
  - title: "Context Rot: How Increasing Input Tokens Impacts LLM Performance"
    publisher: Chroma Research
    url: https://www.trychroma.com/research/context-rot
  - title: "Lost in the Middle: How Language Models Use Long Contexts"
    publisher: TACL (Liu et al.)
    url: https://arxiv.org/abs/2307.03172
further:
  - title: "Context editing"
    publisher: Claude API docs
    url: https://platform.claude.com/docs/en/build-with-claude/context-editing
---

Prompt engineering asks how to word an instruction. Agents raise a bigger question. Over a task that runs for hundreds of steps, *which tokens should be in the model's context at each step?* Anthropic's engineering team calls this **context engineering**: choosing the configuration of context most likely to produce the behaviour you want, across everything the model sees, not just the prompt.

It matters because an agent's context only grows: every tool call adds its input and output, every file read adds a file, and every mistake adds the attempt that caused it. Left alone, a long-running agent fills its window with its own history and gets worse as it goes.

## Why "just use a bigger window" doesn't work

Long-context models can *accept* hundreds of thousands of tokens. They don't use all of them equally well.

- **Lost in the middle.** Liu et al. (TACL) found that models answering from many documents did best when the relevant information was at the start or end of the input, and significantly worse when it was in the middle, even for models built for long contexts.
- **Context rot.** Chroma tested 18 models, including GPT-4.1, Claude 4, Gemini 2.5 and Qwen3, and found performance becomes "increasingly unreliable as input length grows", even on simple retrieval and copying tasks. Distractors, text that resembles the answer but isn't it, made it worse. On LongMemEval, every model scored higher with a focused ~300-token prompt than with the full ~113,000-token history containing the same answer.

Anthropic frames it as an **attention budget**: context is "a finite resource with diminishing marginal returns". Each extra token competes for the model's attention with the tokens that matter. The goal is the smallest set of high-signal tokens that gets the job done.

## Technique 1: just-in-time retrieval

The most common anti-pattern is preloading: putting the whole codebase, every document or the full database schema into the prompt "in case it's needed". The alternative is to keep **lightweight identifiers** in context (file paths, URLs, record IDs, saved queries) and give the agent tools to load the content when it decides it needs it.

That's how coding agents work in practice. They don't read the repository up front. They list directories, `grep` for symbols and open the few files that matter. Anthropic describes Claude Code as a hybrid: some files, such as project instructions, are loaded up front, and everything else is fetched on demand. The structure itself carries information. A file called `tests/test_billing.py` tells the agent a lot before it reads a line.

Design implications:

- Give the agent **search and navigation tools**, not just "read everything" tools.
- Return **references with summaries** from tools: titles, paths and one-line descriptions, so the agent can choose what to open.
- Keep a small, stable core loaded up front (instructions, conventions, the task) and let the rest be pulled in.

## Technique 2: compaction

When the context approaches its limit, **compaction** summarizes the conversation so far and restarts with the summary in place of the history. The hard part is deciding what survives:

- **Keep:** the goal, decisions made and why, constraints discovered, current state ("tests in `billing/` pass, the migration is half written"), open questions, and unresolved errors.
- **Drop:** raw tool outputs already acted on, superseded plans, file contents that can be re-read, and dead ends. Keep a one-line *lesson* from a dead end, not the attempt itself.

Tune compaction on real transcripts. Start by keeping more and then cut, because a summary that loses a constraint causes the agent to repeat a mistake it already made.

A lighter form is **tool-result clearing**: once a tool result has been used, replace it with a short placeholder. Old file reads and search results are usually the largest and least valuable tokens in a long transcript. The Claude API offers this as a server-side context edit. It clears the oldest tool results past a threshold, keeps the most recent few, and can exclude specific tools. Its docs recommend clearing enough at once to justify the prompt-cache rewrite each clear causes.

## Technique 3: structured notes outside the window

Some state shouldn't live in the conversation at all. **Structured note-taking** means the agent writes progress to files outside its context, such as a `NOTES.md`, a to-do list or a decisions log, and reads them back after compaction or in a new session.

This works because the notes are *written by the agent for itself* at the moment it knows what matters, rather than reconstructed by a summarizer later. A good notes file has a fixed shape:

```markdown
## Goal
Migrate billing to the new invoice API without downtime.
## Decisions
- Dual-write for one release, then cut over (old API has no idempotency keys).
## Done
- Schema migration 0042 applied in staging.
## Next
- Backfill invoices created before 2025-06-01.
## Gotchas
- Sandbox API rejects amounts with more than 2 decimal places.
```

The Claude API pairs tool-result clearing with a memory tool for this reason: details written to memory can be looked up after the original tool results are gone.

## Technique 4: sub-agents with clean contexts

A lead agent can hand a focused task, such as "find every caller of `charge()` and how it handles errors", to a **sub-agent** with a fresh context. The sub-agent may read 40 files and use 100,000 tokens doing it, but it returns a 300-token summary. The lead agent's context grows by the summary, not by the exploration.

This is the same idea as just-in-time retrieval, one level up: delegate the *search* and keep only the *result*. The cost is coordination. Sub-agents need clear, self-contained briefs, because they don't share the lead's history, and their summaries need a defined format so the lead can rely on them.

## The basics still matter

Context engineering starts with the fixed parts:

- **System prompts at the right altitude.** Specific enough to guide, general enough not to break on cases you didn't foresee. Anthropic suggests starting minimal and adding instructions in response to observed failures.
- **Few, distinct tools.** Overlapping tools waste tokens on definitions and confuse selection.
- **A few canonical examples**, not an exhaustive list of edge cases.

## A checklist

- [ ] Does the agent preload anything it could fetch on demand?
- [ ] Are old tool results cleared or summarized once used?
- [ ] Is there a compaction step, and has its summary been checked against real transcripts?
- [ ] Does the agent keep notes outside the window for state that must survive?
- [ ] Are exploratory searches delegated to sub-agents that return summaries?
- [ ] Do you measure task success at long horizons, not just on short tasks?

## In short

Longer inputs make models less reliable, so treat context as a budget. Fetch information just in time, compact and clear what's been used, keep durable state in notes outside the window, and push exploration into sub-agents that report back briefly. The agent that knows least at any moment, provided it's the right least, usually finishes the long task.
