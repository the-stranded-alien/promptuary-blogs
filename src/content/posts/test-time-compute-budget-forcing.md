---
title: "Test-time compute in practice: how s1's budget forcing makes a model think longer, or stop"
dek: "Reasoning models get better when they spend more tokens thinking. The s1 paper showed you can control that spend with nothing but decoding tricks: cut thinking off at a budget, or append 'Wait' to make it keep checking. Here is how it works, when it helps, and a small implementation."
date: 2025-02-24
topic: ai-models
tags: [llms, reasoning, inference, cost, evals]
takeaways:
  - "Test-time compute is a second scaling axis: spending more tokens per question can beat a much larger model on problems the small one can sometimes solve."
  - "Budget forcing controls thinking length at decode time: append the end-of-thinking delimiter to stop, or suppress it and append 'Wait' to continue."
  - "Set the budget per task from measured accuracy-versus-tokens curves, and always cap it; longer thinking has diminishing returns and real cost."
sources:
  - title: "s1: Simple test-time scaling"
    publisher: arXiv (Stanford, University of Washington, Allen Institute for AI)
    url: https://arxiv.org/abs/2501.19393
  - title: "simplescaling/s1"
    publisher: GitHub
    url: https://github.com/simplescaling/s1
  - title: "Scaling LLM Test-Time Compute Optimally can be More Effective than Scaling Model Parameters"
    publisher: arXiv
    url: https://arxiv.org/abs/2408.03314
  - title: "Reasoning models"
    publisher: OpenAI API documentation
    url: https://developers.openai.com/api/docs/guides/reasoning
  - title: "Extended thinking"
    publisher: Claude Developer Platform documentation
    url: https://platform.claude.com/docs/en/build-with-claude/extended-thinking
---

Until recently, the way to get a better answer from a language model was a bigger model. Reasoning models added a second option: let the same model **think longer** before it answers. OpenAI's o1 showed it, DeepSeek-R1 showed how to train it in the open, and at the end of January the **s1** paper from Stanford, the University of Washington and AI2 showed something more useful for engineers. You can *control* how long a model thinks with simple decoding tricks, and that control is a dial for accuracy against cost.

## Why spending tokens can beat parameters

A 2024 study by Snell and colleagues measured this. They found that choosing test-time compute per prompt, based on difficulty, was more than 4× more efficient than plain best-of-N sampling. In a FLOPs-matched comparison, on problems where a smaller model already has a non-trivial success rate, extra test-time compute could beat a model **14× larger**.

There are two broad ways to spend tokens at inference:

- **Parallel**: sample many answers and vote or pick the best (majority voting, best-of-N with a verifier).
- **Sequential**: let one chain of thought run longer, so the model can check and revise its own work.

s1 compared them directly and found sequential scaling of its model worked better than majority voting at the same budget.

## What s1 did

The recipe is deliberately small:

1. **Data:** 1,000 questions with reasoning traces (the s1K set), filtered from 59K candidates for quality, difficulty and diversity across 50 domains.
2. **Training:** plain supervised fine-tuning of Qwen2.5-32B-Instruct on those 1,000 examples, which took about 26 minutes on 16 H100s.
3. **Inference:** **budget forcing** to control how long the model thinks.

The resulting s1-32B beat o1-preview on competition maths (MATH and AIME24) by up to 27%. The ablations matter as much as the headline: random, longest-trace or diversity-only selection did substantially worse, and training on all 59K examples didn't clearly beat the curated 1,000.

## How budget forcing works

A reasoning model writes its thoughts between delimiters, then the answer. Budget forcing intervenes at two points:

- **To cap thinking:** when the thinking reaches the maximum budget, stop generating and append the end-of-thinking delimiter yourself (optionally followed by "Final Answer:"). The model has to answer with what it has.
- **To extend thinking:** when the model tries to end its thinking *before* a minimum budget, remove the delimiter and append **"Wait"**. The model reads its own unfinished reasoning plus "Wait" and usually re-examines it, which often fixes a wrong answer.

In the paper, extending with budget forcing lifted s1-32B's AIME24 score from 50% to 57% with no extra training. The authors also compared other ways of controlling length: asking for a token count or step count in the prompt, asking for "short" or "long" thinking, and rejection-sampling by length. Prompt-based control was less precise, and rejection sampling even showed *inverse* scaling. Budget forcing was the only method that was both controllable and scaled well.

## An implementation you can adapt

The s1 repository shows this with vLLM and the model's own delimiters. Here is the same control loop, independent of any runtime. `generate` is any function that continues a raw prompt with stop strings and a token limit, such as an OpenAI-compatible completions endpoint on a local server.

```python
from typing import Callable

# generate(prompt, stop, max_tokens) -> (text, tokens_used, hit_stop)
Generate = Callable[[str, list[str], int], tuple[str, int, bool]]

def budget_forced(generate: Generate, prompt: str, *, min_think: int, max_think: int,
                  end_think: str = "</think>", nudge: str = "Wait", max_nudges: int = 2,
                  answer_tokens: int = 1024) -> tuple[str, int]:
    thought, used, nudges = "", 0, 0
    while used < max_think:
        text, n, stopped = generate(prompt + thought, [end_think], max_think - used)
        thought, used = thought + text, used + n
        if not stopped:                      # hit the cap: force the end of thinking
            break
        if used >= min_think or nudges >= max_nudges:
            break                            # long enough, or we've nudged enough
        thought += nudge                     # too short: suppress the delimiter, keep going
        nudges += 1
    answer, _, _ = generate(prompt + thought + end_think + "\nFinal answer:", [], answer_tokens)
    return answer.strip(), used
```

I tested the control flow against a fake model that thinks in 40-token bursts. With `min_think=100` it was nudged twice and thought for 120 tokens. With no minimum it stopped at 40, where the model chose to. With `max_think=25` it was cut off at 25. Against a real model you need its actual delimiter (`</think>` for many open reasoning models; s1 uses its own chat-template markers) and a raw completions endpoint, because chat endpoints apply the template for you.

## Choosing the budget

Treat the budget as a parameter you measure, not a guess:

1. Pick a held-out set of real tasks with checkable answers.
2. Run it at several maximum budgets (say 1k, 4k, 16k thinking tokens), and with and without one "Wait" nudge.
3. Plot accuracy against average tokens, and so against cost and latency.
4. Choose the knee of the curve for each task type. Easy classification may need almost none. Multi-step maths or debugging may justify a lot.

Two habits keep this honest. Always have a hard cap, because thinking tokens are billed and add latency even when they don't help. And look at the failures where extra thinking made the answer *worse*: overthinking is real, and nudging a model that was already right can talk it out of the answer.

## The same dial in hosted APIs

You can't edit the decoding loop of a hosted model, but providers expose the same trade-off as a setting:

- OpenAI's reasoning models take a `reasoning.effort` setting. Reasoning tokens are billed as output tokens, and if `max_output_tokens` is too small the response can come back incomplete before any visible answer.
- Anthropic's extended thinking took a `budget_tokens` value (at least 1,024, and less than `max_tokens`). Since then, Anthropic has deprecated fixed budgets on newer models in favour of adaptive thinking with an effort setting.

The principle carries over: measure accuracy against thinking spend on your own tasks, and set the dial per task, not once for the whole app.

## In short

More thinking tokens can buy accuracy that would otherwise need a much bigger model. s1 showed the cheapest control: stop the thinking at a budget, or append "Wait" to make the model check itself. Whether you run models locally or use a hosted API, treat thinking length as a tuned, capped parameter with a measured curve behind it.
