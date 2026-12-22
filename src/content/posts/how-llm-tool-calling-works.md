---
title: "How LLM tool calling actually works: schemas, the request loop, tool_choice, parallel calls and errors"
dek: "Tool calling looks like the model running your functions, but the model only ever writes a structured request; your code executes it and sends back the result. This post walks through the protocol as the Claude and OpenAI APIs implement it: how tools are declared, how calls and results are matched by ID, how tool_choice and parallel calls work, how to report errors so the model can recover, and what all of it costs in tokens."
date: 2026-11-25
topic: agents
tags: [tool-calling, function-calling, agents, llm-api, json-schema]
takeaways:
  - "The model never executes anything: you declare tools as name, description and JSON Schema, the model returns a call with an ID and arguments, your code runs it, and you send back a result tagged with the same ID; an agent is this loop repeated until the model stops asking."
  - "tool_choice controls whether a call happens (auto, any or required, a specific tool, or none), and the model may request several calls in one turn; return a result for every call, and turn parallelism off only if your tools can't run concurrently."
  - "Report failures as results (is_error in Claude's API) with instructive messages so the model can correct itself, cap retries, enable strict schema mode, keep the tool set small, and remember definitions are billed as input tokens on every request."
sources:
  - title: "Tool use with Claude"
    publisher: Claude Developer Platform documentation
    url: https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview
  - title: "Handle tool calls"
    publisher: Claude Developer Platform documentation
    url: https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls
  - title: "Function calling"
    publisher: OpenAI API documentation
    url: https://developers.openai.com/api/docs/guides/function-calling
---

"The model called the weather API" is a convenient way to describe tool use, and it's wrong in a way that matters. A language model only produces tokens. What it produces, when tools are involved, is a **structured request** to call a function. Your application decides whether to run it, runs it, and hands the result back. Every agent framework, from a 30-line script to a coding agent, is built on this exchange.

## Step 1: declare tools

You send tool definitions with the request. In both the Claude and OpenAI APIs, a tool is:

- a **name**,
- a **description** of what it does and when to use it,
- a **JSON Schema** for its arguments (`input_schema` in Claude's API, `parameters` in OpenAI's).

```json
{
  "name": "get_weather",
  "description": "Get the current weather for a given location.",
  "input_schema": {
    "type": "object",
    "properties": {
      "location": { "type": "string", "description": "City and state, e.g. San Francisco, CA" }
    },
    "required": ["location"]
  }
}
```

The model reads these like any other part of its prompt. Anthropic's docs explain that Claude decides whether to call a tool based on the request and the tool's **description**. That's why descriptions matter more than anything else in the definition.

## Step 2: the model returns a call

If the model decides a tool is needed, the response says so. In Claude's API, the response has `stop_reason: "tool_use"` and one or more `tool_use` content blocks, each with:

- an **`id`** unique to this call,
- the tool **`name`**,
- an **`input`** object matching the schema.

OpenAI's API returns `function_call` items with a **`call_id`**, the function name, and **`arguments`** as a JSON-encoded string, which you parse.

The response can also include text ("I'll check the weather for you") alongside the call.

## Step 3: your code runs it, and sends the result back

Now your application acts: validate the arguments, check permissions, run the function. Then you continue the conversation with:

1. the model's previous response, **unchanged**, as the assistant turn,
2. a result for **every** call, each referencing its call's ID: a `tool_result` block with `tool_use_id` in Claude's API, a `function_call_output` with `call_id` in OpenAI's,
3. the **same tool definitions** as before.

Claude's API is strict about structure: results must come **immediately** after the assistant message that requested them, and within that user message, `tool_result` blocks must come **before** any text. Missing results produce an error like "tool_use ids were found without tool_result blocks immediately after".

The model then reads the result and either answers or asks for another call.

## The loop is the agent

Repeat step 2 and 3 until the model stops requesting tools:

```python
while True:
    response = call_model(messages, tools)
    messages.append(assistant_turn(response))
    calls = tool_calls(response)
    if not calls:
        break                     # the model produced its answer
    results = [run_tool(c) for c in calls]   # each result tagged with c.id
    messages.append(results_turn(results))
```

