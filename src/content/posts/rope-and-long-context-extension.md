---
title: "How LLMs know word order: rotary position embeddings and stretching the context window"
dek: "Attention on its own has no idea which token came first. Most modern LLMs fix that with rotary position embeddings (RoPE), which rotate queries and keys by an angle proportional to position. That design also explains why models break past their training length, and how Position Interpolation and YaRN extend context to 32k and 128k tokens with little extra training."
date: 2026-06-17
topic: ai-models
tags: [transformers, rope, long-context, llm, attention]
takeaways:
  - "RoPE rotates each pair of query and key dimensions by position × a frequency (θᵢ = 10000^(−2(i−1)/d)), so the attention score between two tokens depends only on their relative distance."
  - "Past the trained length, rotation angles go out of the range the model has seen and attention scores blow up; Position Interpolation instead squeezes positions into the trained range and reached 32,768 tokens for LLaMA with about 1,000 fine-tuning steps."
  - "YaRN interpolates frequencies selectively (leaving high-frequency dimensions alone) and adds an attention temperature, extending Llama 2 to 128k context with roughly 10× fewer tokens and 2.5× fewer steps than earlier methods."
sources:
  - title: "RoFormer: Enhanced Transformer with Rotary Position Embedding"
    publisher: arXiv (Su et al., 2021)
    url: https://arxiv.org/abs/2104.09864
  - title: "Extending Context Window of Large Language Models via Positional Interpolation"
    publisher: arXiv (Chen et al., 2023)
    url: https://arxiv.org/abs/2306.15595
  - title: "YaRN: Efficient Context Window Extension of Large Language Models"
    publisher: arXiv (Peng et al., 2023)
    url: https://arxiv.org/abs/2309.00071
further:
  - title: "Lost in the Middle: How Language Models Use Long Contexts"
    publisher: arXiv (Liu et al., TACL)
    url: https://arxiv.org/abs/2307.03172
---

Self-attention compares every token with every other token, and on its own it's **order-blind**: "dog bites man" and "man bites dog" contain the same tokens, so without extra information attention can't tell them apart. Transformers need **position information**, and the way most modern LLMs provide it, **rotary position embeddings (RoPE)**, also explains one of their best-known limits: models fall apart past the context length they were trained on.

## From added vectors to rotations

The original Transformer **added** a sinusoidal position vector to each token embedding. Later models learned position vectors instead. Both encode **absolute** position: "this is token 512". But what attention usually needs is **relative** position: "this token is 3 before that one".

**RoPE** (Su et al., *RoFormer*, 2021) gets relative position out of absolute encoding with a neat trick. Instead of adding anything, it **rotates** the query and key vectors:

- Split each query and key vector into pairs of dimensions.
- Rotate pair *i* of a token at position *m* by the angle **m·θᵢ**, where θᵢ = 10000^(−2(i−1)/d). Early pairs rotate quickly (high frequency) and later pairs slowly (low frequency).
- Compute attention as usual.

Because rotations compose, the dot product between a query at position *m* and a key at position *n* depends only on the **difference n − m**. Absolute positions go in, and relative position comes out of the attention score. The paper also shows a **long-term decay** property: the interaction between tokens tends to weaken as their distance grows, which matches the intuition that distant tokens are usually less related.

RoPE adds no parameters, works with any sequence length in principle, and was adopted widely in open LLMs, LLaMA among them.

## Why models break past their training length

"Any length in principle" isn't "any length in practice". During training, a model with a 4,096-token window only ever sees rotation angles up to 4,095·θᵢ. Push it to position 10,000 and the low-frequency dimensions rotate to angles it has **never seen**. The model has no learned behaviour for them.

Chen et al. (*Position Interpolation*, 2023) showed that this kind of extrapolation can produce **catastrophically high attention scores**, and the model's output degrades quickly, usually as soon as you pass the trained length.

## Position Interpolation: squeeze, don't stretch

The fix in Position Interpolation (PI) is simple: rather than extending positions beyond the trained range, **scale them down** to fit inside it. To run a 4k-trained model at 32k, divide every position index by 8: position 32,000 is treated like position 4,000, and neighbouring tokens are 1/8 of a position apart.

Interpolated angles stay in the range the model knows, and the authors argue the error bound is about **600× smaller** than extrapolation's. With only about **1,000 fine-tuning steps**, they extended LLaMA models (7B to 65B) to **32,768 tokens**, with good results on passkey retrieval, language modelling and long-document summarization, and reasonable quality kept on short inputs. The architecture is unchanged.

The cost: squeezing positions uniformly also squeezes the **high-frequency dimensions**, which the model uses to tell nearby tokens apart. Local resolution suffers.

## YaRN: interpolate selectively

**YaRN** (Peng et al., 2023) builds on a line of community work ("NTK-aware" interpolation, "Dynamic NTK" and "NTK-by-parts") that took that loss of high-frequency information into account:

- **Don't interpolate everything.** Dimensions whose wavelengths are short relative to the context (high frequency, encoding local order) are left alone. Long-wavelength dimensions are interpolated. Those in between are blended with a ramp.
- **Add an attention temperature.** The authors observed that scaling the logits before the attention softmax has a uniform effect on perplexity, and YaRN includes this scaling to compensate for longer contexts.

The result: YaRN needs about **10× fewer tokens** and **2.5× fewer training steps** than previous methods, and extended **Llama 2** 7B and 13B to **128k** context windows (scale factors 16 and 32), even extrapolating beyond the length of its fine-tuning data. Variants of these techniques show up in the configuration of many open-weight long-context models, often as a "rope scaling" setting.

## What this means in practice

- **Advertised context isn't uniform quality.** Extension techniques make long inputs *work*, but models often use information near the start and end of a long context better than information in the middle. Test retrieval at the positions and lengths you actually use.
- **Check the scaling config.** When serving an open-weight model, the RoPE scaling settings (type, factor, original max positions) must match what the model was trained with. A mismatch quietly degrades quality without any error.
- **Caching interacts with scaling.** The YaRN paper notes that with dynamic scaling, keys should be cached *before* applying rotary embeddings, because every token's rotation changes when the scale factor changes.
- **Longer context still costs.** Position tricks don't change attention's compute and KV-cache memory, which grow with length. Retrieval and context management are often cheaper than filling a huge window.

## In short

RoPE encodes position by rotating query and key dimensions at different frequencies, so attention depends on relative distance. Models fail past their trained length because unseen rotation angles break attention. Position Interpolation squeezes positions into the trained range and reached 32k tokens with about 1,000 fine-tuning steps. YaRN interpolates only the low-frequency dimensions and adds an attention temperature, reaching 128k with far less training. Long context works, but verify quality at the lengths you use and match the model's scaling config exactly.
