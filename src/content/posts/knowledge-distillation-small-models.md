---
title: "Knowledge distillation: how small models learn from big ones, from soft targets to reasoning traces"
dek: "Many of the small, fast models teams deploy today were taught by larger ones. Distillation trains a student to imitate a teacher's outputs rather than only the original labels, and it now ranges from matching probability distributions to fine-tuning on a large model's reasoning traces. This post explains the techniques, the evidence, and how to distill a task-specific model of your own."
date: 2026-05-27
topic: ai-models
tags: [distillation, fine-tuning, small-models, llm, training]
takeaways:
  - "Classic distillation (Hinton et al.) trains a student on the teacher's softened probability distribution, raising the softmax temperature so the 'dark knowledge' in near-miss classes carries over."
  - "DistilBERT kept 97% of BERT's language understanding at 40% smaller and 60% faster; DeepSeek-R1's distilled models, trained with SFT alone on about 800k teacher-curated samples, beat applying RL directly to a 32B base."
  - "For your own task: generate teacher outputs on real inputs, filter them hard, fine-tune a small student, and evaluate against the teacher on held-out data, watching for the distribution shift between training prompts and production."
sources:
  - title: "Distilling the Knowledge in a Neural Network"
    publisher: arXiv (Hinton, Vinyals, Dean, 2015)
    url: https://arxiv.org/abs/1503.02531
  - title: "DistilBERT, a distilled version of BERT: smaller, faster, cheaper and lighter"
    publisher: arXiv (Sanh et al., 2019)
    url: https://arxiv.org/abs/1910.01108
  - title: "DeepSeek-R1: Incentivizing Reasoning Capability in LLMs via Reinforcement Learning"
    publisher: arXiv (DeepSeek-AI, 2025)
    url: https://arxiv.org/abs/2501.12948
---

Large models are expensive to serve. Small models are cheap but less capable. **Knowledge distillation** narrows the gap: instead of training a small model only on the original data, you train it to **imitate a larger model**. It's how many compact production models are made, and since early 2025 it's also how reasoning ability has spread from frontier-scale models to ones that run on a single GPU.

## The original idea: soft targets

*Distilling the Knowledge in a Neural Network* (Hinton, Vinyals and Dean, 2015) started from a deployment problem: an ensemble of models predicts better than any single one, but it's costly to run. Could one model absorb what the ensemble knows?

The key observation is that a trained model's output contains more than its top answer. Classifying an image of a "2", a good model gives "2" a high probability, but it also gives "3" and "7" small, meaningfully different probabilities, and "dog" essentially none. That relative information about what resembles what is lost if the student only sees hard labels. The paper uses the teacher's class probabilities as **soft targets** for the student.

Raw probabilities are usually too peaked to carry much of that signal, so the paper raises the **temperature** of the softmax: "raise the temperature of the final softmax until the cumbersome model produces a suitably soft set of targets", and trains the student at the same high temperature to match them. In practice the loss combines matching the teacher's softened distribution with the ordinary loss on true labels.

## Distilling a language model: DistilBERT

**DistilBERT** (Sanh et al., 2019) applied distillation during **pre-training**. The student, a BERT with half the layers, learned from BERT using a triple loss (language modelling, distillation and a cosine loss aligning hidden states). The result: **40% smaller, 60% faster**, keeping **97%** of BERT's language understanding performance. For many classification and retrieval workloads, that trade is clearly worth making.

## Distilling LLMs: learn from the teacher's outputs

With generative LLMs, distillation takes several forms:

- **Logit distillation**: the student matches the teacher's next-token distribution at every position. It's the most information-rich form, but needs the teacher's logits, so you must run the teacher yourself, with a compatible tokenizer.
- **Sequence-level distillation**: the teacher **generates** outputs (answers, rewrites, labels), and the student is fine-tuned on them with standard supervised fine-tuning. It only needs the teacher's text, so it works with any model you can call, within its terms of use.
- **Reasoning-trace distillation**: the teacher's outputs include its step-by-step reasoning, so the student learns *how* to work through problems, not just the final answers.

### The DeepSeek-R1 result

The DeepSeek-R1 paper made the case for reasoning distillation. After training R1 with reinforcement learning, the team curated about **800k samples** with it and fine-tuned six smaller open models on them: Qwen2.5-Math-1.5B and 7B, Qwen2.5-14B and 32B, Llama-3.1-8B and Llama-3.3-70B-Instruct. They used **SFT only**, with no RL stage for the students.

The comparison that matters: for Qwen2.5-32B, "direct distillation from DeepSeek-R1 outperforms applying RL on it." Reasoning patterns discovered by a large model transferred more efficiently through imitation than a smaller model could discover them for itself with RL. Large-scale RL is expensive and works best on strong base models. Distillation lets everyone else benefit from it.

## Distilling a model for your own task

The common production use isn't building a general model. It's replacing an expensive model on **one narrow, high-volume task**: classification, extraction, routing, summarizing a specific document type. The recipe:

1. **Collect real inputs.** Use inputs that look like production traffic, not synthetic prompts that look like your idea of it. Distribution mismatch is the most common way distilled models disappoint.
2. **Generate teacher outputs** with your best model and a carefully engineered prompt. Include reasoning if the task benefits from it.
3. **Filter hard.** Drop outputs that fail validation (schema, tests, rules) or disagree with known labels. The student copies the teacher's mistakes as faithfully as its successes.
4. **Fine-tune a small student**, often with LoRA, on the filtered pairs. A few thousand high-quality examples can be enough for a narrow task.
5. **Evaluate against the teacher** on held-out real data with the same metrics. Track the cost, latency and quality trade-off explicitly, for example "94% of teacher accuracy at 8% of the cost".
6. **Keep a fallback.** Route low-confidence or unusual inputs to the teacher, and refresh the student as traffic drifts.

## Limits and caveats

- **Students inherit blind spots.** A student rarely exceeds its teacher on the distilled task, and it copies the teacher's biases and errors.
- **Narrow students stay narrow.** A model distilled for invoice extraction won't be good at anything else, and can get worse at general tasks it used to handle.
- **Licensing and terms matter.** Many commercial model terms restrict using outputs to train competing models. Check before distilling from an API model. Open-weight teachers with permissive licences avoid the question.
- **Measure on real traffic.** Benchmark parity doesn't guarantee parity on your inputs.

## In short

Distillation trains a small student to imitate a large teacher. Classic distillation matches softened probability distributions, LLM distillation fine-tunes on teacher-generated outputs and, increasingly, reasoning traces. The evidence is strong: DistilBERT kept 97% of BERT's performance at 60% higher speed, and DeepSeek-R1's SFT-only students beat RL applied directly to a 32B base. For your own tasks, distill from real inputs, filter teacher outputs rigorously, evaluate against the teacher, and keep a fallback for what the student can't handle.
