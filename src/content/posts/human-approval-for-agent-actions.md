---
title: "Human approval for agent actions: what to gate, how to pause and resume, and how to keep approvals meaningful"
dek: "'Add a human in the loop' is the standard answer to agents that can do damage, but a confirm button on every call trains people to click yes. This post covers deciding which actions need approval, the pause-and-resume mechanics agent frameworks use (interrupts, serialized run state, checkpoints), securing the approval itself, and designing prompts that a busy reviewer can actually judge."
date: 2026-11-04
topic: agents
tags: [agents, human-in-the-loop, security, approvals, agent-design]
takeaways:
  - "OWASP lists excessive functionality, permissions and autonomy as the causes of excessive agency; human approval is the control for high-impact actions, alongside least-privilege tools and authorization enforced downstream, not by the model."
  - "Gate by consequence, not by tool: decide per call from the arguments (amount, recipient, scope), approve reads freely, and reserve prompts for irreversible, external or costly actions so reviewers aren't trained to click yes."
  - "Approval is a pause in a stateful run: frameworks persist the run (OpenAI Agents SDK RunState, LangGraph checkpoints), so authenticate the reviewer server-side, validate decisions against server-held pending items, prevent double resumes, and make side effects idempotent."
sources:
  - title: "LLM06:2025 Excessive Agency"
    publisher: OWASP GenAI Security Project
    url: https://genai.owasp.org/llmrisk/llm062025-excessive-agency/
  - title: "Human-in-the-loop"
    publisher: OpenAI Agents SDK documentation
    url: https://openai.github.io/openai-agents-python/human_in_the_loop/
  - title: "Interrupts"
    publisher: LangGraph documentation
    url: https://docs.langchain.com/oss/python/langgraph/interrupts
---

Every agent that can act, sending email, moving money, deleting files, merging code, eventually raises the question: should a person check this first? "Add a human in the loop" is the usual answer, and done well it's one of the most effective controls available. Done badly it's a dialog box people dismiss reflexively, which adds friction and no safety.

## Why approval matters

OWASP's Top 10 for LLM applications calls the risk **excessive agency**: the vulnerability that lets damaging actions happen when a model produces unexpected, ambiguous or manipulated output, whether from hallucination, a confusing prompt or a prompt injection. It names three root causes:

- **Excessive functionality:** tools that can do more than the task needs.
- **Excessive permissions:** tools acting with more access than needed.
- **Excessive autonomy:** high-impact actions taken without independent verification.

Human approval addresses the third. OWASP's mitigation: use human-in-the-loop control to require a person to approve **high-impact actions** before they're taken. But it sits alongside the others, and doesn't replace them:

- **Minimize tools** to what the task needs.
- **Act in the user's security context**, with the user's own (minimal) permissions.
- **Complete mediation:** enforce authorization in **downstream systems**, rather than relying on the model to decide what's allowed.

An approval step on top of an over-privileged tool is the weakest version of this design. Approval works best as the last check on an action that's already narrowly scoped.

## What to gate

The goal is to put human attention where it matters. A useful rule: **gate by consequence, not by tool.**

**Usually no approval needed:**
- Reads within the user's own data
- Drafts and previews that change nothing
- Actions confined to a sandbox or scratch area
- Easily reversible actions inside the user's own workspace

