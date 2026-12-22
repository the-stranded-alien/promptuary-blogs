---
title: "Designing tools for LLM agents: fewer tools, high-signal outputs and errors the model can fix"
dek: "An agent is only as good as its tools. Wrapping an API endpoint as-is gave a 68,438-token tool result for a question a search tool answered in 334. Here is how to design tool surfaces, outputs and errors for a model that reads every byte."
date: 2026-05-18
topic: agents
tags: [agents, tool-use, mcp, api-design, context-engineering]
takeaways:
  - "Design tools around tasks, not endpoints: a search tool that returns matches beats a list tool that makes the model scan everything in context."
  - "Every token a tool returns is context the model must read: return the fields needed for the next step, readable names, and an option for more detail."
  - "Report failures as tool results the model can act on (isError: true with a fix), and treat tool descriptions as prompts that deserve evals."
sources:
  - title: "Writing effective tools for agents — with agents"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/writing-tools-for-agents
  - title: "Define tools"
    publisher: Claude API docs
    url: https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools
  - title: "Tools (MCP specification 2025-11-25)"
    publisher: Model Context Protocol
    url: https://modelcontextprotocol.io/specification/2025-11-25/server/tools
---

When you build an agent, the model is the part you don't control. What you do control is its **tools**: their names, descriptions, inputs, outputs and errors. Those are the agent's whole interface with the world, and they're read by a reader with unusual needs. It reads every byte you return, pays for every byte in context, and decides what to do next based on wording.

Anthropic's engineering write-up on tools puts the first lesson bluntly: "More tools don't always lead to better outcomes." Here's what that looks like in practice.

## Measure what a tool returns

A CRM with 500 contacts. The user asks for Radia Perlman's email address. Two tool designs:

1. **Wrap the endpoint:** `list_contacts()` returns every contact as JSON, and the model finds the match itself.
2. **Design for the task:** `search_contacts(query)` returns only matches.

Token counts (measured with an OpenAI tokenizer, `o200k_base`: Claude's tokenizer differs, but the ratios are what matter):

| Tool output | Tokens |
|---|---|
| `list_contacts`: all 500 records, JSON | **68,438** |
| `search_contacts`: 9 matches, detailed JSON | 1,378 |
| `search_contacts`: 9 matches, concise text | **334** |

The list tool spends about 200 times more context to answer the same question, and leaves the model to find one record in 68,000 tokens of near-identical JSON. The same write-up uses exactly this example: a `search_contacts` tool works better than `list_contacts`. Design tools around tasks the agent actually does, and consolidate chains of calls the agent would otherwise make step by step, such as a `schedule_event` that finds availability *and* books.

The Claude docs say the same about outputs: "Design tool responses to return only high-signal information", with only the fields needed for the next step. Bloated responses waste context and make it harder to find what matters.

## Output design

**Concise by default, detailed on request.** A `response_format` parameter (`"concise"` or `"detailed"`) lets the model ask for more only when it needs it. In the table above, that's the difference between 334 and 1,378 tokens for the same matches.

```text
Radia Perlman <user137@example.com> (contact_id: 4f1c…)
```

**Readable names, plus the identifier the next call needs.** A UUID cost 25 tokens and means nothing to the model, while "Radia Perlman" cost 4 and carries meaning. Anthropic's write-up recommends favouring natural-language names over opaque IDs. When a later tool needs an ID, include it, labelled. The Claude docs recommend stable semantic identifiers (slugs or UUIDs) rather than opaque internal references.

**Paginate, filter and truncate with defaults.** Big results should come back in pages with a clear way to get more, not all at once. The write-up notes that Claude Code limits tool responses to 25,000 tokens by default. If you truncate, *say so* in the result ("showing 20 of 412; narrow the query or request page 2"), so the model knows what it hasn't seen.

## Errors the model can fix

Compare two error results for a misspelled name:

```text
Error 400
```

```text
No contact matches 'Radia Perlmann'. Did you mean 'Radia Perlman' (1 match)?
Search is exact on full name; try a partial name like 'Perlman'.
```

The first costs 3 tokens and gives the model nothing to do but guess. The second costs 39 and tells it exactly how to recover. The MCP specification makes this distinction formal:

- **Protocol errors** (JSON-RPC errors) are for unknown tools and malformed requests.
- **Tool execution errors** (API failures, invalid input, business-rule violations) go *in the result* with `isError: true`. The spec says these contain "actionable feedback that language models can use to self-correct", and clients SHOULD pass them to the model.

In the Claude Messages API, the equivalent is a `tool_result` block with `is_error: true`. Either way, write the message for the model: what was wrong, what's valid, what to try next.

## Descriptions are prompts

The Claude docs call detailed descriptions "by far the most important factor in tool performance" and suggest at least 3–4 sentences: what the tool does, when to use it and when not to, what each parameter means, and what it does *not* return. A few more rules from both sources:

- **Unambiguous parameter names:** `user_id`, not `user`.
- **Namespacing** for larger tool sets: `github_list_prs`, `slack_send_message`. With many tools, prefixes prevent the model from confusing similar tools from different services.
- **Fewer, more capable tools.** The Claude docs suggest grouping related operations, for example one tool with an `action` parameter instead of `create_pr`, `review_pr` and `merge_pr`.
- **Examples for tricky inputs.** Claude's `input_examples` field adds schema-validated example calls at roughly 100–200 tokens each.

## Safety belongs in the tool, not the prompt

- **Validate inputs on the server.** The MCP spec says servers MUST validate all inputs, implement access controls, rate-limit invocations and sanitize outputs.
- **Keep a human in the loop for side effects.** The spec says there SHOULD always be a human who can deny tool invocations, with confirmation prompts for sensitive operations.
- **Don't trust tool metadata from untrusted servers.** Clients MUST treat annotations like `readOnlyHint` as untrusted unless the server is trusted.
- **Make side effects idempotent.** Agents retry. Give every write tool an idempotency key.

## Evaluate tools like any other prompt

Tool design is prompt engineering, so it needs evals. Anthropic's write-up describes building realistic, multi-step tasks, running the agent, reading transcripts to see where it got confused, and keeping held-out tasks to avoid overfitting. Useful metrics: task success, tool calls per task, tokens consumed by tool results, and how often errors led to a successful retry.

## In short

Build fewer tools that match real tasks. Return the smallest output that lets the model take its next step, with readable names, needed IDs, pagination and explicit truncation. Report failures as results with instructions for fixing them, write descriptions like documentation for a new colleague, validate and gate side effects on the server, and measure all of it with evals.
