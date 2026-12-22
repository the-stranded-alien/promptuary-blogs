---
title: "How DeepSeek-R1 learned to reason: GRPO and verifiable rewards, explained with code"
dek: "DeepSeek-R1 showed that reinforcement learning with simple, rule-checked rewards can teach a model to reason at length, with no human-written reasoning traces. Here is how GRPO works, why it needs no critic model, what the reward functions look like, and how to try it on a small model."
date: 2025-01-27
topic: ai-models
tags: [reinforcement-learning, reasoning, grpo, deepseek, training]
takeaways:
  - "GRPO drops PPO's value model: it samples a group of answers per prompt and scores each one against the group's average."
  - "R1-Zero used only rule-based rewards (is the answer right, is the format right) and its AIME 2024 score rose from 15.6% to 71.0%."
  - "For small models, distilling a strong reasoner beat running RL on them directly."
sources:
  - title: "DeepSeek-R1: Incentivizing Reasoning Capability in LLMs via Reinforcement Learning"
    publisher: arXiv
    url: https://arxiv.org/abs/2501.12948
  - title: "DeepSeekMath: Pushing the Limits of Mathematical Reasoning in Open Language Models"
    publisher: arXiv
    url: https://arxiv.org/abs/2402.03300
  - title: "Proximal Policy Optimization Algorithms"
    publisher: arXiv
    url: https://arxiv.org/abs/1707.06347
  - title: "GRPO Trainer"
    publisher: Hugging Face TRL Docs
    url: https://huggingface.co/docs/trl/main/en/grpo_trainer
  - title: "DeepSeek-R1 (full paper, HTML)"
    publisher: arXiv
    url: https://arxiv.org/html/2501.12948v1
further:
  - title: "DAPO: An Open-Source LLM Reinforcement Learning System at Scale"
    publisher: arXiv
    url: https://arxiv.org/abs/2503.14476
---

On 22 January 2025, DeepSeek published the paper behind **DeepSeek-R1**, an open-weights model that reasons through long chains of thought before answering. The surprising part was not the benchmark scores. It was the recipe: much of the reasoning behaviour came from **reinforcement learning with rewards a simple program can check**, without humans writing example reasoning.

This post explains the algorithm (GRPO), the rewards, the training pipeline, and how to try the same idea on a small model.

## The starting point: RL for language models

In reinforcement learning for LLMs, the model (the **policy**) writes an answer, the answer gets a **reward**, and the model is updated to make high-reward answers more likely.

The standard algorithm, **PPO**, needs a second network, a **value model** (critic), that predicts how much reward to expect from a given state. The difference between the actual reward and that prediction (the **advantage**) tells the policy whether an answer was better or worse than expected. The critic is usually as large as the policy, so you train two big models at once.

## GRPO: compare answers to each other

**Group Relative Policy Optimization** was introduced in the DeepSeekMath paper (2024) to reduce PPO's memory cost. It gets rid of the critic with a simple idea:

1. For each prompt, sample a **group** of *G* answers from the current policy.
2. Score each answer with the reward function.
3. Each answer's advantage is its reward **relative to its group**: subtract the group mean and divide by the group standard deviation.

```text
A_i = (r_i - mean(r_1..r_G)) / std(r_1..r_G)
```

Answers better than their siblings are pushed up, worse ones are pushed down. The rest of the objective looks like PPO: a clipped probability ratio so each update stays small, plus an optional KL penalty that keeps the policy close to a reference model.

The advantage step is a few lines:

```python
import numpy as np

def group_advantages(rewards: np.ndarray, eps: float = 1e-6) -> np.ndarray:
    """rewards: shape (num_prompts, G). Returns advantages of the same shape."""
    mean = rewards.mean(axis=1, keepdims=True)
    std = rewards.std(axis=1, keepdims=True)
    return (rewards - mean) / (std + eps)

# One prompt, 4 sampled answers: two correct, two wrong
print(group_advantages(np.array([[1.0, 0.0, 1.0, 0.0]])))
# [[ 1. -1.  1. -1.]]  (approximately; eps keeps it just under 1)
```

Notice what happens when all answers in a group get the same reward: the advantages are all zero and that prompt teaches nothing. Prompts that are always solved or never solved are wasted compute, which is why later work (such as DAPO) filters them out and why difficulty matters when picking training data.

## Rewards a program can check

