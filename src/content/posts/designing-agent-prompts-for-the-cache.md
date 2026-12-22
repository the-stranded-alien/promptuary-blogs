---
title: "Designing agent prompts for the cache: stable prefixes, moving breakpoints and hit rate"
dek: "In a long agent loop, most input tokens are ones the model has already seen. Prompt caching can bill them at a twentieth of the price, but only if the prompt is built so the prefix never changes. A practical guide with code for Anthropic, plus how OpenAI and Gemini differ."
date: 2026-11-24
topic: ai-models
tags: [prompt-caching, agents, cost, latency, llm-api]
takeaways:
  - "Order the prompt from most stable to least: tools, system prompt, then history. Put anything dynamic (dates, user names, retrieved docs) at the end."
  - "On Anthropic, set a 1-hour breakpoint on the system prompt and a moving 5-minute breakpoint on the latest message each turn."
  - "Track cache hit rate as a first-class metric: cache reads divided by total input tokens. A sudden drop means someone broke the prefix."
sources:
  - title: "Prompt caching"
    publisher: Claude Platform Docs
    url: https://platform.claude.com/docs/en/build-with-claude/prompt-caching
  - title: "Prompt caching"
    publisher: OpenAI API Docs
    url: https://developers.openai.com/api/docs/guides/prompt-caching
  - title: "Context caching"
    publisher: Google AI Studio Docs
    url: https://aistudio.google.com/docs/caching
  - title: "Don't Break the Cache: An Evaluation of Prompt Caching for Long-Horizon Agentic Tasks"
    publisher: arXiv
    url: https://arxiv.org/abs/2601.06007
  - title: "Effective context engineering for AI agents"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
further:
  - title: "Cost per task, not cost per token"
    publisher: Promptuary Blog
    url: https://blogs.promptuary.in/blog/cost-per-task-not-cost-per-token
---

An agent that runs for forty turns re-sends its tool definitions, its system prompt and the whole conversation so far on every turn. By the end, almost all of the input is text the model has processed before. Prompt caching lets the provider reuse the computed state for that prefix and bill it at a steep discount, instead of recomputing it.

The savings are large. A January 2026 study of long-horizon agents across OpenAI, Anthropic and Google reported **41–80% lower API cost** and **13–31% faster time to first token** with caching. The same paper also found that naive "cache everything" setups can make latency *worse*. How you build the prompt decides which result you get.

## How prefix caching works

Every major provider caches by **exact prefix**: the cache key is a hash of everything up to a point in the prompt. Change one token early in the prompt and everything after it is a miss. So the design rule is simple:

> Order the prompt from most stable to least stable, and never change anything you have already sent.

On the Claude API the prefix is built in a fixed order, **tools → system → messages**. A change at one level invalidates that level and everything after it. Editing a tool description invalidates the whole cache. Changing `tool_choice` or adding an image keeps tools and system cached but invalidates the messages.

## The numbers that matter (Claude, December 2026)

From the current Claude docs:

| | Multiplier of the base input price |
|---|---|
| 5-minute cache write | 1.25× |
| 1-hour cache write | 2× |
| Cache read | 0.1× standard; **0.05×** on Opus and Sonnet 5.5–5.6; **0.025×** on Fable and Mythos 5.1–5.2 |

For Claude Opus 5.6 at $4 per million input tokens, that is $5 to write a 5-minute entry, $8 for a 1-hour entry, and **$0.20 to read**. Reads also refresh the 5-minute timer for free.

Other limits worth knowing:

- Up to **4 breakpoints** (`cache_control` markers) per request.
- A minimum cacheable length of **512 tokens** on the 5.x models. Shorter prompts are not cached, and there is no error, so check usage fields rather than assuming.
- When the request is checked against the cache, the system looks backwards up to **20 blocks** from each breakpoint for an earlier entry. A run of consecutive tool results counts as one block.

## The pattern: a fixed breakpoint and a moving breakpoint

For an agent loop, two breakpoints cover almost everything:

1. A **1-hour** breakpoint at the end of the system prompt. Tools and system rarely change, and an hour survives a human pausing to read.
2. A **5-minute** breakpoint on the last block of the newest message, moved forward every turn. Each turn reads everything up to the previous breakpoint and writes only the new tail.

When TTLs are mixed, the longer one has to come first, which this layout does.

