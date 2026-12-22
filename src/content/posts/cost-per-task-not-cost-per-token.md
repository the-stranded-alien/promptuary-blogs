---
title: "Cost per task, not cost per token: how to compare models for agent work"
dek: "A cheaper model that needs three attempts is not cheaper. Here is a simple way to measure what a finished task really costs, including caching, retries and success rate, with a small Python harness."
date: 2026-12-15
topic: ai-models
tags: [llms, evals, cost, agents, prompt-caching]
takeaways:
  - "Expected cost per successful task = average cost per attempt ÷ success rate. Measure both on your own tasks."
  - "Prompt caching changes the ranking: cache reads on current Claude models cost 5% of base input, so long shared prefixes become almost free."
  - "Plot accuracy against cost and keep only models on the Pareto frontier; ignore leaderboards that report accuracy alone."
sources:
  - title: "AI Agents That Matter"
    publisher: arXiv (Kapoor et al.)
    url: https://arxiv.org/abs/2407.01502
  - title: "FrugalGPT: How to Use Large Language Models While Reducing Cost and Improving Performance"
    publisher: arXiv (Chen, Zaharia, Zou)
    url: https://arxiv.org/abs/2305.05176
  - title: "Prompt caching"
    publisher: Claude Docs
    url: https://platform.claude.com/docs/en/build-with-claude/prompt-caching
  - title: "Claude Platform release notes"
    publisher: Claude Docs
    url: https://platform.claude.com/docs/en/release-notes/api
  - title: "Introducing Gemini 4 Neon"
    publisher: Google
    url: https://blog.google/innovation-and-ai/models-and-research/gemini-models/introducing-gemini-4-neon/
further:
  - title: "RouteLLM: Learning to Route LLMs with Preference Data"
    publisher: arXiv
    url: https://arxiv.org/abs/2406.18665
  - title: "SWE-bench"
    publisher: SWE-bench
    url: https://www.swebench.com/
---

December brought another round of model releases with new price tags. Anthropic's Claude Sonnet 5.6 lists at $2 per million input tokens and $10 per million output tokens, Opus 5.6 at $4 and $20; Google's Gemini 4 Neon at $3 and $15. It is tempting to read those numbers as the cost of using each model. For agent work they are only one input, and often not the most important one.

What you actually pay for is a **finished task**: a bug fixed, a ticket triaged, a report written. This post shows how to measure that properly.

## The formula

For a task attempted repeatedly until it succeeds (or you give up), the expected cost per success is:

```text
cost_per_success = mean_cost_per_attempt / success_rate
```

and the cost of one attempt is:

```text
attempt_cost = uncached_input_tokens × input_price
             + cache_write_tokens    × input_price × write_multiplier
             + cache_read_tokens     × input_price × read_multiplier
             + output_tokens         × output_price      # includes thinking tokens
```

Two things fall out of this immediately.

**Success rate dominates.** A model that is half the price per token but succeeds 40 percent of the time instead of 80 percent costs the same per success, and it wastes twice as much wall-clock time and human review.

**Output tokens dominate for reasoning models.** Output is typically five times the price of input, and thinking tokens bill as output. A model that thinks longer can cost more per attempt even with a lower list price. Effort settings matter: Anthropic's notes for Sonnet 5.6 point out that its default effort is `medium`, so set the level you tested explicitly.

## Caching changes the ranking

Agents resend the same long prefix (system prompt, tool definitions, repository context) on every step. Prompt caching charges a premium to write that prefix once and a small fraction to read it afterwards. Per Anthropic's documentation, a five-minute cache write costs 1.25 times base input, a one-hour write 2 times, and reads on Opus 5.6 and Sonnet 5.6 cost 0.05 times base input. On Opus 5.6 that is $0.20 per million cached input tokens instead of $4.

For a 40-step agent run with a 30,000-token prefix, the difference is large:

| | Prefix tokens billed at full price | Approximate prefix cost on Opus 5.6 |
|---|---|---|
| No caching | 40 × 30,000 = 1.2M | $4.80 |
| Cached (1 write + 39 reads) | 30,000 written + 1.17M read | $0.15 + $0.23 ≈ $0.38 |

So a provider's cache pricing, and whether your agent framework actually places cache breakpoints well, can matter more than the headline per-token price.

## A small harness

The measurement is simple enough to write yourself. Run each candidate model on the same set of real tasks, several times, and record usage from the API response.

```python
from dataclasses import dataclass
from statistics import mean

@dataclass
class Price:
    input: float          # $ per million tokens
    output: float
    cache_write: float    # multiplier on input, e.g. 1.25
    cache_read: float     # multiplier on input, e.g. 0.05

@dataclass
class Attempt:
    uncached_in: int
    cache_write_in: int
    cache_read_in: int
    out: int              # includes thinking tokens
    passed: bool

def attempt_cost(a: Attempt, p: Price) -> float:
    per_m = 1_000_000
    return (a.uncached_in * p.input
            + a.cache_write_in * p.input * p.cache_write
            + a.cache_read_in * p.input * p.cache_read
            + a.out * p.output) / per_m

def report(name: str, attempts: list[Attempt], p: Price) -> dict:
    costs = [attempt_cost(a, p) for a in attempts]
    rate = sum(a.passed for a in attempts) / len(attempts)
    return {
        "model": name,
        "success_rate": round(rate, 3),
        "cost_per_attempt": round(mean(costs), 4),
        "cost_per_success": round(mean(costs) / rate, 4) if rate else float("inf"),
    }
```

Fill `Attempt` from the usage block each provider returns (Anthropic reports `cache_creation_input_tokens` and `cache_read_input_tokens` separately), and decide `passed` with an objective check: tests, a schema validator, or a grader model with a fixed rubric.

## Keep the Pareto frontier

Once you have cost per success and success rate for each model and setting, plot them. Any configuration that is both more expensive and less accurate than another is dominated; drop it. What remains is the **Pareto frontier**, and your choice along it is a business decision: how much is an extra point of success worth?

This is the core argument of *AI Agents That Matter* (Kapoor and colleagues, 2024): agent benchmarks that report accuracy without cost reward needlessly expensive systems, and cost should be optimised jointly with accuracy. It is equally true inside a company.

## Cascades: use the expensive model only when needed

The frontier often contains a mixed strategy. FrugalGPT showed that an **LLM cascade** (try a cheap model first, check the answer, escalate on failure) can match the best single model at a fraction of the cost; the paper reports savings of up to 98 percent on its benchmarks. RouteLLM learns a router from preference data to make the same decision up front. The cascade is easy to measure with the harness above: treat it as one more "model" whose attempt cost is the sum of the steps it took.

## Practical checklist

1. **Use your own tasks.** Public benchmarks are useful for shortlisting, not for pricing your workload.
2. **Run each task several times.** Success rates on agent tasks are noisy; five runs per task is a reasonable start.
3. **Log usage per step,** not just per run, so you can see where tokens go.
4. **Turn on caching before comparing** and check the cache-hit fields in responses; a misplaced breakpoint silently doubles costs.
5. **Include human time.** A failed run that a person has to clean up costs more than the tokens.
6. **Re-run when prices or models change.** This month alone changed both.

## The takeaway

Per-token prices are list prices. Cost per successful task is what you pay. Measure success rate, cache behaviour and output length on your own work, keep only the configurations on the frontier, and escalate to the most expensive model only when the cheaper path fails.