For **DeepSeek-R1-Zero**, the team started from the DeepSeek-V3 base model and used two rule-based rewards, with no supervised fine-tuning first:

- **Accuracy**: is the final answer correct? For maths, compare a boxed answer to the reference. For code, run test cases.
- **Format**: is the reasoning inside `<think>…</think>` tags, followed by the answer?

They deliberately avoided a neural reward model, noting that the policy can learn to exploit it (**reward hacking**), and that retraining it adds cost and complexity. A rule-based checker is much harder to fool.

```python
import re

THINK = re.compile(r"^<think>.+?</think>\s*\S", re.DOTALL)
BOXED = re.compile(r"\\boxed\{([^{}]+)\}")

def format_reward(completions, **kwargs):
    return [1.0 if THINK.match(c) else 0.0 for c in completions]

def accuracy_reward(completions, answer, **kwargs):
    out = []
    for c, gold in zip(completions, answer):
        m = BOXED.findall(c)
        out.append(1.0 if m and m[-1].strip() == str(gold).strip() else 0.0)
    return out
```

Real systems use proper maths equivalence checking (so `1/2` and `0.5` match) rather than exact string comparison, but the shape is the same.

## What emerged

On AIME 2024, R1-Zero's pass@1 rose from **15.6% to 71.0%** during training, and to **86.7%** with majority voting over 64 samples. Along the way the model's answers got longer, and it started to re-check and revise its own work. The paper shows an intermediate checkpoint stopping mid-solution with "Wait, wait. Wait. That's an aha moment I can flag here."

Nobody wrote that behaviour into the training data. It was rewarded because answers that double-checked were right more often.

R1-Zero also had clear problems: its reasoning was hard to read and it mixed languages.

## The full R1 pipeline

DeepSeek-R1 fixed those problems with four stages:

1. **Cold start**: fine-tune the base model on thousands of long, readable chain-of-thought examples.
2. **Reasoning RL** with GRPO, adding a **language-consistency reward** to stop language mixing.
3. **Rejection sampling and SFT**: generate about 600k reasoning samples (keeping only good ones) plus about 200k non-reasoning samples, and fine-tune on that set of roughly 800k.
4. **A final RL stage** across all tasks: rule-based rewards for reasoning, reward models for helpfulness and harmlessness.

## Distillation beats RL for small models

The paper also fine-tuned smaller open models (Qwen2.5 and Llama, from 1.5B to 70B) on the same ~800k samples, with **no RL**. The distilled Qwen-32B scored **72.6%** on AIME 2024. Running more than 10,000 RL steps directly on Qwen-32B-Base reached only **47.0%**.

The practical lesson: if you want a small reasoning model, generate traces with a strong reasoner and fine-tune on them first. RL on top can help, but the big gains came from the larger model.

## Try it on a small model

Hugging Face TRL ships a `GRPOTrainer`. The current quick start trains a 0.5B model on maths with a built-in accuracy reward:

```python
from datasets import load_dataset
from trl import GRPOTrainer
from trl.rewards import accuracy_reward

dataset = load_dataset("trl-lib/DeepMath-103K", split="train")

trainer = GRPOTrainer(
    model="Qwen/Qwen2.5-0.5B-Instruct",
    reward_funcs=accuracy_reward,
    train_dataset=dataset,
)
trainer.train()
```

Things worth knowing before you spend GPU hours:

- **Group size** is `num_generations` (default 8). Bigger groups give better advantage estimates but cost more generation.
- Custom reward functions receive the completions plus any dataset column as keyword arguments (an `answer` column arrives as `answer=`), and return one float per completion. The two functions above plug straight in as `reward_funcs=[format_reward, accuracy_reward]`.
- TRL's defaults have moved on from the original GRPO: the KL coefficient `beta` defaults to 0, and the default loss normalisation follows DAPO's token-level variant. Check `GRPOConfig` if you want to reproduce the paper exactly.
- Generation dominates the cost. Use a fast inference backend for sampling if your setup supports it.

## Why this mattered

Before R1, the common view was that strong reasoning needed large amounts of carefully written reasoning data. R1 showed that if you can **check** answers automatically, you can let the model discover how to reason and pay only for compute. That is why "verifiable rewards" (maths, code with tests, anything with a checker) became the centre of model training in 2025, and why domains without a checker remain the hard part.
