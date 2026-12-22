---
title: "State space models and Mamba: linear-time sequence modeling, and why hybrids keep some attention"
dek: "Attention keeps every past token in a KV cache, which makes long contexts expensive. State space models compress the past into a fixed-size state instead, so generation costs the same at token 100 and token 100,000. This post explains how SSMs work, the selection mechanism that made Mamba competitive on language, the Mamba-2 link to attention, and why production hybrids like Jamba still keep a few attention layers."
date: 2026-10-14
topic: ai-models
tags: [state-space-models, mamba, architecture, long-context, transformers]
takeaways:
  - "Attention doesn't compress context (the KV cache grows with every token), while recurrent models carry a fixed-size state; SSMs are recurrent models that can also be trained efficiently in parallel."
  - "Mamba's key change is selection: making the SSM's parameters depend on the current token so it can choose what to keep or forget, plus a hardware-aware scan that keeps the expanded state in fast GPU SRAM; Mamba-3B matched Transformers twice its size."
  - "Pure SSMs can struggle with in-context learning and exact recall; Jamba found that interleaving one attention layer per eight restores it, while cutting the KV cache by 8x compared with a vanilla Transformer."
sources:
  - title: "Mamba: Linear-Time Sequence Modeling with Selective State Spaces"
    publisher: arXiv (Gu and Dao, 2023)
    url: https://arxiv.org/abs/2312.00752
  - title: "Transformers are SSMs: Generalized Models and Efficient Algorithms Through Structured State Space Duality"
    publisher: arXiv (Dao and Gu, 2024)
    url: https://arxiv.org/abs/2405.21060
  - title: "Jamba: A Hybrid Transformer-Mamba Language Model"
    publisher: arXiv (AI21 Labs, 2024)
    url: https://arxiv.org/abs/2403.19887
---

Transformers have a cost that grows with context. Each generated token attends to every earlier token, and the keys and values of all those tokens sit in the **KV cache**, which grows linearly with context length and dominates memory at long contexts. Several posts on this blog cover ways to shrink it: quantization, multi-head latent attention, paging.

**State space models** (SSMs) take a different route: don't keep the whole past at all. Compress it into a **fixed-size state**, so each new token costs the same no matter how long the sequence is.

## The core trade-off: to compress or not

The Mamba paper (Gu and Dao, 2023) frames sequence modeling around one problem: **compressing context into a smaller state**.

- **Attention** is effective and inefficient for the same reason: it **doesn't compress context at all**. Autoregressive inference stores the entire context in the KV cache, giving slow linear-time inference per token and quadratic-time training.
- **Recurrent models** are efficient because their state is **finite**: constant time per step at inference and linear-time training. But they're only as good as how well that state captures what matters.

The question is how to build a recurrent model whose state captures what matters.

## What a state space model is

An SSM maps an input sequence x to an output y through a hidden state h, with a linear recurrence:

```text
h_t = Ā · h_{t-1} + B̄ · x_t      (update the state)
y_t = C · h_t                    (read out)
```

Ā and B̄ come from **discretizing** a continuous-time system with a step size Δ. Each input channel gets its own state of size N, so the model's effective state is D × N per sequence.

Structured SSMs before Mamba (the S4 family) had a key property: **linear time invariance**. Δ, A, B and C were the **same at every step**. That allowed a trick: the whole recurrence can be computed as one long **convolution**, which trains in parallel on GPUs. At inference, you run it as a recurrence with constant cost per token. Training like a CNN, inferring like an RNN.

## Why that wasn't enough: selection

Time invariance is also the weakness. Mamba's authors test two synthetic tasks:

- **Selective copying:** remember certain tokens scattered among irrelevant ones.
- **Induction heads:** having seen "A B" earlier, output "B" the next time "A" appears, a mechanism linked to much of LLMs' in-context learning.

Both require deciding **based on content** what to keep. A time-invariant model applies the same transition to every token, so it can't choose to remember one token and ignore the next.

Mamba's fix is **selection**: make **Δ, B and C functions of the current input**. Now each token controls how strongly it's written into the state and how much of the old state is kept. A large Δ focuses on the current input and resets the state. A small Δ keeps the state and largely ignores the input. The paper notes the connection to the **gating** in classic RNNs like LSTMs and GRUs.

