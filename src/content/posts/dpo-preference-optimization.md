---
title: "From RLHF to DPO: how preference tuning teaches a model which answer is better"
dek: "Supervised fine-tuning teaches a model what good answers look like; preference tuning teaches it which of two answers is better. RLHF did this with a reward model and reinforcement learning. Direct Preference Optimization showed the same objective can be trained with a simple classification loss. This post explains both, the role of the reference model and β, and how to build a preference dataset that actually helps."
date: 2026-08-05
topic: ai-models
tags: [dpo, rlhf, fine-tuning, alignment, llm-training]
takeaways:
  - "RLHF (as in InstructGPT) runs three stages: supervised fine-tuning on demonstrations, a reward model trained on human rankings, then PPO against that reward with a KL penalty to a reference model; a 1.3B InstructGPT was preferred over 175B GPT-3."
  - "DPO optimizes the same KL-constrained objective without a separate reward model or sampling during training: a binary cross-entropy loss pushes up the chosen response's log-probability ratio against the reference and pushes down the rejected one's."
  - "β sets how far the policy may move from the reference; data quality dominates results, so collect pairs on prompts that matter, from your own model's outputs, with consistent labeling rules."
sources:
  - title: "Training language models to follow instructions with human feedback"
    publisher: arXiv (Ouyang et al., 2022)
    url: https://arxiv.org/abs/2203.02155
  - title: "Direct Preference Optimization: Your Language Model is Secretly a Reward Model"
    publisher: NeurIPS 2023 (Rafailov et al.)
    url: https://arxiv.org/abs/2305.18290
  - title: "DPO Trainer"
    publisher: Hugging Face TRL documentation
    url: https://huggingface.co/docs/trl/main/en/dpo_trainer
---

A pretrained language model has read a lot but has no idea what *you* consider a good answer. **Supervised fine-tuning (SFT)** fixes part of that: show it thousands of example prompts with ideal responses, and it learns the format and style. But SFT only says "this answer is good". It never says "this answer is better than that one", and many of the qualities people care about (helpfulness, honesty, concision, refusing the right things) are easier to judge comparatively than to demonstrate perfectly.

**Preference tuning** trains on comparisons. The data looks like this:

```json
{"prompt": "Explain what a mutex is.",
 "chosen": "A mutex is a lock that ensures only one thread...",
 "rejected": "Mutex stands for mutual exclusion. It is used in programming..."}
```

There are two main ways to learn from it.

## RLHF: reward model plus reinforcement learning

OpenAI's InstructGPT paper (Ouyang et al., 2022) set out the classic recipe:

1. **SFT** on demonstrations written by labelers.
2. **Reward model:** collect human **rankings** of several model outputs per prompt, and train a model to predict which output people prefer.
3. **Reinforcement learning (PPO):** generate responses, score them with the reward model, and update the policy to increase reward, **minus a KL-divergence penalty** that keeps it close to the SFT model.

The results were striking: human evaluators preferred outputs from the **1.3B** InstructGPT model over the **175B** GPT-3, despite about 100× fewer parameters, with gains in truthfulness and reductions in toxic output.

The KL penalty matters. The DPO paper explains why: without it the policy drifts away from the distribution where the reward model is accurate, finds outputs that **exploit** the reward model, and loses diversity by collapsing onto single high-reward answers. The strength of the penalty is set by a coefficient **β**, relative to a **reference policy** (the SFT model).

The cost is complexity. RLHF trains a separate reward model, **samples** from the policy during training, runs PPO with its own hyperparameters, and keeps several models in memory. The DPO authors describe the pipeline as complex and often unstable.

## DPO: the same objective as a classification loss

**Direct Preference Optimization** (Rafailov et al., 2023) starts from the same objective (maximize reward with a KL constraint to the reference) and observes that its optimal policy has a **closed form** in terms of the reward. Flip that around, and the reward can be written in terms of the policy:

```text
implicit reward  r(x, y) = β · log( π_θ(y|x) / π_ref(y|x) )
```

Substitute that into the standard **Bradley–Terry** preference model (the probability that y_chosen beats y_rejected depends on the difference of their rewards), and you get a loss over the policy directly:

```text
L_DPO = − log σ( β · [ log π_θ(y⁺|x)/π_ref(y⁺|x)  −  log π_θ(y⁻|x)/π_ref(y⁻|x) ] )
```

That's **binary cross-entropy** on "chosen beats rejected". The paper's subtitle sums it up: *your language model is secretly a reward model*. In practice:

- **No separate reward model.** The policy's log-probability ratios against the reference act as the reward.
- **No sampling during training.** You compute log-probabilities of fixed chosen and rejected responses under the policy and the frozen reference, like ordinary supervised training.
- **Few hyperparameters**, mainly β and the learning rate.

The paper reports DPO controls sentiment better than PPO-based RLHF and **matches or improves** response quality on summarization and single-turn dialogue, while being much simpler to implement.

### What the gradient does

The paper's gradient analysis gives the intuition: DPO **increases the likelihood of the chosen response and decreases the likelihood of the rejected one**, with each example **weighted by how wrong the implicit reward currently is**, meaning how much higher it rates the rejected answer. Pairs the model already gets right contribute little, and pairs it gets wrong contribute a lot. The authors found a naive version without that weighting leads to model degeneration.

### What β does

β plays the same role as in RLHF: it controls **how far the policy may move from the reference**. Lower β allows larger departures, which means stronger preference fitting but more risk of drifting, being verbose or forgetting. Higher β keeps the model close to its SFT behaviour. Treat it as a hyperparameter to evaluate, not a constant to copy.

## Using it in practice

Libraries like Hugging Face **TRL** provide a `DPOTrainer` that takes datasets of `prompt`, `chosen` and `rejected` (plain or conversational), handles the reference model, and implements the loss above plus many variants. The usual pipeline:

1. **Start from a good SFT model.** DPO refines preferences, but it isn't a substitute for teaching the format.
2. **Build preference pairs.**
   - Sample several responses from **your own SFT model** for real prompts, then have people (or a carefully validated LLM judge) pick the better one. Pairs from the model's own distribution teach it about mistakes it actually makes.
   - Write **labeling guidelines** (what "better" means for your product) and measure agreement between labelers. Noisy preferences give noisy models.
   - Cover the **prompts that matter**: your real traffic, edge cases and refusals.
3. **Train with DPO**, usually for few epochs, often with LoRA to save memory.
4. **Evaluate** on held-out preferences, task evals, and checks for regressions such as length inflation (preference data often rewards longer answers), forgetting, and over-refusal.

## Where DPO fits, and where it doesn't

- **Good fit:** style, tone, helpfulness, safety behaviour, formatting preferences, any quality humans can judge comparatively.
- **Less suited:** tasks with **verifiable** answers like math and code, where you can check correctness automatically. Reinforcement learning against verifiers (as in GRPO-style training for reasoning models) uses that signal directly, with fresh samples from the current model.
- **Offline limits:** DPO learns from a fixed set of pairs. As the model changes, the data becomes less representative of its outputs, which is why iterative variants regenerate pairs from the updated model.

## In short

SFT teaches what good answers look like, and preference tuning teaches which answer is better. RLHF trains a reward model on human rankings and then optimizes the policy with PPO under a KL penalty to a reference model. DPO shows the same objective reduces to a classification loss on chosen versus rejected pairs, using the policy's own log-probability ratios as an implicit reward, with no reward model and no sampling. β controls how far the model may drift. Results depend mostly on the preference data: real prompts, pairs from your own model, and consistent labels.
