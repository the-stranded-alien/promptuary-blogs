---
title: "Tracing LLM agents with OpenTelemetry's GenAI conventions: spans, tokens and what not to record"
dek: "When an agent takes 40 seconds and costs a dollar, you want to know which model call and which tool did it. OpenTelemetry's GenAI semantic conventions give every agent step a standard span with standard attributes. Here is the span tree, the attributes that matter, a runnable example, and the privacy defaults to keep."
date: 2026-08-10
topic: agents
tags: [observability, opentelemetry, agents, llm, tracing]
takeaways:
  - "Model each agent run as an invoke_agent span with a child CLIENT span per model call and an INTERNAL execute_tool span per tool call; any OpenTelemetry backend can then show where time and tokens went."
  - "Record model, finish reasons and token usage (including cache reads) on every model-call span, and use the token metrics rather than summing spans, because metrics aren't sampled."
  - "Prompts and outputs are sensitive and large: the conventions say instrumentations shouldn't capture them by default; if you need them in production, store them externally with separate access control."
sources:
  - title: "Semantic conventions for generative AI client inference"
    publisher: OpenTelemetry (semantic-conventions-genai)
    url: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/client-inference.md
  - title: "Semantic conventions for generative AI agent invocations"
    publisher: OpenTelemetry (semantic-conventions-genai)
    url: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/invoke-agent.md
  - title: "Semantic conventions for tool execution"
    publisher: OpenTelemetry (semantic-conventions-genai)
    url: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/execute-tool.md
  - title: "Semantic conventions for Generative AI systems (overview)"
    publisher: OpenTelemetry (semantic-conventions-genai)
    url: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/README.md
---

An agent run is a small distributed system. One user request becomes several model calls, a handful of tool calls, maybe a sub-agent, and sometimes a retry loop that quietly burns tokens. When a run is slow or expensive, logs that say "called model" don't tell you which step to fix.

**OpenTelemetry** already solves this for microservices with traces: a tree of timed spans with attributes. Its **GenAI semantic conventions** (now maintained in their own `semantic-conventions-genai` repository, status *Development*) define standard span names, kinds and attributes for model calls, tool calls and agents. Instrument to the conventions and any OTel backend can show and aggregate your agent's behaviour, whichever framework or provider you use.

## The span tree

Three operations cover most agents:

| Operation | Span name | Kind | What it covers |
|---|---|---|---|
| Agent invocation | `invoke_agent {gen_ai.agent.name}` | `INTERNAL` | One in-process agent, workflow or framework entrypoint run |
| Model call | `{gen_ai.operation.name} {gen_ai.request.model}`, e.g. `chat claude-sonnet-5-5` | `CLIENT` | One logical call to a model API, streaming included |
| Tool call | `execute_tool {gen_ai.tool.name}` | `INTERNAL` | One tool execution |

The kinds tell the story. A model call goes over the network to a provider, so it's `CLIENT`. Tool execution and the agent loop run in your process, so they're `INTERNAL`. A call to a *remote* agent gets its own client-side convention.

## The attributes that matter

On every model-call span:

- `gen_ai.operation.name` (`chat`, `embeddings`, …) and `gen_ai.provider.name` (both required).
- `gen_ai.request.model` and `gen_ai.response.model`. They differ more often than you'd think when aliases resolve to dated versions.
- `gen_ai.response.finish_reasons`: `stop`, `tool_calls`, `length`… A run full of `length` finishes means you're truncating outputs.
- **Token usage**: `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, and when available `gen_ai.usage.cache_read.input_tokens`, `cache_write` and `reasoning.output_tokens`. Cached tokens are counted inside the input total, so the cache-read figure is your cache hit rate.

On tool spans: `gen_ai.tool.name`, `gen_ai.tool.call.id` (the ID the model supplied, which links the tool span back to the model's request), and `gen_ai.tool.type`. Tool arguments and results exist as attributes, but they're **opt-in**.

## A runnable example

A toy agent (one model call that requests a tool, the tool, a second model call), instrumented with the OpenTelemetry Python SDK and an in-memory exporter so you can see the result:

```python
from opentelemetry import trace
from opentelemetry.trace import SpanKind, Status, StatusCode

tracer = trace.get_tracer("notes-agent")

