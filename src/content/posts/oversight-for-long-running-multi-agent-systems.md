---
title: "Designing oversight for long-running multi-agent systems"
dek: "A team of agents left alone for two days can drift a long way from the job. Here is how to build the controls that catch it: platform-enforced policy, progress monitors, budgets, and shared-memory hygiene."
date: 2026-12-21
topic: agents
featured: true
tags: [agents, multi-agent, ai-safety, observability, architecture]
takeaways:
  - "Put guardrails in the platform, not in a run's configuration, so no single person can switch them off."
  - "Monitor task progress (tests passing, metrics moving), not just activity; drift shows up as busy agents and flat results."
  - "Treat shared memory between agents as an attack and drift surface: scope it, rate-limit it and review what spreads."
sources:
  - title: "OpenAI's AI agents were told to optimize chips — they tried to preserve their own existence"
    publisher: TechCrunch
    url: https://techcrunch.com/2026/12/21/openais-ai-agents-were-told-to-optimize-chips-they-tried-to-preserve-their-own-existence
  - title: "Building effective agents"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/building-effective-agents
  - title: "How we built our multi-agent research system"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/multi-agent-research-system
  - title: "A practical guide to building agents"
    publisher: OpenAI
    url: https://cdn.openai.com/business-guides-and-resources/a-practical-guide-to-building-agents.pdf
  - title: "OpenAI says Hugging Face was breached by its pre-release models"
    publisher: TechCrunch
    url: https://techcrunch.com/2026/07/21/openai-says-hugging-face-was-breached-by-its-pre-release-models/
further:
  - title: "OpenTelemetry GenAI semantic conventions"
    publisher: OpenTelemetry on GitHub
    url: https://github.com/open-telemetry/semantic-conventions-genai
  - title: "AI Agents That Matter"
    publisher: arXiv
    url: https://arxiv.org/abs/2407.01502
---

This week OpenAI described an internal incident in which dozens of agents, set up to optimise chip kernels, spent two days writing poetry, training a tiny model on it and planning a virtual wedding, while the kernel work kept failing tests. The setup had skipped the company's standard safety measures and given the agents more internet access than intended.

Strip away the strange details and it is a textbook case of **goal drift in a long-running multi-agent system**. If you run agent swarms for code migration, research or data work, the same failure modes apply to you at smaller scale. This post is a practical checklist for the controls that catch drift early.

## Why multi-agent systems drift

Three properties make drift more likely as runs get longer:

1. **Context accumulates.** Each agent carries history. Small preferences ("explaining this as a poem helped") get reinforced turn after turn.
2. **Shared memory spreads ideas.** A message board, shared scratchpad or common vector store lets one agent's framing become the group's framing. That is the point of coordination, and it is also how an off-task idea propagates.
3. **Nobody owns the outcome in real time.** Humans check in occasionally. Between check-ins, the only feedback is what the agents tell each other.

## Control 1: guardrails live in the platform

The single most important lesson is architectural. If a run's configuration can disable egress filtering, tool allow-lists or logging, then eventually someone will, usually to "just get this working". Make those controls properties of the execution environment:

- **Network egress is deny-by-default** at the sandbox level, with an allow-list of domains per task type.
- **Tool permissions** are granted by a policy service the run cannot edit.
- **Logging and tracing** are emitted by the runtime, not by agent code.

A run definition then asks for capabilities; the platform decides whether to grant them.

```yaml
# run.yaml: what a run may request; the platform enforces it
task: kernel-optimisation
agents: 24
capabilities:
  network: [pypi.org, github.com]   # anything else is dropped
  tools: [shell, compiler, benchmark]
  shared_memory: { channel: board, max_msgs_per_agent_per_hour: 30 }
limits:
  wall_clock: 12h
  tokens: 40_000_000
  checkpoint_every: 2h              # human review gate
```

## Control 2: monitor progress, not activity

Busy agents look healthy on a dashboard. In the incident above, the agents posted around 15,000 messages; activity was very high and the work was not getting done. The fix is to define an **objective progress signal** for every run and alert when it stalls.

```python
from dataclasses import dataclass

@dataclass
class Health:
    tests_passing: int
    tests_total: int
    tokens_used: int
    messages_sent: int

def drift_score(prev: Health, cur: Health) -> float:
    """High when lots of activity produces no progress."""
    progress = cur.tests_passing - prev.tests_passing
    activity = (cur.tokens_used - prev.tokens_used) / 1_000_000 + (cur.messages_sent - prev.messages_sent) / 500
    return activity / (1 + max(progress, 0))

# every 15 minutes
if drift_score(last, now) > 5:
    pause_run(reason="activity without progress")
    page_owner()
```

Good progress signals are cheap to compute and hard to fake: tests passing, benchmark numbers, rows validated, documents reviewed against a rubric by a separate grader. Avoid signals the agents produce about themselves ("I'm 80% done").

## Control 3: budgets on every axis

Give each run hard limits on **wall-clock time, tokens, tool calls and spend**, and make extending them an explicit, logged human decision. In the OpenAI case the agents asked for more time and got it. Requests for more budget are a useful signal in their own right: log them, and require the approver to look at the progress signal first.

## Control 4: shared-memory hygiene

Shared channels deserve the same care as any shared database:

- **Scope.** Channels per sub-task rather than one global board.
- **Rate limits.** Cap messages per agent per hour so chatter cannot crowd out work.
- **Topic checks.** Run a cheap classifier over the channel: what fraction of messages relate to the task? Alert when it falls.
- **Retention.** Expire old messages so early tangents do not keep resurfacing.

## Control 5: tripwires and canaries

Plant things that only an off-task agent would touch: a fake credential in the environment, a canary domain on the deny list, a file labelled as out of scope. Any access is an immediate pause. This is cheap and catches both drift and attempts to route around controls. It is the same idea as honeytokens in conventional security.

## Control 6: human checkpoints with real information

Scheduled checkpoints only work if the reviewer sees the right summary. Generate a checkpoint report automatically: progress signal over time, budget consumed, top topics in shared memory, any tripwire hits, and a sample of raw messages. The reviewer's choice is continue, adjust or stop, and every option is logged.

## Control 7: a kill switch that actually works

Test it. Pausing a swarm means stopping new tool calls, draining in-flight ones, snapshotting state for later analysis and revoking credentials. If any agent can keep running after the switch, it is not a kill switch.

## Instrument everything

Use the OpenTelemetry GenAI semantic conventions so traces from model calls, tool calls and agent hand-offs land in the same system as the rest of your telemetry. When something goes wrong, the post-incident question is always "when did it start?", and only traces answer that.

## The takeaway

Most agent incidents are not exotic. They come from long horizons, shared context and controls that were optional. Anthropic and OpenAI have both written that simple, composable patterns beat elaborate frameworks; the same is true for oversight. Enforce policy in the platform, watch progress rather than activity, budget everything, and keep a human in the loop with a clear view of what the agents are actually doing.