```python
import anthropic

client = anthropic.Anthropic()

# 1. Stable prefix: deterministic tool order, no timestamps or user data.
TOOLS = sorted(load_tool_definitions(), key=lambda t: t["name"])
SYSTEM = [{
    "type": "text",
    "text": SYSTEM_PROMPT,  # static text only
    "cache_control": {"type": "ephemeral", "ttl": "1h"},
}]

def with_moving_breakpoint(messages):
    """Mark the last block of the newest message as a 5-minute breakpoint."""
    *earlier, last = messages
    blocks = last["content"]
    if isinstance(blocks, str):
        blocks = [{"type": "text", "text": blocks}]
    blocks = [*blocks[:-1], {**blocks[-1], "cache_control": {"type": "ephemeral"}}]
    return [*earlier, {**last, "content": blocks}]

def step(messages):
    resp = client.messages.create(
        model="claude-opus-5-6",
        max_tokens=4096,
        tools=TOOLS,
        system=SYSTEM,
        messages=with_moving_breakpoint(messages),
    )
    record_cache_metrics(resp.usage)
    return resp
```

Notice that `with_moving_breakpoint` copies the history instead of mutating it. Breakpoints from earlier turns are not left behind, so you never exceed the limit of four.

## Measure the hit rate

The response tells you exactly what happened:

- `cache_read_input_tokens`: served from cache.
- `cache_creation_input_tokens`: written to cache this turn.
- `input_tokens`: everything after the last breakpoint, billed at the normal rate.

These three add up to the total input. Track one number per agent run:

```python
def record_cache_metrics(u):
    total = u.cache_read_input_tokens + u.cache_creation_input_tokens + u.input_tokens
    hit_rate = u.cache_read_input_tokens / total if total else 0.0
    metrics.histogram("llm.cache_hit_rate", hit_rate)
    if total > 2048 and u.cache_read_input_tokens == 0 and u.cache_creation_input_tokens == 0:
        log.warning("prompt not cached: below the minimum, or no breakpoint set")
```

In a healthy long-running loop the hit rate climbs past 90% after the first few turns. Alert when the hit rate falls: it almost always means a code change broke the prefix.

## What silently breaks caches

These are the usual culprits, roughly in order of how often they cause misses:

- **A timestamp or request ID in the system prompt.** Move it into the latest user message, or round it to the day.
- **Non-deterministic tool order**, from iterating a set or a dict built from an unordered source. Sort tools by name.
- **Per-user data near the top**: user name, plan tier, locale. Put it after the stable instructions, at the end of the system prompt or in the first user turn.
- **Retrieved documents placed before the instructions.** Retrieval changes on every query, so put it last.
- **Toggling settings mid-conversation.** On Claude, switching `tool_choice` or adding images invalidates the messages, and changing thinking or effort settings can invalidate more, depending on the model.
- **Rewriting history**, for example by trimming old tool results in place. That is sometimes worth it (context editing and compaction keep long runs inside the window), but do it in large, infrequent steps, because each edit forces a re-write from that point on.

## OpenAI and Gemini differ in the details

The principle is the same everywhere, but the controls are not:

| | Claude | OpenAI (GPT-5.6+) | Gemini 4 |
|---|---|---|---|
| How it is enabled | Explicit `cache_control` breakpoints (an automatic mode is also available) | Automatic, explicit breakpoints optional | Implicit only |
| Minimum length | 512 tokens on 5.x | 1,024 tokens | 4,096 tokens |
| Lifetime | 5 min (default) or 1 h | `"30m"` (default) or `"12h"` | Best-effort, up to 24 h |
| Where hits show up | `usage.cache_read_input_tokens` | `usage.input_tokens_details.cached_tokens` | `usage_metadata.cached_content_token_count` |

Two practical consequences:

- **Short system prompts don't cache on Gemini.** If yours is below 4,096 tokens, the cached part of each turn starts only once the conversation history is long enough.
- **On OpenAI, routing matters.** For models before GPT-5.6, OpenAI recommends a stable `prompt_cache_key` so related requests land on the same cache. From GPT-5.6, routing is automatic and the key is mainly for keeping accounting separate per customer.

## Design checklist

1. Tools sorted, and identical across every request in a session.
2. System prompt fully static; dynamic context goes after it.
3. A 1-hour breakpoint on the system prompt (Claude), a moving breakpoint on the newest message.
4. Retrieval and tool results appended, never inserted earlier.
5. A cache hit-rate metric with an alert.
6. Compaction done rarely and in big steps, not continuously.

Caching is the cheapest optimisation an agent team can make: no model change, no quality trade-off, often half the bill. Most of the work is discipline about prompt order, which is also what makes prompts easier to read and debug.
