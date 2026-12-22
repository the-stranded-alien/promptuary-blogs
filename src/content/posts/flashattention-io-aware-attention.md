---
title: "FlashAttention explained: why exact attention got fast by moving less memory"
dek: "Attention is the part of a transformer that grows quadratically with context, and for years the bottleneck wasn't arithmetic but memory traffic. FlashAttention computes exactly the same result while never writing the N×N attention matrix to GPU memory. This post explains the GPU memory hierarchy, tiling with an online softmax, recomputation in the backward pass, and what FlashAttention-2 and -3 changed."
date: 2026-07-31
topic: ai-models
tags: [attention, gpu, transformers, inference, training]
takeaways:
  - "Standard attention writes the N×N score and probability matrices to slow GPU HBM and reads them back; on modern GPUs that memory traffic, not the FLOPs, dominates runtime."
  - "FlashAttention tiles Q, K and V into blocks that fit in fast on-chip SRAM, computes softmax incrementally by rescaling running sums, and recomputes attention in the backward pass instead of storing it: exact results, extra memory linear in sequence length, and far fewer HBM accesses."
  - "FlashAttention-2 roughly doubled speed through better work partitioning (50–73% of A100 peak); FlashAttention-3 uses Hopper's asynchronous hardware and FP8 to reach up to 740 TFLOPs/s in FP16 on H100."
sources:
  - title: "FlashAttention: Fast and Memory-Efficient Exact Attention with IO-Awareness"
    publisher: arXiv (Dao et al., 2022)
    url: https://arxiv.org/abs/2205.14135
  - title: "FlashAttention-2: Faster Attention with Better Parallelism and Work Partitioning"
    publisher: arXiv (Dao, 2023)
    url: https://arxiv.org/abs/2307.08691
  - title: "FlashAttention-3: Fast and Accurate Attention with Asynchrony and Low-precision"
    publisher: arXiv (Shah et al., 2024)
    url: https://arxiv.org/abs/2407.08608
further:
  - title: "Online normalizer calculation for softmax"
    publisher: arXiv (Milakov and Gimelshein, 2018)
    url: https://arxiv.org/abs/1805.02867
  - title: "torch.nn.functional.scaled_dot_product_attention"
    publisher: PyTorch documentation
    url: https://docs.pytorch.org/docs/stable/generated/torch.nn.functional.scaled_dot_product_attention.html
---

Self-attention computes, for a sequence of N tokens with head dimension d:

```text
S = Q·Kᵀ / √d        (N × N scores)
P = softmax(S)       (N × N probabilities, row-wise)
O = P·V              (N × d output)
```

The N×N matrices are the problem. At 8K tokens, that's 64 million entries **per head, per layer**. Earlier efficiency research mostly tried to approximate attention with fewer FLOPs (sparse or low-rank variants). But as the FlashAttention paper observed, many of those methods didn't deliver wall-clock speedups and saw little adoption, because they focused on FLOPs and ignored the cost of **moving memory**.

FlashAttention (Dao et al., 2022) took the opposite approach: compute **exact** attention, but make it **IO-aware**.

## The GPU memory hierarchy

A GPU has two kinds of memory that matter here. The paper's A100 example:

- **HBM** (high-bandwidth memory): 40–80 GB at roughly 1.5–2.0 TB/s. Large, comparatively slow.
- **On-chip SRAM**: 192 KB per streaming multiprocessor across 108 SMs, at an estimated ~19 TB/s. About an order of magnitude faster, but orders of magnitude smaller.

Compute has grown faster than memory bandwidth, so many operations are **memory-bound**: they spend more time reading and writing HBM than doing arithmetic. Softmax, masking and dropout are like that.

A standard attention implementation runs as separate steps: compute S and **write it to HBM**, read it back for softmax, **write P**, read P back to multiply by V. For training, it also **keeps** P for the backward pass. The arithmetic is fast. The round trips of N×N matrices through HBM are what's slow, and they're also what limits memory and therefore context length.

## Tiling: never materialize the N×N matrix

FlashAttention fuses the whole computation into **one GPU kernel** that works on **blocks**:

1. Split Q, K and V into blocks sized to fit in SRAM.
2. Load a block of K and V into SRAM. For each block of Q, compute that tile of scores, apply softmax and multiply by V, all on-chip.
3. Accumulate into the output O, and write only O (N × d) back to HBM.

The difficulty is that **softmax needs the whole row**: each probability is exp(sᵢ) divided by the sum over all keys, and the row's maximum is subtracted for numerical stability. You don't know either until you've seen every block of K.

## The online softmax trick