**Approval worth requiring:**
- **Irreversible** actions: deleting data, sending messages, publishing, payments
- Actions **leaving the trust boundary**: email to external recipients, posting to public channels, calling third-party APIs with user data
- **Costly or large-scale** actions: bulk operations, spending above a threshold, provisioning infrastructure
- **Permission changes**: sharing, granting access, changing settings
- Any call that would combine **private data access, untrusted input and an outbound channel** in one session (see this blog's post on the lethal trifecta)

Decide **per call, from the arguments**, not per tool. "Send email" to the user's own address is different from sending to 500 external recipients. "Transfer" of $5 is not a transfer of $5,000. The OpenAI Agents SDK supports this directly: a tool's `needs_approval` can be `True` or a **function** that sees the parsed arguments and decides for each call.

Too many prompts is a failure mode of its own. If every action needs a click, reviewers stop reading. Fewer, more meaningful approvals get real attention.

## Mechanics: approval is a pause

An agent waiting for approval is a **paused, stateful run**. The person may answer in two seconds or two days, and the process that started the run may be long gone. Frameworks handle this by persisting state.

### OpenAI Agents SDK

- A tool marked `needs_approval` stops the run, and the result's `interruptions` list holds `ToolApprovalItem` entries with the tool name and arguments.
- You convert the result to a `RunState`, call `state.approve(...)` or `state.reject(...)` for each item, optionally making the decision sticky for future calls to the same tool, and resume with `Runner.run(agent, state)`.
- For long waits, `state.to_json()` serializes the run so you can store it, and `RunState.from_json(...)` restores it later.

### LangGraph

- Calling `interrupt()` inside a node **suspends** it and saves state through a **checkpointer**, keyed by a `thread_id`.
- You resume by invoking the graph with `Command(resume=value)` on the same thread, and `value` becomes the return value of `interrupt()`. Common patterns include approve or reject, edit the proposed state, and review tool calls.
- One rule matters a lot: on resume, the node **restarts from the beginning**, so any code before `interrupt()` runs again. The docs state it plainly: side effects called before an interrupt must be **idempotent**.

Whatever the framework, the same design applies: **durable state** (a database, not memory), a **stable run ID**, and **resumable, idempotent steps**.

## Securing the approval itself

An approval is an authorization decision, so treat its endpoint like one. The OpenAI SDK documentation's guidance for long-running approvals is a good checklist for any framework:

- **Keep run state server-side** and only deserialize snapshots from trusted storage. The serialized state isn't authenticated, so never accept it from the client.
- **Authenticate and authorize the reviewer on the server.** Don't trust a reviewer identity in the request body.
- **Validate decisions against the server's own pending items.** The client says "approve item X", and the server checks X is actually pending for that run.
- **Prevent double resumes**, so the same snapshot can't be resumed twice.
- **Use idempotency keys** for tools with external side effects. Approval doesn't guarantee exactly-once execution, and a crash between approval and completion can retry the action.
- **Version the stored state**, so a pending task can still be restored by matching code after a deploy.

Two more from general practice:

- **Bind the approval to the exact action.** Approve "send this email, with this body, to these recipients", and re-prompt if the agent changes anything afterwards. An approval for one action must not cover a modified one.
- **Log decisions** with reviewer, time, the action as shown and the outcome.

## Designing a prompt a reviewer can judge

A reviewer can only catch what the approval shows them. Good approval requests:

- **Show the concrete action**, not the model's description of it: the real recipients, the real amount, the diff, the command. A summary written by the model can be wrong or, under prompt injection, deliberately misleading.
- **Highlight what's unusual**: a new external domain, an amount above the user's normal range, data from an untrusted source flowing to an outbound tool.
- **Say what happens if they approve**, including whether it can be undone.
- **Offer edit, not just yes or no.** Letting the reviewer correct the recipient or amount often beats rejecting and re-running.
- **Make reject safe.** The agent should handle rejection gracefully: stop, ask, or try a different approach, rather than retrying the same action.
- **Batch related actions** into one review when they belong together, instead of a stream of prompts.

## In short

Human approval is the control for excessive autonomy, but it works only alongside minimal tools, user-scoped permissions and authorization enforced downstream. Gate by consequence and decide per call from the arguments, so reviewers see few, meaningful prompts. Treat each approval as a pause in a durable, resumable run, as the OpenAI Agents SDK's RunState and LangGraph's interrupts do. Secure it like any authorization endpoint: server-held state, server-side reviewer checks, validation against pending items, no double resumes, idempotent side effects. And show reviewers the real action, not the model's summary of it.