def chat(turn, model="claude-sonnet-5-5"):
    with tracer.start_as_current_span(f"chat {model}", kind=SpanKind.CLIENT) as s:
        s.set_attributes({"gen_ai.operation.name": "chat", "gen_ai.provider.name": "anthropic",
                          "gen_ai.request.model": model, "gen_ai.request.max_tokens": 1024})
        r = call_model(turn)                    # your real API call
        s.set_attributes({"gen_ai.response.model": model,
                          "gen_ai.response.finish_reasons": [r["finish"]],
                          "gen_ai.usage.input_tokens": r["in"],
                          "gen_ai.usage.output_tokens": r["out"],
                          "gen_ai.usage.cache_read.input_tokens": r["cached"]})
        return r

def execute_tool(name, call_id, fn):
    with tracer.start_as_current_span(f"execute_tool {name}", kind=SpanKind.INTERNAL) as s:
        s.set_attributes({"gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": name,
                          "gen_ai.tool.call.id": call_id, "gen_ai.tool.type": "function"})
        try:
            return fn()
        except Exception as e:
            s.record_exception(e)
            s.set_status(Status(StatusCode.ERROR, type(e).__name__))
            raise

with tracer.start_as_current_span("invoke_agent notes-agent", kind=SpanKind.INTERNAL) as a:
    a.set_attributes({"gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": "notes-agent"})
    r = chat(0)
    execute_tool(*r["tool"], fn=lambda: "deploy.md: run migrations first")
    chat(1)
```

The exported trace:

```text
invoke_agent notes-agent         INTERNAL
  chat claude-sonnet-5-5           CLIENT   in=1850 (cached 1600) out=42 finish=tool_calls
  execute_tool search_notes        INTERNAL
  chat claude-sonnet-5-5           CLIENT   in=1960 (cached 1850) out=18 finish=stop
tokens in this trace: 3810 input, 60 output
```

That's what you want to see in a backend: two model calls, one tool between them, and the fact that almost all input tokens were cache reads. In a real system the spans also carry timing, so a slow tool or a slow first token is obvious.

In practice you rarely write these spans by hand. Instrumentation libraries for popular provider SDKs and agent frameworks emit them, and the convention is what makes their output consistent. Hand-instrument your own tools and agent loop. Let libraries cover the provider calls.

## Metrics for totals, traces for stories

The conventions also define metrics, such as `gen_ai.client.inference.duration`, time to first chunk, time per output chunk, and token usage split into input, output, cache read and cache write. The overview gives one practical rule: to aggregate token usage, use the **metrics** where possible, because they aren't affected by trace sampling. If you sample 10% of traces and sum span attributes, your cost dashboard is wrong by 10×.

Useful views to build:

- Tokens and duration per `gen_ai.agent.name`, per `gen_ai.request.model` and per `gen_ai.tool.name`.
- Cache read share of input tokens, as a health check for prompt layout.
- Count of `length` finish reasons, and error rate per tool.
- Model calls per agent run (the conventions define an `inference_calls` metric for agents): a sudden rise usually means a loop.

## Don't record prompts by default

The conventions are explicit: model instructions, user messages and outputs "are considered sensitive and are often large", and instrumentations **should not capture them by default**, only offer an opt-in. They describe three levels:

1. **Default: don't record content.** Spans carry structure, timing and counts only.
2. **Record content on span attributes** (`gen_ai.system_instructions`, `gen_ai.input.messages`, `gen_ai.output.messages`): suited to pre-production, or where volume is manageable and the storage meets your privacy obligations.
3. **Store content externally and record references on the spans**: the recommended pattern for production, because the content store can have its own access control and retention.

Tool arguments and results follow the same opt-in rule, and there are `_ref` attributes for externally stored copies. Treat this as a design decision, not a default to flip on during an incident. Telemetry pipelines are usually readable by far more people than your user database.

## Practical tips

- **Set `gen_ai.conversation.id`** when you have one, so you can pull every run in a chat session together.
- **Let the span cover retries.** The conventions say the inference span should cover the logical operation as the caller observed it, including automatic retries, until the response is fully received. For streams, it ends when the stream completes, and usage reported after the last chunk still belongs on it.
- **Propagate context across processes.** If tools call your own services, standard OTel propagation joins those service spans to the agent's trace.
- **Expect churn.** The conventions are still in *Development* and attribute names have changed before (for example `gen_ai.system` became `gen_ai.provider.name`). Pin your instrumentation versions and read the changelog when upgrading.

## In short

Trace each agent run as an `invoke_agent` span containing `CLIENT` model-call spans and `INTERNAL` tool spans, with model, finish reasons and token usage on every call. Aggregate cost from metrics, not sampled spans. Leave prompts and outputs out of telemetry unless you've deliberately chosen where they go and who can read them.
