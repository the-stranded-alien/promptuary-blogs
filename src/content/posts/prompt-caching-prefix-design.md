---
title: "Prompt caching from the inside: how prefix caches work and how to lay out prompts so they hit"
dek: "Every major LLM API and inference server can skip reprocessing a prompt prefix it has seen before. The catch is that the match is exact and from the start. Here is how prefix caches are keyed, a simulation where moving one timestamp changes the hit rate from 0% to 97%, and a checklist for agents and chat apps."
date: 2026-05-04
topic: engineering
tags: [llm, prompt-caching, inference, cost, latency]
takeaways:
  - "Prefix caches key each block of tokens by a hash of everything before it, so a cache hit needs the prompt to be identical from the first token up to that point."
  - "Put stable content first (tools, system prompt, reference documents) and per-request content last; a timestamp at the top of the prompt disables caching completely."
  - "Measure it: read cached-token counts from the API's usage fields, and watch what invalidates the cache (tool changes, system edits, rewriting history)."
sources:
  - title: "Automatic Prefix Caching"
    publisher: vLLM documentation
    url: https://docs.vllm.ai/en/latest/design/prefix_caching.html
  - title: "Prompt caching"
    publisher: Claude API docs
    url: https://platform.claude.com/docs/en/build-with-claude/prompt-caching
  - title: "Prompt caching"
    publisher: OpenAI API docs
    url: https://developers.openai.com/api/docs/guides/prompt-caching
---

Agents and chat apps send the same thing over and over: the same tool definitions, the same system prompt and an ever-growing conversation, with a few new tokens on the end each turn. Processing all of that again every request is the largest avoidable cost in most LLM applications. **Prompt caching** avoids it by keeping the model's attention state (the KV cache) for a prefix and reusing it when a later request starts the same way.

All the major APIs offer it, and self-hosted servers such as vLLM do it automatically. How well it works depends almost entirely on how you build your prompts.

## How a prefix cache is keyed

vLLM's design doc describes the mechanism clearly. The prompt is split into fixed-size **blocks** of tokens. Each block's cache key is a hash of:

- the **parent block's** key,
- the **tokens in this block**, and
- extra keys such as a LoRA adapter ID, hashes of images, or a per-tenant cache salt.

Because each key includes the parent's key, a block's identity covers *its entire prefix*, not just its own tokens. Two requests share cached block N only if blocks 1 to N are identical. Only full blocks are cached, and unused blocks are evicted least-recently-used first.

The hosted APIs behave the same way from the outside:

- The Claude docs say cache hits require "100% identical prefixes", built in the order tools → system → messages. A change at any level invalidates that level and everything after it.
- OpenAI's docs say a hit requires the entire rendered prefix to match, and recommend putting stable content first and variable content last.

## One timestamp, two outcomes

To see how much layout matters, I simulated a vLLM-style block cache (16-token blocks, SHA-256 chained keys) with five users each having a 20-turn conversation. Every request has a 1,500-token system prompt, 2,500 tokens of tool definitions, the growing history, and two per-request values: the current time and the user ID.

```python
class PrefixCache:
    def __init__(self): self.blocks = set()
    def run(self, tokens):
        parent, hit, keys = b'', 0, []
        for i in range(0, len(tokens) - len(tokens) % BLOCK, BLOCK):
            key = hashlib.sha256(parent + ' '.join(tokens[i:i+BLOCK]).encode()).digest()
            if key in self.blocks and len(keys) == hit: hit += 1
            keys.append(key); parent = key
        self.blocks.update(keys)
        return hit * BLOCK, len(tokens)
```

Only the position of the time and user ID changes between the two layouts:

```text
dynamic first:  0.0% of prompt tokens served from cache, input cost 1.25x of no caching
stable first : 96.8% of prompt tokens served from cache, input cost 0.14x of no caching
```

The cost line assumes Anthropic-style pricing for a 5-minute cache (writes at 1.25× the base input price, reads at 0.1×) and a cache breakpoint at the end of every prompt. With the timestamp first, every request is a new prefix, so you pay the write premium and never read anything back. That's *worse* than not caching. With the same content stable-first, the system prompt and tools are shared across all users, and each conversation reuses its own history every turn.

## A layout that caches well

From top to bottom:

1. **Tool definitions.** Fixed per deployment. Changing them invalidates everything after them.
2. **System prompt.** Fixed instructions. No dates, user names or request IDs.
3. **Large shared reference material**, such as documentation, a codebase summary or few-shot examples, in a fixed order.
4. **Conversation history**, append-only.
5. **Per-request context** at the end: current time, retrieved snippets for this turn, user metadata.

And some habits:

- **Never rewrite history in place.** Summarising or trimming old turns changes the prefix from that point on, so do it rarely and deliberately: one big cache miss instead of a small one every turn.
- **Serialise deterministically.** JSON with unordered keys, tool lists built from a set, or whitespace that varies between requests all break the match while looking identical to a human.
- **Keep tool lists stable.** Loading different tools per request moves everything after the tools into a new prefix. If tools must vary, append new ones at the end rather than reordering.
- **Mind the minimums and lifetimes.** Each provider has a minimum cacheable length and an expiry. The Claude docs list a default 5-minute lifetime, refreshed on each hit, with an optional 1-hour TTL. OpenAI describes in-memory retention of typically 5–10 minutes of inactivity and an extended option. A cache that expires between a user's turns helps less than you'd think.

## Provider specifics that change the design

- **Explicit vs automatic.** OpenAI caches automatically. Claude caches at `cache_control` breakpoints (up to 4), or automatically with one top-level `cache_control` field. On a hit, it walks back up to 20 blocks from a breakpoint looking for an earlier write. A breakpoint on a block that changes every request never hits, so place it on the last block that stays identical.
- **Routing.** A cache lives on particular machines. OpenAI routes on a hash of the start of the prompt and, for older models, offers `prompt_cache_key` to keep related requests together. For self-hosted fleets, route by prefix (or by session) so a conversation keeps landing where its cache is.
- **What invalidates it.** The Claude docs list, among others: tool definition changes invalidate everything; system prompt changes invalidate the system and message caches; changing `tool_choice`, images or thinking settings invalidates the message cache.

## Measure it

Every API reports cache usage per response. Claude returns `cache_creation_input_tokens` and `cache_read_input_tokens` next to `input_tokens`, and OpenAI reports `usage.input_tokens_details.cached_tokens`. Log the ratio of cached to total input tokens per request type. A sudden drop to near zero almost always means something dynamic crept into the prefix: a date in the system prompt, a reordered tool list, a new field in a serialised object.

## In short

Prefix caches key each block of tokens by everything before it, so caching rewards prompts that are identical from the first token for as long as possible. Put tools, the system prompt and shared documents first, append history, and put anything that changes per request at the end. Then check the cache counters, because one stray timestamp can turn a 97% hit rate into zero.
