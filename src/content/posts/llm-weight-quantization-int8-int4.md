---
title: "How LLM weight quantization works: int8, int4, group scales and activation-aware scaling, measured"
dek: "4-bit weights let a model run in a quarter of the memory, but naive 4-bit rounding made a layer's output 22% wrong in this experiment, and outliers pushed it to almost 100%. Group-wise scales and AWQ-style activation scaling brought it down to 7.6%. Here is the arithmetic behind the GGUF and AWQ files you download."
date: 2026-04-20
topic: ai-models
tags: [quantization, llm, inference, gpu, local-models]
takeaways:
  - "Quantization stores each weight as a small integer times a shared scale; error comes from how coarse the grid is and from how many weights share one scale."
  - "One large value stretches the scale for everything that shares it, so smaller groups (per column, or 128 weights) matter far more at 4 bits than at 8."
  - "What matters is the error in the layer's output, not the weights: AWQ protects the channels that see large activations by scaling them before rounding."
sources:
  - title: "LLM.int8(): 8-bit Matrix Multiplication for Transformers at Scale"
    publisher: NeurIPS 2022 (Dettmers et al.)
    url: https://arxiv.org/abs/2208.07339
  - title: "GPTQ: Accurate Post-Training Quantization for Generative Pre-trained Transformers"
    publisher: ICLR 2023 (Frantar et al.)
    url: https://arxiv.org/abs/2210.17323
  - title: "AWQ: Activation-aware Weight Quantization for LLM Compression and Acceleration"
    publisher: MLSys 2024 (Lin et al.)
    url: https://arxiv.org/abs/2306.00978
further:
  - title: "llama-quantize (quantization types and bits per weight)"
    publisher: llama.cpp on GitHub
    url: https://github.com/ggml-org/llama.cpp/blob/master/tools/quantize/README.md
---

A 70-billion-parameter model in 16-bit floats needs about 140 GB just for weights. In 4 bits it needs about 35 GB plus a little overhead, which is the difference between a server rack and a workstation. That's why most local models ship as quantized files with names like `Q4_K_M`, `AWQ` or `GPTQ-int4`.

Quantization is lossy compression, and the interesting part is *where* the loss goes. This post measures it on one layer.

## The basic operation

Symmetric round-to-nearest quantization picks a **scale** `s` for a block of weights and stores each weight as an integer:

```text
s     = max(|w|) / qmax          qmax = 127 for int8, 7 for int4
q     = clip(round(w / s), -qmax-1, qmax)
w_hat = q * s                    (dequantized at inference time)
```

Two things decide the error. **Bits** decide how fine the grid is: int8 has 256 levels, int4 only 16. **Grouping** decides how many weights share one scale. A larger group needs fewer scales, but one big value stretches the grid for every weight in the group.

## The experiment

One linear layer, `Y = X·W`, with a 4096 × 4096 weight matrix and 512 input vectors. The data is synthetic, but shaped like the problem the papers describe:

- `W` is Gaussian, and in a second variant 200 random weights (0.001%) are 20× larger.
- `X` has 8 of its 4,096 input channels 50× larger than the rest. That's the "emergent outlier features" pattern LLM.int8() reported in large transformers.

The metric is relative error in the **layer output**, `‖X·Ŵ − X·W‖ / ‖X·W‖`. That's what the next layer sees.

| Method | Output error | With weight outliers |
|---|---|---|
| int8, one scale per tensor | 1.21% | 11.08% |
| int8, per output column | 0.87% | 1.33% |
| int4, one scale per tensor | 22.16% | **99.86%** |
| int4, per output column | 15.67% | 20.82% |
| int4, groups of 128 | 11.65% | 11.78% |
| int4, groups of 128 + activation-aware scaling | **7.55%** | **7.62%** |

## What the numbers say

**8 bits is forgiving, 4 bits isn't.** With int8, even a single scale for the whole matrix gave about 1% error. With int4, the same approach gave 22%. That's why LLM.int8() could run 175B-parameter models in 8 bits "without any performance degradation", while 4-bit methods need more care.

**Outliers wreck shared scales.** Adding 200 large weights, out of 16.7 million, took per-tensor int4 from 22% to 99.86% error: essentially noise. The outliers set the scale, so almost every normal weight rounded to zero. Per-column scales confined the damage to the columns containing an outlier. Groups of 128 confined it further: with outliers the error barely moved (11.65% to 11.78%).

**The cost of grouping is small.** For this matrix, fp16 is 33.6 MB, int8 is 16.8 MB, and int4 with one fp16 scale per 128 weights is 8.7 MB. The scales add about 3% to the int4 size. That's why group-wise 4-bit is the default in GPTQ and AWQ checkpoints, and why llama.cpp's formats store a scale per small block of weights: its `Q8_0` is listed at 8.5 bits per weight, not 8.

## Activation-aware scaling

Weight error doesn't matter equally everywhere. An error in a weight that multiplies a channel with huge activations is amplified 50× in the output. AWQ's insight is to pick salient weights by looking at the **activations, not the weights**: the paper finds that protecting only 1% of salient weights greatly reduces quantization error.

Instead of keeping those weights in higher precision, AWQ scales them *up* before quantization and folds the inverse scale into the preceding operation. That makes the scaling an exact transformation in full precision. In my simplified version:

```python
a = np.abs(X).mean(0)                    # average activation size per input channel (calibration data)
s = (a / a.mean()) ** 0.5                # bigger scale for busier channels
W_hat = quantize(W * s[:, None], bits=4, group=128) / s[:, None]
```

Salient rows get more of the integer range, so their relative rounding error shrinks. Quiet rows give some up, but their errors are multiplied by small activations. That cut output error from 11.65% to 7.55%, with no retraining and no backpropagation. The paper stresses that AWQ needs neither, and searches the exponent per layer rather than fixing it at 0.5 as I did.

**GPTQ** takes another approach to the same goal. It quantizes weights one at a time and uses approximate second-order information (how the layer's output depends on each weight, estimated from calibration inputs) to adjust the not-yet-quantized weights and compensate for each rounding error. The paper reports quantizing a 175B model to 3–4 bits in about four GPU hours with negligible accuracy loss.

## Reading quantized model files

- **Bits and group size** come first. `int4, group 128` is the common default. Smaller groups are more accurate and slightly larger.
- **The method** (RTN, GPTQ, AWQ, or llama.cpp's k-quants and i-quants) says how weights were rounded. Calibration-based methods depend on representative calibration data.
- **Mixed precision is normal.** Sensitive tensors are often kept at higher precision, and scales add overhead. llama.cpp's quantize README lists `Q4_K_M` at 4.89 bits per weight for Llama 3.1 8B, not 4.
- **Measure on your task.** Perplexity on a generic text set is a coarse signal. Run your own evals: code, maths and long-context tasks often degrade before chat quality does.
- **The KV cache is separate.** Weight quantization doesn't shrink the cache, which can dominate memory with long contexts. Cache quantization is its own setting.

## In short

Quantization replaces each weight with a small integer and a shared scale. At 8 bits, almost anything works. At 4 bits, how weights share scales decides the outcome: one outlier can wipe out a whole group, so use small groups. And because the next layer only sees outputs, the best methods weight their effort by activations (AWQ) or output sensitivity (GPTQ). In this layer, that took the error from 22% to 7.6% at the same 4 bits.
