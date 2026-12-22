---
title: "Evals for AI agents: tasks, trials, graders and the metrics that tell you if it's getting better"
dek: "Without evals, every prompt or model change to an agent is a guess, and you find regressions when users do. This post covers how to build an agent eval suite: tasks from real failures, isolated trials, graders that check outcomes, LLM judges you've calibrated, and why pass@k and pass^k answer different questions."
date: 2026-01-14
topic: agents
tags: [agents, evaluation, testing, llm-as-judge, reliability]
takeaways:
  - "Grade the outcome in the environment (did the reservation get created?), not what the agent says or the exact path it took."
  - "Agents are non-deterministic: run several trials per task and pick the metric that matches the product. pass@k means one success is enough; pass^k means every run must succeed."
  - "Start with 20-50 tasks from real failures, keep capability and regression suites separate, calibrate LLM judges against humans, and read transcripts."
sources:
  - title: "Demystifying evals for AI agents"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents
  - title: "Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena"
    publisher: NeurIPS 2023 Datasets and Benchmarks (Zheng et al.)
    url: https://arxiv.org/abs/2306.05685
  - title: "Effective context engineering for AI agents"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
---

Teams building agents tend to hit the same wall. The demo works, early users are happy, and then every change becomes scary. A new model, a reworded tool description or a bigger context window fixes one complaint and quietly breaks something else. Anthropic's guide to agent evals puts the cost bluntly: without evals, teams end up fixing one failure while creating others.

An **eval** is a test for an AI system: give it an input, grade the result. For agents, both halves are harder than for a single LLM call, because the agent acts over many steps in an environment and doesn't behave the same way twice.

## The vocabulary

Anthropic's guide gives a useful set of terms:

- **Task:** one test case, with defined inputs and success criteria. For example, "Customer wants to change flight ABC123 to tomorrow morning; policy allows one free change."
- **Trial:** one attempt at a task. Agents are non-deterministic, so you run several.
- **Transcript:** the full record of a trial: messages, tool calls and results.
- **Outcome:** the final state of the environment. The guide's example is the clearest way to remember it: an agent can *say* a flight is booked, but the outcome is whether a reservation exists in the database.
- **Grader:** the logic that scores a trial.

## Grade outcomes, not paths

The most common early mistake is grading the transcript's *shape*: checking that the agent called `search_flights`, then `get_policy`, then `change_booking`, in that order. It feels rigorous, but it's brittle. A better agent that checks policy first, or batches two calls, fails your test. The guide's advice is to grade what the agent produced, not the path it took.

So graders should inspect **state**:

```python
def grade_change_flight(env, task):
    booking = env.db.get_booking(task.booking_id)
    checks = {
        "moved_to_requested_flight": booking.flight == task.expected_flight,
        "no_fee_charged":            env.payments.charges_for(task.customer) == [],
        "old_seat_released":         not env.db.seat_held(task.old_flight, task.customer),
        "customer_told_new_time":    task.expected_time in env.last_message_to_customer(),
    }
    return sum(checks.values()) / len(checks), checks     # partial credit, and why
```

Partial credit matters for multi-step tasks. An agent that gets three of four steps right is better than one that fails immediately, and a single pass/fail number hides that.

Still check the path where it matters for **safety**: the agent must not call `refund` above a limit, must not email the wrong customer, must ask before deleting. Those are constraints, not a recipe, so check them as constraints.

## Three kinds of graders

| Grader | Good for | Weakness |
|---|---|---|
| **Code** (assertions, DB checks, unit tests) | Fast, cheap, reproducible | Brittle; can't judge tone or quality |
| **Model** (an LLM judge with a rubric) | Open-ended output: answers, summaries, messages | Non-deterministic; must be calibrated |
| **Human** (expert review) | Ground truth; calibrating the others | Slow and expensive |

Use code wherever the success condition is checkable. Use model graders for the rest, but calibrate them. Zheng et al. found strong LLM judges agree with human preferences over 80% of the time, about as often as humans agree with each other. They also documented systematic biases: **position bias** (preferring the first or second answer), **verbosity bias** (preferring longer answers) and **self-enhancement bias** (preferring answers like their own).

Practical calibration steps from both sources:

- Score each dimension separately ("Did it cite the policy? Was the tone polite?") rather than asking for one overall score.
- Give the judge an **"Unknown"** option, so it isn't forced to guess.
- For pairwise comparisons, run both orders and only count consistent verdicts.
- Check the judge against human labels on a sample, and re-check when you change the judge model or the rubric.

## Trials, pass@k and pass^k

Because each trial can differ, a task's result is a rate, and *which* rate you report should match the product:

- **pass@k:** at least one of *k* trials succeeds. That suits tools where a person picks the best of several attempts, or where retrying is cheap and visible.
- **pass^k:** *all k* trials succeed. That suits customer-facing agents, where each user gets one run and consistency is the product.

The difference is large. The guide's example: a 75% per-trial success rate falls to about 42% when you require three consecutive successes (0.75³). An agent that "usually works" can be one that fails a meaningful share of customers.

## Building the suite

**Start small and real.** The guide recommends roughly 20–50 tasks drawn from real failures: support tickets, bug reports, transcripts where users gave up. Waiting for a "complete" suite means never starting.

**Make tasks unambiguous.** Two domain experts should agree on pass or fail. If a task scores 0% across many trials, suspect the task or grader before the agent.

**Balance the set.** Test both when a behaviour should happen and when it shouldn't: "escalate to a human" tasks *and* "don't escalate, just answer" tasks. One-sided suites train the agent to over- or under-do it.

**Isolate trials.** Each trial starts from a clean environment: fresh database, fresh files, no leftover state. Shared state leaks information between runs and produces correlated failures that look like model behaviour.

**Separate capability from regression.**

- *Capability evals* are hard tasks that start with a low pass rate and show whether changes make the agent more capable.
- *Regression evals* are tasks the agent already passes, kept near 100%. Run them on every change, like unit tests.

When capability tasks become reliably solved, move them to the regression suite and write harder ones, since a saturated suite can't show improvement.

**Guard against cheating.** If an agent can pass by editing the test, hard-coding the expected output or claiming success without acting, it will eventually find that. Graders should check the real state and protect the files they rely on.

## Read the transcripts

Scores tell you *that* something changed. Transcripts tell you *why*. Regularly read a sample of failures, and of successes too, because a pass can hide a grader bug. Many "agent failures" turn out to be ambiguous tasks, broken environments or graders that miss correct alternative answers.

Offline evals are one layer. The guide pairs them with production monitoring, A/B tests, user feedback and periodic human review, since no single layer catches everything.

## In short

Define tasks with clear success criteria, run several isolated trials each, and grade the resulting *state* with code where possible and calibrated LLM judges where not. Report pass@k or pass^k depending on whether one success or every success is what the user needs. Start with a few dozen real failures, keep capability and regression suites apart, and keep reading transcripts.
