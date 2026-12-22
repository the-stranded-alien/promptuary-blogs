---
title: "Scaling laws for language models: Kaplan, Chinchilla, and why today's models train far past 'optimal'"
dek: "Why are frontier models the size they are, trained on the amount of data they are? Scaling laws answer that: loss falls as a smooth power law in parameters, data and compute, which lets labs choose a model's size before training it. This post explains the original Kaplan findings, Chinchilla's correction (scale data with parameters), and why inference costs now push models smaller and longer-trained."
date: 2026-09-16
topic: ai-models
tags: [scaling-laws, llm-training, chinchilla, compute, pretraining]
takeaways:
  - "Language model loss falls as a power law in parameters, data and compute across more than seven orders of magnitude, with architecture details mattering little; training compute is roughly 6 × parameters × tokens."
  - "Chinchilla (2022) found parameters and tokens should grow in equal proportion; its 70B model trained on 1.4T tokens beat the 280B Gopher on the same compute, because most large models of the time were undertrained at around 300B tokens."
  - "Compute-optimal for training isn't optimal for deployment: once inference demand is large, smaller models trained on far more data are cheaper overall, and quality kept improving up to 10,000 tokens per parameter."
sources:
  - title: "Scaling Laws for Neural Language Models"
    publisher: arXiv (Kaplan et al., 2020)
    url: https://arxiv.org/abs/2001.08361
  - title: "Training Compute-Optimal Large Language Models"
    publisher: arXiv (Hoffmann et al., 2022)
    url: https://arxiv.org/abs/2203.15556
  - title: "Beyond Chinchilla-Optimal: Accounting for Inference in Language Model Scaling Laws"
    publisher: ICML 2024 (Sardana et al.)
    url: https://arxiv.org/abs/2401.00448
---

Training a frontier language model costs months of time on thousands of accelerators. You can't train ten versions at full size and keep the best one. You have to decide **how big** the model should be and **how much data** it should see before you start. **Scaling laws** are what make that decision possible: small, cheap experiments predict how a model hundreds of times larger will perform.

## The basic finding: smooth power laws

Kaplan et al. (2020) trained many transformer language models and measured test loss (cross-entropy) against three quantities:

- **N**: the number of parameters,
- **D**: the number of training tokens,
- **C**: the training compute.

The headline result: loss falls as a **power law** in each, when the others aren't the bottleneck, and the trends hold across **more than seven orders of magnitude**. On a log-log plot, loss against compute is close to a straight line. Two other findings shaped the field:

- **Architecture details matter little** within a reasonable range. Depth against width, for example, barely moves the curve compared with scale.
- **Larger models are more sample-efficient**: they reach a given loss with fewer tokens.

A handy approximation, used in both papers, connects the three: training compute is about **C ≈ 6 · N · D** FLOPs. Fix the compute budget and you're choosing how to split it between parameters and tokens.

## Kaplan's allocation: big models, modest data

Kaplan et al. concluded that compute-efficient training means **very large models** trained on **relatively modest data**, stopped well before convergence. As compute grows, most of it should go into parameters.

That shaped a generation of models. As the Chinchilla paper notes, many large models of the time, following Kaplan and GPT-3's setup, were trained on roughly **300 billion tokens** regardless of size: GPT-3 at 175B parameters, Gopher at 280B, Megatron-Turing NLG at 530B.

## Chinchilla's correction: scale data with the model

Hoffmann et al. (2022) at DeepMind revisited the question with **over 400 models** from 70M to over 16B parameters, trained on 5B to 500B tokens, using three independent fitting methods. Their conclusion was different:

> For compute-optimal training, model size and the number of training tokens should be scaled **equally**: every doubling of model size should come with a doubling of training tokens.

By that measure, the big models of the time were **significantly undertrained**. For Gopher's compute budget, the optimal model was about **4× smaller trained on 4× more tokens**.

They tested the prediction directly. **Chinchilla**, a **70B** model trained on **1.4 trillion tokens** with the same compute as Gopher (280B), outperformed Gopher, GPT-3, Jurassic-1 and Megatron-Turing NLG on a wide range of tasks, reaching **67.5%** on MMLU, more than 7 points above Gopher. And because it was 4× smaller, it was also cheaper to fine-tune and to serve.

Chinchilla's ratio, 1.4T tokens for 70B parameters, is about **20 tokens per parameter**, which is often quoted as the rule of thumb for compute-optimal training.

### Why the two papers disagreed

The Chinchilla authors point to experimental setup. Kaplan et al. used a fixed number of training tokens and the same learning-rate schedule for every model, while Hoffmann et al. found that matching the cosine schedule to each run's token count gives the best final loss whatever the model size. The general lesson stands: scaling law conclusions are only as good as the experiments they're fitted on, and extrapolating far outside that range is risky.

## Training-optimal versus deployment-optimal

"Compute-optimal" means **cheapest to train** to a given loss. But a deployed model's lifetime cost includes **inference**, every token it ever generates, and inference cost scales with **model size**.

Sardana et al. (ICML 2024), *Beyond Chinchilla-Optimal*, folded inference into the scaling laws. With substantial inference demand (they use the example of around a billion requests), the optimum shifts to **smaller models trained on more data** than Chinchilla prescribes. You spend extra compute once, in training, to get a model that's cheaper every time it runs.

They also found that quality kept improving up to **10,000 tokens per parameter**, far past 20, though fitting laws only on typical ratios **overestimates** the benefit of extra tokens at those extremes.

That helps explain why small models meant for wide deployment are often trained on far more tokens than Chinchilla's ratio suggests. They're deliberately "over-trained" because they'll serve enormous numbers of requests, often on modest hardware.

## What scaling laws do and don't tell you

**They do:**
- Predict pretraining loss for a planned run from small-scale experiments.
- Guide the split of a fixed budget between parameters and data.
- Show that returns diminish smoothly rather than hitting a wall: each 10× of compute buys a predictable loss reduction.

**They don't:**
- Predict **specific capabilities** directly. Loss is smooth, but individual benchmark scores can jump or plateau.
- Hold when **data runs out**. They assume fresh tokens. Repeating data or relying on lower-quality data changes the picture, which is why data quality, filtering and synthetic data matter so much now.
- Cover **post-training and inference-time compute**. Fine-tuning, RL and test-time reasoning have their own trade-offs on top of pretraining scale.

## Practical takeaways

- **Choosing a model to deploy:** a smaller model trained on more data often beats a larger, less-trained one at lower serving cost. Compare quality per inference dollar, not parameter count.
- **Training your own:** run a ladder of small models, fit the curve, and extrapolate, rather than guessing the size.
- **Reading model announcements:** "N billion parameters" alone says little. Tokens trained, data quality and post-training matter as much.

## In short

Language model loss falls as smooth power laws in parameters, data and compute, which lets labs plan large runs from small experiments, with compute about 6 × N × D. Kaplan et al. (2020) favored very large models on modest data. Chinchilla (2022) showed parameters and tokens should grow together, about 20 tokens per parameter, with a 70B model beating a 280B one on equal compute. Once inference costs count, the optimum moves further, to smaller models trained on far more tokens, which is why today's deployable models are trained well past "compute-optimal".
