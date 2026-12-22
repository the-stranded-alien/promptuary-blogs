---
title: "Durable execution for long-running agents and workflows: event history, replay and idempotent activities"
dek: "An agent that runs for an hour, calls twenty tools and waits for a human approval will crash at some point. Durable execution engines such as Temporal make that survivable by recording every step and replaying the code to rebuild state. This post explains how it works, the determinism rule it imposes, and how to structure agent loops on top of it."
date: 2026-04-01
topic: agents
tags: [durable-execution, temporal, agents, workflows, reliability]
takeaways:
  - "A durable workflow's state is its event history: after a crash, the engine re-runs the code from the start and feeds back recorded results, so execution resumes where it stopped."
  - "Workflow code must be deterministic; anything that touches the outside world (LLM calls, tool calls, time, randomness) goes into activities or replay-safe APIs."
  - "Activities are retried automatically with exponential backoff, so they must be idempotent and have a Start-To-Close timeout; model each LLM call and tool call as its own activity."
sources:
  - title: "Temporal Workflow"
    publisher: Temporal documentation
    url: https://docs.temporal.io/workflows
  - title: "Temporal Activities"
    publisher: Temporal documentation
    url: https://docs.temporal.io/activities
  - title: "Retry Policies"
    publisher: Temporal documentation
    url: https://docs.temporal.io/encyclopedia/retry-policies
further:
  - title: "Detecting Activity failures (timeouts and heartbeats)"
    publisher: Temporal documentation
    url: https://docs.temporal.io/encyclopedia/detecting-activity-failures
---

Here is how most agent loops are written:

```python
while not done:
    reply = llm.call(messages)
    for call in reply.tool_calls:
        messages.append(run_tool(call))
```

It works in a demo. In production the process gets redeployed mid-task, a pod is evicted, an API times out on step 14 of 20, or the agent needs a human to approve something and the human answers tomorrow. All the state lives in a Python list in one process's memory, so any of these means starting over: paying for the same LLM calls again and, worse, **repeating side effects** like sending the same email twice.

**Durable execution** is a programming model that makes this code survive failures without you hand-writing checkpoints. Temporal is the best-known engine, and the concepts carry over to others.

## Event history and replay

A Temporal **workflow** is ordinary code. What makes it durable is that the engine records every significant step (an activity scheduled, an activity completed with a result, a timer fired, a signal received) in an **event history**. The docs call it "the source of truth for everything that happens in the Workflow."

When a worker crashes and another picks the workflow up, Temporal doesn't restore a memory snapshot. It "starts the Workflow code from the beginning" and **replays** the history. Each time the code reaches an activity that already completed, the engine returns the **recorded result** instead of running it again. The code fast-forwards through the past and continues live from the first step that hasn't happened yet.

Because nothing has to stay in memory, a workflow can wait for hours or days (for a timer or a human signal) and, as the docs put it, keep running "for years, even if the underlying infrastructure fails."

## The rule: workflow code must be deterministic

Replay only works if the code makes **the same decisions given the same history**. If the workflow calls `random()` or reads the clock directly, replay can take a different branch than the original run, and the history no longer matches.

So workflow code:

- **must not** do I/O directly: no HTTP calls, database queries, file reads or LLM calls,
- **must** get time and randomness from the engine's replay-safe APIs,
- **must** treat everything nondeterministic as an **activity** whose result is recorded.

This is the main mental shift. The workflow is the *orchestration*: the decisions and the order of steps. Activities do *everything else*.

## Activities: where side effects live

An **activity** is a normal function that does one well-defined thing: call a model, run a tool, write to a database. Temporal records its result once it completes. If it fails, it's **retried automatically** using its retry policy. The defaults for activities are exponential backoff with a coefficient of 2.0, a first retry after one second, waits capped at 100 seconds, and **unlimited attempts**. Workflows themselves don't retry by default. The guidance is to retry activities, not whole workflows.

Two consequences:

1. **Activities must be idempotent.** The docs recommend it "so retries can be processed without duplicate side effects." A retry after a timeout might repeat work that actually succeeded. Use idempotency keys for payments and emails, upserts rather than inserts, and check-before-act for external systems.
2. **Set timeouts.** Temporal recommends always setting a **Start-To-Close** timeout, the maximum time for one attempt, because the server can't otherwise detect a worker that crashed mid-activity. For long activities, add **heartbeats**: the activity reports progress, and the last heartbeat's details are available to the next attempt so it can resume rather than restart.

Mark errors that a retry can't fix (invalid input, a 400 from an API) as **non-retryable**, or the default policy will retry them forever.

## An agent loop, made durable

```python
@workflow.defn
class ResearchAgent:
    def __init__(self) -> None:
        self.approved: bool | None = None

    @workflow.signal
    def approve(self, ok: bool) -> None:
        self.approved = ok

    @workflow.run
    async def run(self, task: str) -> str:
        messages = [{"role": "user", "content": task}]
        for _ in range(30):                                   # hard step budget
            reply = await workflow.execute_activity(
                call_model, messages,
                start_to_close_timeout=timedelta(minutes=2))
            messages.append(reply.message)
            if not reply.tool_calls:
                return reply.text
            for call in reply.tool_calls:
                if call.name in RISKY_TOOLS:                  # human in the loop
                    self.approved = None
                    await workflow.wait_condition(lambda: self.approved is not None)
                    if not self.approved:
                        messages.append(tool_result(call, "Denied by reviewer"))
                        continue
                result = await workflow.execute_activity(
                    run_tool, call,
                    start_to_close_timeout=timedelta(minutes=5))
                messages.append(tool_result(call, result))
        return "Stopped: step budget exhausted"
```

What this buys you:

- **Each model call and tool call is an activity**, so its result is recorded. A crash after step 14 resumes at step 15 without re-paying for 14 model calls or re-running 14 tools.
- **Waiting for a human costs nothing.** The workflow waits on a signal for as long as it takes, with no process holding memory.
- **Retries are handled once, in one place**, with backoff, instead of scattered `try/except` blocks.
- **The history is an audit log**: every prompt, response and tool result in order, which is valuable for debugging and evaluation.

## Things to watch

- **History size.** Long conversations make big histories. Keep large payloads (documents, images) in object storage and pass references. Use the engine's mechanism for starting a fresh run with carried-over state when a workflow runs very long.
- **Versioning.** Changing workflow code while executions are in flight can break replay, since old histories no longer match new code. Use the engine's versioning features, or let old executions finish on old workers.
- **LLM output isn't deterministic, and doesn't need to be.** It's an activity result, recorded once and replayed exactly. Never call the model from workflow code.
- **Idempotent tools.** Durable execution guarantees an activity's result is recorded once it completes, but the activity itself may run more than once. Tools with side effects need idempotency keys.

## In short

Durable execution keeps a workflow's state as an event history and rebuilds it by replaying deterministic code, reusing recorded results of completed steps. For agents, that means each model call and tool call becomes an idempotent activity with timeouts and automatic retries, the orchestration loop becomes crash-proof workflow code, and waiting for a human costs nothing. The price is discipline: no I/O, clocks or randomness in workflow code, and careful versioning when the code changes.
