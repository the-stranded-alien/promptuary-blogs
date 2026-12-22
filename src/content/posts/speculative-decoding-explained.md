---
title: "Speculative decoding: how a small model makes a big one faster without changing its answers"
dek: "LLM decoding is limited by reading weights from memory, not by arithmetic. Speculative decoding uses that spare compute: a cheap draft proposes several tokens and the big model checks them in one pass. Here is the acceptance rule that keeps the output distribution exact, a simulation that confirms it, and how to predict the speedup."
date: 2026-04-06
topic: ai-models
tags: [llm, inference, latency, gpu, sampling]
takeaways:
  - "Decoding one token at a time leaves the GPU mostly idle waiting on memory; checking k drafted tokens in one target pass costs about the same as generating one."
  - "Accept each drafted token with probability min(1, p/q) and resample rejections from max(p − q, 0); the output then follows the target model's distribution exactly."
  - "Expected tokens per target pass is (1 − α^(k+1)) / (1 − α), where α is how often the draft agrees with the target; acceptance rate, not draft length, drives the speedup."
sources:
  - title: "Fast Inference from Transformers via Speculative Decoding"
    publisher: arXiv (Leviathan, Kalman, Matias)
    url: https://arxiv.org/abs/2211.17192
  - title: "Accelerating Large Language Model Decoding with Speculative Sampling"
    publisher: arXiv (DeepMind)
    url: https://arxiv.org/abs/2302.01318
  - title: "EAGLE: Speculative Sampling Requires Rethinking Feature Uncertainty"
    publisher: arXiv
    url: https://arxiv.org/abs/2401.15077
---

Generating text with a large model is slow in a particular way. To produce each token, the GPU reads every weight from memory and does a small amount of arithmetic with each. For a single sequence, the chip spends most of its time waiting on memory bandwidth, and its compute units sit mostly idle.

**Speculative decoding** puts that idle compute to work. Two papers proposed it independently: Leviathan, Kalman and Matias (Google, November 2022) and Chen et al. (DeepMind, February 2023). It's now a standard feature of inference servers. Its key property is that it **doesn't change the output distribution**: you get the same model, just faster.

## The idea

1. A **draft** model, much cheaper than the target, proposes the next k tokens one by one.
2. The **target** model scores all k positions in a **single forward pass**. Because decoding is memory-bound, scoring k positions costs about the same as generating one token.
3. Walk through the drafted tokens and accept or reject each one with a rule (below). At the first rejection, replace that token with a corrected sample and stop. If all k are accepted, the target pass also provides one extra token for free.

Each target pass therefore yields between 1 and k + 1 tokens, instead of exactly 1.

## The acceptance rule

Let `q(x)` be the draft's probability for token `x` and `p(x)` the target's, at the same position:

```text
accept drafted token x with probability   min(1, p(x) / q(x))
if rejected, sample a replacement from     normalise( max(p − q, 0) )
```

If the target likes the token at least as much as the draft did, it's always accepted. If the draft was overconfident, it's accepted only in proportion. The replacement distribution covers exactly the probability mass the draft under-sampled. Both papers prove that the combination gives tokens distributed exactly as `p`. This isn't an approximation, as long as both models' probabilities are used as-is.

## Checking it with a simulation

A toy setup: an 8-token vocabulary, a "target" model, and a "draft" that is 70% target and 30% something else.

```python
def speculative_step(ctx, k):
    drafted, qs, c = [], [], list(ctx)
    for _ in range(k):                                  # draft k tokens
        q = draft(c); t = rng.choice(V, p=q)
        drafted.append(t); qs.append(q); c.append(t)
    out, c = [], list(ctx)
    for t, q in zip(drafted, qs):                       # verify (one pass in a real system)
        p = target(c)
        if rng.random() < min(1.0, p[t] / q[t]):
            out.append(t); c.append(t)
        else:
            resid = np.maximum(p - q, 0)
            out.append(rng.choice(V, p=resid / resid.sum()))
            return out
    out.append(rng.choice(V, p=target(c)))              # all accepted: a bonus token
    return out
```

Over 200,000 runs, the distribution of the first generated token versus the target's own distribution:

```text
target  p: [0.011 0.039 0.006 0.026 0.043 0.386 0.386 0.104]
spec    p: [0.011 0.038 0.006 0.026 0.043 0.386 0.385 0.104]
max abs diff: 0.0008
```

That's sampling noise. The draft never leaks its own preferences into the output.

## How much faster?

Define **α** as the chance a drafted token is accepted. For a single position it equals `Σ min(p(x), q(x))`, the overlap between the two distributions. The Leviathan paper gives the expected number of tokens per target pass, treating α as constant:

```text
E[tokens per target pass] = (1 − α^(k+1)) / (1 − α)
```

In the simulation α was 0.828:

| Draft length k | Formula | Simulated |
|---|---|---|
| 1 | 1.83 | 1.83 |
| 2 | 2.51 | 2.52 |
| 4 | 3.55 | 3.57 |
| 8 | 4.75 | 4.81 |

Two lessons follow from the formula:

- **Acceptance rate dominates.** At α = 0.6 the ceiling is 2.5 tokens per pass however long the draft. At α = 0.9 it's 10. A better-aligned draft beats a longer one.
- **Longer drafts have diminishing returns and real costs.** Each extra drafted token costs draft compute, and the target pass gets a bit more expensive. Most systems use small k, a handful of tokens, and some adapt it on the fly.

Wall-clock speedup is lower than tokens per pass, because the draft and the verification aren't free. The papers report 2–3× on T5-XXL (Leviathan et al.) and 2–2.5× on 70B Chinchilla (Chen et al.).

## Where drafts come from

- **A smaller model from the same family**, sharing the tokenizer. Simple, but you serve two models.
- **Draft heads on the target itself.** EAGLE drafts from the target's own internal features rather than from tokens, and reports 2.7–3.5× latency speedups on LLaMA2-Chat 70B while keeping the output distribution.
- **No model at all.** For tasks that copy from the input (editing code, extracting quotes, RAG answers), look up the last few generated tokens in the prompt and propose what followed them there. When output repeats input, acceptance is very high.

## When it helps and when it doesn't

- **Helps most at low batch sizes**, such as interactive chat or a single agent, where the GPU is memory-bound with compute to spare.
- **Helps less under heavy load.** With large batches the GPU is already compute-busy, and verifying rejected drafts is wasted work. Servers often reduce or turn off speculation as batches grow.
- **Depends on the content.** Code and structured text are predictable and speed up a lot. Creative writing at high temperature has lower acceptance.
- **Stays exact only if you keep the rule.** Shortcuts such as accepting whenever the draft's token is in the target's top-k make it faster but change the outputs. That's a different, lossy trade.

## In short

Speculative decoding uses idle GPU compute to check several drafted tokens per pass of the big model. The `min(1, p/q)` acceptance rule plus resampling from `max(p − q, 0)` keeps the output exactly the target model's. The speedup depends on how often the draft agrees with the target, so choose drafts by acceptance rate and measure at the batch sizes you actually serve.
