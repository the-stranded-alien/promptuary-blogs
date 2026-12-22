---
title: "The loop inside every agent: ReAct, reflection, and grounding each step in real feedback"
dek: "Strip away the frameworks and an AI agent is a loop: think, act, observe, repeat. That shape comes from research like ReAct, which interleaved reasoning with tool calls, and Reflexion, which let agents learn from failed attempts in plain language. This post explains both, what they mean for how you build agent loops today, and the guardrails every loop needs."
date: 2026-07-01
topic: agents
tags: [agents, react, reflection, tool-use, llm]
takeaways:
  - "ReAct interleaves reasoning traces with actions: reasoning plans and adjusts, actions fetch real information; it cut hallucination on HotpotQA and Fever and beat imitation and RL baselines on ALFWorld and WebShop by 34 and 10 points."
  - "Reflexion adds learning between attempts without changing weights: the agent writes a verbal reflection on what went wrong, stores it, and uses it next time (91% pass@1 on HumanEval)."
  - "Modern agent loops are the same shape: tool calls grounded in real results each step, feedback from tests or checks, and explicit stopping conditions; start with the simplest design that works."
sources:
  - title: "ReAct: Synergizing Reasoning and Acting in Language Models"
    publisher: arXiv (Yao et al., 2022)
    url: https://arxiv.org/abs/2210.03629
  - title: "Reflexion: Language Agents with Verbal Reinforcement Learning"
    publisher: arXiv (Shinn et al., 2023)
    url: https://arxiv.org/abs/2303.11366
  - title: "Building effective agents"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/building-effective-agents
---

Agent frameworks come and go, but underneath almost all of them is the same small loop:

```text
while not done:
    think about the goal and what's known so far
    choose an action (call a tool)
    observe the result
```

Anthropic's *Building effective agents* puts it plainly: agents are "typically just LLMs using tools based on environmental feedback in a loop." Two research papers explain why this loop works and how to make it better: **ReAct**, which established the think-act-observe pattern, and **Reflexion**, which showed agents can improve across attempts by reflecting in words.

## ReAct: reasoning and acting, interleaved

Before ReAct (Yao et al., 2022), there were two separate ideas:

- **Reasoning only** (chain-of-thought): the model thinks step by step, but only with what it already knows, so it can confidently reason its way to a hallucinated answer.
- **Acting only**: the model emits actions (search, click), but without explicit reasoning it struggles to plan, track progress or recover from surprises.

ReAct has the model produce **both, interleaved**: a thought, an action, an observation, another thought. In the paper's framing, reasoning helps the model "plan, track, and revise action plans and handle exceptions", while actions let it **gather information** from the outside world.

```text
Thought: I need the year the director of Film X was born.
Action: search("Film X director")
Observation: Film X was directed by Jane Doe.
Thought: Now find Jane Doe's birth year.
Action: search("Jane Doe director born")
Observation: Jane Doe (born 1971) is ...
Thought: The answer is 1971.
Action: finish("1971")
```

The results:

- On **HotpotQA** and **Fever** (multi-hop question answering and fact verification), ReAct used a simple Wikipedia API to reduce the **hallucination and error propagation** typical of chain-of-thought alone.
- On **ALFWorld** (a text-based household environment) and **WebShop** (online shopping), ReAct beat imitation-learning and reinforcement-learning methods by **34** and **10** absolute percentage points in success rate, using only **one or two in-context examples**.
- The trajectories were also more **interpretable**: you can read why the agent did what it did.

The key idea is **grounding**: each reasoning step is checked against real observations instead of the model's memory.

## Reflexion: learning from failure without retraining

ReAct agents still fail, and a failed attempt teaches them nothing. **Reflexion** (Shinn et al., 2023) adds a learning step between attempts, without touching model weights:

1. The agent attempts the task.
2. It gets **feedback**: a test result, a success or failure signal, an error message, or a self-evaluation.
3. It writes a **verbal reflection**: what went wrong and what to do differently.
4. The reflection goes into an **episodic memory** buffer, included in the context for the next attempt.

The authors call this "verbal reinforcement learning": the reward signal becomes text the model can use. On **HumanEval**, Reflexion reached **91% pass@1**, compared with **80%** for GPT-4 at the time. On coding, the feedback came from running tests, a clear and honest signal.

## What this means for agents you build today

Modern tool-use APIs make the ReAct pattern native: the model emits tool calls, your code runs them and returns results, and the model decides what to do next. The lessons from the research still apply directly.

**Ground every step in the environment.** Anthropic's guide stresses that it's "crucial for the agents to gain 'ground truth' from the environment at each step": tool results, code execution, test output. An agent that edits code should run the tests. One that books something should read back the confirmation. Don't let the model assume an action succeeded.

**Make feedback specific.** Reflexion worked best where feedback was concrete (failing tests with messages). For your agents, return useful errors from tools ("date must be in YYYY-MM-DD; got 12/03"), not bare failures, so the next step can correct itself.

**Use reflection for retries, carefully.** When a task fails, a short "what went wrong, what will you change" step before retrying often helps. Keep reflections short and specific, and don't let them pile up indefinitely in context.

**Persist lessons that generalize.** Reflections that apply beyond one task ("this repo's tests need the DB container running") are worth storing in long-term memory, so future sessions don't rediscover them.

**Always have stopping conditions.** Loops can spin: repeating the same failing action, or wandering. Anthropic recommends stopping conditions "such as a maximum number of iterations". Add budgets for tokens, time and cost, detection of repeated identical actions, and a clear path to hand back to a human.

**Start simple.** The same guide recommends "finding the simplest solution possible, and only increasing complexity when needed." Many problems are better served by a fixed **workflow** (a predetermined sequence of LLM calls) than an open-ended agent. Reach for the loop when the steps genuinely can't be known in advance.

## A minimal, sturdy loop

```python
MAX_STEPS = 25
for step in range(MAX_STEPS):
    reply = model.call(messages, tools=TOOLS)
    if not reply.tool_calls:
        return reply.text                      # model decided it's done
    for call in reply.tool_calls:
        result = run_tool_safely(call)         # validate args, catch errors, return useful messages
        messages.append(tool_result(call, result))
    if repeating_same_failure(messages):
        messages.append(user("You've tried this approach twice. Reflect briefly on why it fails, then try something different or stop."))
return "Stopped after reaching the step limit; here is what was done so far: ..."
```

## In short

Agents are loops of thinking, acting and observing. ReAct showed that interleaving reasoning with real actions reduces hallucination and outperforms either alone. Reflexion showed agents can improve across attempts by writing down what went wrong and reading it next time. Build on both: ground every step in actual tool results, return specific feedback from tools, reflect before retrying, persist lessons worth keeping, and always enforce step, cost and repetition limits. And prefer a simple workflow when the steps are known.
