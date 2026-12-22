---
title: "Diffusion language models: generating text by unmasking instead of one token at a time"
dek: "Almost every LLM writes left to right, one token per forward pass. Diffusion language models instead start from a fully masked response and fill it in over a number of parallel denoising steps, trading the number of steps against quality. This post explains masked diffusion training and sampling, what LLaDA and Mercury showed, where diffusion helps (speed, infilling, bidirectional context) and what still holds it back."
date: 2026-12-02
topic: ai-models
tags: [diffusion-models, llm-architecture, inference, text-generation, research]
takeaways:
  - "Masked diffusion LMs train a bidirectional Transformer to predict randomly masked tokens at every masking ratio, and generate by starting from all masks and predicting many tokens per step, re-masking the least confident ones."
  - "LLaDA 8B, trained from scratch on 2.3T tokens, performed comparably to autoregressive baselines on the same data and handled the reversal curse better; Mercury Coder reported over 1,000 tokens per second on H100s at quality comparable to speed-optimized models."
  - "The step count is a direct speed-quality knob, and parallel generation suits latency-sensitive coding and infilling, but generation length must be chosen up front and KV caching, RL alignment and serving tooling are less mature than for autoregressive models."
sources:
  - title: "Large Language Diffusion Models (LLaDA)"
    publisher: arXiv (Nie et al., 2025)
    url: https://arxiv.org/abs/2502.09992
  - title: "Simple and Effective Masked Diffusion Language Models"
    publisher: arXiv (Sahoo et al., 2024)
    url: https://arxiv.org/abs/2406.07524
  - title: "Mercury: Ultra-Fast Language Models Based on Diffusion"
    publisher: arXiv (Inception Labs, 2025)
    url: https://arxiv.org/abs/2506.17298
---

A standard LLM is **autoregressive**: it predicts the next token, appends it, and runs again. A 500-token answer takes 500 sequential forward passes, each mostly limited by memory bandwidth rather than compute, which is why so much inference engineering (batching, speculative decoding, quantization) exists to make decoding cheaper.

**Diffusion** models, which dominate image generation, work differently: start from noise and refine the whole output over a number of steps. For years, applying that to text lagged far behind autoregressive models. Recent work closed much of the gap.

## From image diffusion to masked text diffusion

Image diffusion adds Gaussian noise to pixels and learns to remove it. Text is discrete, so the most successful approach for language uses **masking** as the noise:

- **Forward process:** take a training sequence and replace each token with a `[MASK]` token independently with probability *t*, where *t* is drawn **uniformly between 0 and 1**. At *t* = 1 everything is masked.
- **Model:** a Transformer, the **mask predictor**, sees the partially masked sequence and predicts the original token at every masked position, **all at once**.
- **Loss:** cross-entropy **only on the masked tokens**, weighted by 1/*t*. LLaDA's paper notes this objective is an upper bound on the negative log-likelihood, which gives the method a principled grounding as a generative model.

Sahoo et al. (2024) showed this "simple masked diffusion" works much better than earlier results suggested. Their simplified objective is a mixture of classic **masked language modeling** losses, the BERT-style objective, and with modern training practice masked diffusion models approached autoregressive perplexity.

One architectural difference stands out: there's **no causal mask**. As LLaDA's authors point out, the model sees the entire input, left and right, when predicting any position.

## How generation works

Sampling runs the process in reverse:

1. Start with the prompt followed by a response of **fixed length**, entirely masked.
2. Run the model once: it predicts a token for **every** masked position.
3. Keep some predictions and **re-mask** the rest. LLaDA uses **low-confidence remasking**: the predictions the model is least sure about go back to `[MASK]`.
4. Repeat until no masks remain, then discard anything after the end-of-sequence token.

The **number of steps** is a hyperparameter, and it's the key knob: fewer steps means more tokens decided per forward pass and faster generation, while more steps generally means higher quality. LLaDA's paper describes this as a natural trade-off between efficiency and sample quality.

LLaDA also supports **semi-autoregressive** (block) sampling: generate the response block by block, left to right, running diffusion within each block. That recovers some of the left-to-right structure while keeping parallelism inside blocks.

## What LLaDA showed

**LLaDA** (Nie et al., 2025) scaled masked diffusion to a full LLM pipeline: pre-training an **8B** model from scratch on **2.3 trillion** tokens (0.13 million H800 GPU hours), then supervised fine-tuning on 4.5 million pairs.

- The base model **surpassed LLaMA 2 7B** on nearly all of 15 standard zero- and few-shot tasks and performed **on par with LLaMA 3 8B**, showing that in-context learning isn't unique to autoregressive models.
- Against autoregressive baselines the authors trained on the **same data**, it scaled comparably up to 10²³ FLOPs on six tasks including MMLU and GSM8K.
- After SFT it followed instructions well, including in multi-turn dialogue.
- It addressed the **reversal curse** (models trained on "A is B" failing to answer "what is B?"), outperforming GPT-4o on a reversal poem-completion task. Bidirectional context makes the direction of a relationship matter less.

## What Mercury showed: speed

**Mercury** from Inception Labs (2025) is a commercial-scale diffusion LLM family, starting with **Mercury Coder** for code. The model is a Transformer trained to predict **multiple tokens in parallel**, generating in a **coarse-to-fine** manner. The report argues this makes better use of GPUs: more work per forward pass means higher arithmetic intensity than one-token-at-a-time decoding.

Reported results, from independent evaluation by Artificial Analysis on H100 GPUs:

- **Mercury Coder Mini: 1,109 tokens/second**. **Small: 737 tokens/second**.
- Up to **10× faster on average** than speed-optimized frontier models at comparable quality.
- On Copilot Arena, at the time of the report, it ranked second on quality and was the fastest model overall.

The report highlights latency-sensitive, decode-heavy uses: coding assistants, agentic workloads, chain-of-thought reasoning and edge deployment.

## Where diffusion fits

**Strengths:**

- **Latency.** Many tokens per forward pass, with the step count as an explicit speed-quality dial.
- **Infilling and editing.** Bidirectional context makes filling a gap in the middle of a document or function natural, since the model sees both sides.
- **Global structure.** The whole output is refined together rather than committed to left to right, which helps with tasks like the reversal curse.

**Open problems**, several of which LLaDA's authors list themselves:

- **Generation length must be chosen up front.** LLaDA was largely insensitive to this setting, but an adaptive length would be more efficient.
- **Serving machinery is immature.** LLaDA used no **KV cache** or similar system optimizations. With bidirectional attention, caching is less straightforward than in causal models, and most production serving stacks are built around autoregressive decoding.
- **Alignment.** LLaDA hadn't undergone **reinforcement learning** alignment, a standard and crucial step for autoregressive chat models.
- **Scale.** Diffusion LLMs so far are smaller and trained on less data than leading autoregressive models, so how they compare at frontier scale is still an open question.

## Should you care?

If you're building products: diffusion LLMs are worth evaluating where **latency** dominates and outputs are moderate in length, such as code completion, edits and infilling, short structured outputs, and high-volume agent steps. Measure quality on your own tasks at different step counts, as you would any speed-quality trade-off.

If you're following the field: diffusion shows that the left-to-right, one-token-per-step design is a **choice**, not a requirement for language modeling. Expect hybrids, such as block diffusion and autoregressive models drafting multiple tokens, to keep blurring the line.

## In short

Diffusion language models replace next-token prediction with iterative unmasking: a bidirectional Transformer learns to predict masked tokens at every masking ratio, and generation starts from a fully masked response, filling in many tokens per step and re-masking low-confidence ones. LLaDA showed an 8B diffusion model trained on 2.3T tokens can match autoregressive baselines and handle the reversal curse better. Mercury showed over 1,000 tokens per second for code at competitive quality. Fixed output length, immature caching and serving, missing RL alignment and smaller scale are the main gaps.
