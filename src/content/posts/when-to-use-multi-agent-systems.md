---
title: "One agent or many? When orchestrator-worker multi-agent systems pay off, and when they fall apart"
dek: "Multi-agent architectures promise parallelism and specialization, but they also multiply cost and split context across agents that can't see each other's decisions. This post weighs the evidence: Anthropic's research system, where an orchestrator with parallel subagents beat a single agent by 90%, and Cognition's argument for single-threaded agents. It ends with a decision rule and design guidelines."
date: 2026-09-23
topic: agents
tags: [agents, multi-agent, orchestration, architecture, llm]
takeaways:
  - "Orchestrator-workers means a lead model decides subtasks at runtime, delegates them to workers, and synthesizes the results; it suits breadth-first tasks whose subtasks can't be predicted and run independently."
  - "Anthropic's multi-agent research system beat a single agent by 90.2% on its internal eval, largely by spending more tokens in parallel (about 15× a chat), so it only pays for valuable, parallelizable work."
  - "When subtasks depend on shared decisions, as in most coding, split context produces conflicting work; default to a single agent with good context management, and when you do delegate, give workers clear objectives, output formats, boundaries and enough context."
sources:
  - title: "How we built our multi-agent research system"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/multi-agent-research-system
  - title: "Don't Build Multi-Agents"
    publisher: Cognition (Walden Yan)
    url: https://cognition.com/blog/dont-build-multi-agents
  - title: "Building effective agents"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/building-effective-agents
---

"Should this be one agent or several?" is one of the first architecture questions in any agent project, and one of the most hotly argued. In June 2025 two well-known teams published what looked like opposite answers within a day of each other: Anthropic described a multi-agent research system that significantly outperformed a single agent, and Cognition published *Don't Build Multi-Agents*. Read closely, they agree on when each approach works.

## The pattern: orchestrator-workers

Anthropic's *Building effective agents* defines the pattern: "a central LLM dynamically breaks down tasks, delegates them to worker LLMs, and synthesizes their results." It differs from simple **parallelization** (running predefined subtasks side by side, or the same task several times for voting) in one key way: the **orchestrator decides the subtasks at runtime**, based on the input. It's for problems where you can't predict in advance what the subtasks will be.

## The case for: breadth-first research

Anthropic's research feature uses that pattern. A **lead agent** analyzes the question, plans, and spawns **subagents** that search different aspects **in parallel**, each with its own context window, then returns condensed findings for the lead to synthesize.

The results:

- A system with an Opus 4 lead and Sonnet 4 subagents outperformed a single Opus 4 agent by **90.2%** on Anthropic's internal research evaluation.
- On the BrowseComp benchmark, **token usage alone explained about 80% of the variance** in performance, with the number of tool calls and model choice explaining most of the rest. Multi-agent systems work partly because they let you **spend more tokens in parallel**: each subagent explores with a fresh context, and the lead sees only the distilled results.
- The cost is real: agents use about **4×** the tokens of a chat, and multi-agent systems about **15×**. The task has to be valuable enough to justify it.

Anthropic is explicit about where this fits: **breadth-first** queries with many independent directions, information that exceeds one context window, and many tools. And where it doesn't: tasks needing **shared context** or many dependencies between agents, which it says includes **most coding tasks**.

## The case against: split context, conflicting decisions

Cognition's essay (Walden Yan) argues from the failure side, with two principles:

1. **Share context, and share full agent traces, not just individual messages.** A subagent given only its task description misses the reasoning and decisions made so far.
2. **Actions carry implicit decisions, and conflicting decisions carry bad results.** Every action embeds assumptions about style, interfaces and interpretation. Agents working in parallel without seeing each other make incompatible ones.

Their example: split "build a Flappy Bird clone" into "background" and "bird" subagents. One produces a background that looks like Super Mario Bros., the other a bird that neither looks nor moves like Flappy Bird's, and the final agent has to reconcile two incompatible halves. Passing the original task to each subagent helps but isn't enough, because each one's interpretation drifts through its own tool calls and turns.

Their recommendation: default to a **single-threaded, linear agent** with continuous context, and handle very long tasks with **context compression** that condenses history into key decisions, which is hard but keeps one coherent line of reasoning.

## Reconciling them: a decision rule

The two positions agree once you ask one question: **do the subtasks need to agree on decisions made along the way?**

| | Prefer multi-agent (orchestrator-workers) | Prefer a single agent |
|---|---|---|
| Subtask independence | High: separate sources, regions, documents | Low: parts must fit together |
| Output combination | Summaries merged by a lead | One coherent artifact (code, design, document) |
| Context | Too much for one window, but separable | Shared decisions matter more than volume |
| Value per task | High enough to justify ~15× tokens | Cost-sensitive or frequent |
| Examples | Research, due diligence, broad search, evaluating many candidates | Coding, writing, multi-step transactions |

Even in coding, a common middle ground is **read-only subagents** for exploration (searching a codebase, reading documentation) that return findings to a single agent that makes all the **decisions and edits**.

## If you do delegate: design guidelines

From Anthropic's lessons building its system:

- **Write real task briefs.** Vague instructions like "research the semiconductor shortage" led subagents to duplicate each other's work. Each worker needs an **objective**, an **output format**, guidance on **tools and sources**, and clear **boundaries** so it doesn't overlap with its siblings.
- **Scale effort to complexity.** Give the orchestrator explicit rules, from one agent with a few tool calls for simple facts to many subagents for broad comparisons, so easy questions aren't over-resourced.
- **Pass enough context.** Cognition's point applies to orchestrators too: include the relevant decisions and constraints, not just a one-line task.
- **Return condensed, structured results** so the lead's context isn't flooded, and keep links to sources for verification.
- **Evaluate early with small samples.** Anthropic found around **20 representative queries** enough to see large effects early on, scored by an LLM judge against a rubric, plus human testing to catch issues automation missed, such as a bias toward SEO-heavy sources.
- **Engineer for long-running state.** Errors compound in stateful agents, so resume from **checkpoints** rather than restarting. Deploy new versions without breaking in-flight runs (Anthropic uses **rainbow deployments**). Watch for **synchronous bottlenecks** where the lead waits on its slowest subagent.

## In short

Orchestrator-worker systems, where a lead agent decides subtasks at runtime, runs workers in parallel and synthesizes their results, shine on breadth-first, separable, high-value work like research, where Anthropic measured a 90% gain over a single agent, largely by spending far more tokens in parallel. They break down when subtasks must agree on decisions, as in most coding, because split context produces conflicting work. Default to one agent with good context management, delegate read-only or independent work, and when you do go multi-agent, write precise briefs, pass context, scale effort, and evaluate early.