The fix comes from **online softmax** (Milakov and Gimelshein, 2018): process the row in chunks while keeping two running statistics per query, the **maximum so far (m)** and the **sum of exponentials so far (ℓ)**, plus the unnormalized output accumulator. When a new block arrives with a larger maximum, rescale what you have:

```text
for each K/V block j:
    s      = q · K_jᵀ / √d
    m_new  = max(m, max(s))
    ℓ      = ℓ · exp(m − m_new) + Σ exp(s − m_new)
    acc    = acc · exp(m − m_new) + exp(s − m_new) · V_j
    m      = m_new
output = acc / ℓ
```

At the end, the result is **mathematically identical** to standard softmax attention. It isn't an approximation, only a reordering of the computation.

## The backward pass: recompute instead of store

Training needs P to compute gradients. Storing it costs N² memory and HBM traffic. FlashAttention instead stores only the **softmax normalization statistics** from the forward pass and **recomputes** the attention tiles on-chip during the backward pass. That adds FLOPs, but because recomputing from SRAM is cheaper than reading the N×N matrix from HBM, it's still faster. The extra memory needed becomes **linear** in sequence length instead of quadratic.

## Why it's faster, formally

The paper proves the IO cost. Standard attention needs Θ(Nd + N²) HBM accesses, while FlashAttention needs Θ(N²d²/M), where M is the SRAM size. With typical head dimensions (64–128) and around 100 KB of SRAM, d² is many times smaller than M, so FlashAttention makes **many times fewer** HBM accesses. The authors also show this is optimal across a range of SRAM sizes.

The measured results in the original paper:

- Up to **7.6×** faster attention computation on GPT-2.
- **15%** end-to-end training speedup on BERT-large versus the MLPerf 1.1 record, **3×** on GPT-2 at 1K context, and **2.4×** on Long-Range Arena.
- Longer context became trainable: the first transformer to beat chance on the Path-X (16K) and Path-256 (64K) tasks.

## FlashAttention-2: using the GPU better

The original reached only 25–40% of the A100's theoretical peak. **FlashAttention-2** (Dao, 2023) restructured the work:

- Fewer **non-matmul FLOPs**. Tensor cores make matrix multiplies far cheaper than other operations, so those matter disproportionately.
- **Parallelism across the sequence length**, not just batch and heads, which keeps the GPU busy for long sequences with small batches.
- Better partitioning of work **between warps**, reducing shared-memory communication.

The result was about **2× faster** than FlashAttention, at **50–73%** of A100 peak and up to 225 TFLOPs/s per GPU in end-to-end GPT training.

## FlashAttention-3: Hopper's asynchronous hardware

On H100, FlashAttention-2 reached only about 35% utilization. **FlashAttention-3** (Shah et al., 2024) used Hopper-specific features:

- **Overlapping data movement and compute**, using the asynchronous Tensor Cores and TMA (Tensor Memory Accelerator) with **warp specialization**: some warps load data while others compute.
- **Interleaving** block-wise matrix multiplies with softmax, so the slower exponentials overlap with tensor-core work.
- **FP8** support, using block quantization and incoherent processing to limit error.

It reports a **1.5–2.0×** speedup over FlashAttention-2 on H100, up to **740 TFLOPs/s** in FP16 (75% utilization), close to **1.2 PFLOPs/s** in FP8, and **2.6× lower numerical error** than a baseline FP8 attention.

## What it means for you

- **You're probably already using it.** PyTorch's `scaled_dot_product_attention` can dispatch to a FlashAttention-2 kernel (alongside a memory-efficient kernel and a plain fallback) and picks one automatically based on the inputs. Most serving engines and training frameworks use FlashAttention-style kernels.
- **Long context became affordable, but not free.** FlashAttention removes the quadratic *memory* and much of the IO cost. The FLOPs are still quadratic in sequence length, and the KV cache still grows linearly during generation, which is where techniques like PagedAttention, KV-cache compression and multi-head latent attention come in.
- **The lesson generalizes.** On modern accelerators, **count bytes moved, not just FLOPs**. Kernel fusion, tiling into fast memory and recomputation instead of storage apply well beyond attention.

## In short

Standard attention was slow because it shuttled N×N matrices through GPU HBM. FlashAttention computes exact attention in one fused kernel: it tiles Q, K and V into on-chip SRAM, uses an online softmax that rescales running maxima and sums, and recomputes attention in the backward pass instead of storing it. That cuts HBM accesses many-fold and makes extra memory linear in sequence length. FlashAttention-2 improved GPU utilization about 2×, and FlashAttention-3 used Hopper's asynchronous units and FP8 to push further. The deeper lesson: on modern hardware, memory traffic is often the real cost.