That's the core of an agent. Everything else, including planning, memory, approvals and sandboxing, is policy wrapped around this loop. Production loops add a **maximum number of turns**, timeouts, cost limits, and a check on why generation stopped (for example, hitting the output token limit is different from finishing).

## Controlling whether tools are called: tool_choice

By default the model decides. Both APIs let you override that:

| Intent | Claude | OpenAI |
|---|---|---|
| Model decides (default) | `auto` | `auto` |
| Must call some tool | `any` | `required` |
| Must call this tool | `{"type": "tool", "name": ...}` | a named function |
| Must not call tools | `none` | `none` |

Forcing a specific tool is a simple way to get structured output: define a tool whose schema is the shape you want and require it.

OpenAI also supports **`allowed_tools`**, restricting which tools can be called on a turn without changing the full tool list, which its guide notes helps preserve **prompt caching** (since the tool definitions in the prefix stay identical).

Prompting steers the default behavior too. Anthropic's docs suggest instructions like "Use the tools to investigate before responding" to encourage tool use, or "Use your judgment about whether to call a tool or respond directly" to keep it conservative.

## Parallel calls

A model may request **several** calls in one turn, such as the weather in three cities, or reading two files. Your code should:

- run them (concurrently if safe),
- return **all** results together in the next turn, each matched by ID, including failures.

If your tools can't safely run concurrently, or ordering matters, you can limit the model to at most one call per turn: `disable_parallel_tool_use: true` in Claude's `tool_choice`, or `parallel_tool_calls: false` in OpenAI's API.

## Errors: tell the model what went wrong

Tools fail: timeouts, bad inputs, permission denials. Don't hide failures and don't crash the loop. Return a result that says what happened. In Claude's API, that's a `tool_result` with **`is_error: true`**:

```json
{
  "type": "tool_result",
  "tool_use_id": "toolu_01A09q90qw90lq917835lq9",
  "content": "Rate limit exceeded. Retry after 60 seconds.",
  "is_error": true
}
```

Anthropic's guidance: write **instructive** errors, saying what went wrong and what to try next, rather than "failed". The model can then retry with corrected arguments, try another approach, or explain the problem to the user. Because it may retry, **cap retries** in your loop.

The same applies when the model's call is **invalid**, such as a missing required parameter. Return an error result and the model can usually fix it. During development, repeated invalid calls are a sign the tool's description or schema needs work.

### Strict schemas

Both providers offer a **strict** mode (`strict: true` on the tool definition) that makes calls conform to the schema. OpenAI's guide recommends always enabling it, and notes its requirements: `additionalProperties: false` on objects, and every property listed in `required`, with optional fields expressed by allowing `null`. Strict mode guarantees **shape**, not **sense**. Still validate values (IDs exist, amounts are in range, the user may access the resource) before acting.

## What it costs

Tools aren't free context:

- **Definitions are input tokens** on every request: names, descriptions and schemas. OpenAI's guide notes they count against the context window and are billed as input.
- **Calls and results** stay in the conversation, so large results are paid for on every later turn.
- Anthropic's API also adds a small **tool-use system prompt** whenever tools are provided.

Ways to keep it down:

- **Fewer tools per turn.** OpenAI's guide suggests keeping the functions available at the start of a turn small for accuracy, with **fewer than 20** as a soft target. Load specialized tools only when needed (both providers offer tool search features for large tool sets).
- **Concise results.** Return what the model needs, not whole API responses. (This blog's post on designing tools for agents covers this in depth.)
- **Stable definitions** so prompt caching can reuse the prefix.

## Security reminders

- **Results are untrusted input.** Anthropic's docs warn that tool results often carry content from outside your control (web pages, email, uploads), which may contain injected instructions. Keep that content inside tool results, not system prompts.
- **Your code is the enforcement point.** The model only *asks*. Authorization, validation, rate limits and human approval for risky actions belong in the code that runs the tool.

## In short

Tool calling is a protocol, not magic. You declare tools with names, descriptions and JSON Schemas. The model returns calls with IDs and arguments. Your code runs them and sends back results tagged with the same IDs, and an agent repeats that loop until the model answers. Use tool_choice to require, force or forbid calls, handle parallel calls by returning every result, report failures as instructive error results, enable strict schemas but still validate, keep the tool set small, and enforce security in your code, since the model only ever makes requests.