## Making selection fast

Selection breaks the convolution trick, since parameters now vary per step. Mamba compensates with a **hardware-aware algorithm** in recurrent mode, using three classical techniques:

- **Kernel fusion:** load parameters from GPU high-bandwidth memory (HBM) into fast on-chip SRAM, do discretization and recurrence there, and write only outputs back. The large D × N expanded state is **never materialized** in HBM.
- **Parallel scan:** a linear recurrence can be computed with a parallel prefix scan, so it isn't stuck being sequential.
- **Recomputation:** don't store intermediate states for the backward pass. Recompute them, the same idea FlashAttention uses.

The paper also observes that recurrent computation takes fewer FLOPs than the convolution for long sequences when N isn't too large.

The architecture itself is simple: a homogeneous block of selective SSM with gating, **without attention or even separate MLP blocks**.

## What it delivered

From the paper:

- About **5× higher inference throughput** than Transformers, with linear scaling in sequence length.
- Performance that keeps improving on real data up to **million-length sequences**.
- Strong results across language, audio and genomics, and on language, **Mamba-3B outperformed Transformers of the same size and matched Transformers twice its size**.

## Mamba-2: SSMs and attention are related

The follow-up, *Transformers are SSMs* (Dao and Gu, 2024), shows the two families are closely related. Both can be expressed through a class of structured matrices (semiseparable matrices), a framework the authors call **state space duality (SSD)**. Some forms of SSM and some forms of linear attention are two ways of computing the same thing.

The practical result is **Mamba-2**, whose core layer is a refinement of the selective SSM that is **2–8× faster**, because it is reformulated to use the GPU's matrix multiplication units (tensor cores), which the original scan doesn't, while staying competitive with Transformers on language modeling.

## The catch: in-context learning and recall

A fixed-size state must **forget** something. Tasks that need exact retrieval of arbitrary earlier content, such as copying a long passage or matching an output format shown in the prompt, are where attention's "keep everything" approach shines.

AI21's **Jamba** paper documents this. In ablations at 1.3B parameters, a pure Mamba model did well on perplexity and most benchmarks, but did **substantially worse** than attention on IMDB, QuAC and NarrativeQA. Looking closer, the Mamba model often **didn't follow the answer format** given in few-shot examples (answering something other than "Positive" or "Negative", for instance). The authors conjecture that without attention, it's hard for **in-context learning** to emerge, since induction heads are an attention mechanism.

Their fix was a **hybrid**.

## Hybrids: a little attention goes a long way

Jamba interleaves Transformer and Mamba layers and adds mixture-of-experts:

- The ratio of attention to Mamba layers could be **1:3 or 1:7** with virtually no performance difference, so they chose **1:7**, the more compute-efficient option.
- The hybrid performed **in-context learning** like a Transformer **even with only 1 of every 8 layers** being attention.
- Fewer attention layers means a smaller KV cache: Jamba targets an **8× smaller KV cache** than a vanilla Transformer. The released model supports **256K tokens** of context, and its MoE configuration fits in a single 80 GB GPU.
- With Mamba layers, they found explicit positional encodings like RoPE **unnecessary**.

The general lesson: the SSM layers do most of the cheap sequence mixing with constant memory, and a few attention layers supply precise retrieval and in-context learning.

## When the architecture matters to you

- **Long contexts:** fewer attention layers means a much smaller KV cache, which leaves memory for larger batches and longer documents.
- **Evaluate on your workload:** tasks that need exact recall from the prompt (copying, strict few-shot formats, long-document question answering) are where pure SSMs were weakest in Jamba's ablations, so test those directly.

## In short

Attention keeps everything in a growing KV cache. State space models compress the past into a fixed-size state, with linear-time training and constant per-token inference cost. Mamba made SSMs competitive on language by making the state updates input-dependent (selection) and computing them with a hardware-aware scan. Mamba-2 showed SSMs and attention are closely related and made the layer 2–8× faster. Because a fixed state struggles with exact recall and in-context learning, the strongest designs are hybrids like Jamba: mostly Mamba layers, with one attention layer in eight to bring that ability back.
