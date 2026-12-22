---
title: "How LLM serving engines work: continuous batching, PagedAttention and chunked prefill"
dek: "A self-hosted model's cost and latency are decided less by the GPU than by how the serving engine schedules requests and manages KV-cache memory. This post explains the three ideas behind vLLM-style engines and the knobs that trade time to first token against throughput."
date: 2026-01-19
topic: ai-models
tags: [inference, vllm, gpu, kv-cache, performance]
takeaways:
  - "Continuous (iteration-level) batching lets requests join and leave the batch at every decoding step, so the GPU isn't held hostage by the longest request; Orca reported 36.9x throughput over FasterTransformer."
  - "PagedAttention stores the KV cache in fixed-size blocks like virtual-memory pages, removing fragmentation and over-reservation so more requests fit; vLLM reported 2-4x throughput gains."
  - "Chunked prefill splits long prompts so they don't stall ongoing decodes; max_num_batched_tokens trades time to first token against inter-token latency."
sources:
  - title: "Orca: A Distributed Serving System for Transformer-Based Generative Models"
    publisher: USENIX OSDI 2022 (Yu et al.)
    url: https://www.usenix.org/conference/osdi22/presentation/yu
  - title: "Efficient Memory Management for Large Language Model Serving with PagedAttention"
    publisher: SOSP 2023 (Kwon et al.)
    url: https://arxiv.org/abs/2309.06180
  - title: "Optimization and Tuning"
    publisher: vLLM documentation
    url: https://docs.vllm.ai/en/latest/configuration/optimization.html
---

Teams that self-host open-weight models are often surprised by how much the same GPU's output varies between serving stacks, from a few requests per second to dozens. The difference is mostly scheduling and memory management, the problems solved by **Orca** (OSDI 2022) and **vLLM** (SOSP 2023), whose ideas are now in nearly every serious inference engine.

## Two phases with different shapes

Each request has two phases:

- **Prefill:** process the whole prompt in one forward pass. Lots of tokens at once, compute-bound, fast per token. It determines **time to first token (TTFT)**.
- **Decode:** generate one token per forward pass, each step reading the model's weights and the request's growing **KV cache**. Memory-bandwidth-bound. It determines **inter-token latency (ITL)**.

Decode on its own uses a GPU poorly: one token per step can't keep thousands of cores busy. The fix is to **batch** many requests' decode steps into one forward pass, which raises the question of how to manage the batch.

## Idea 1: continuous batching

Classic request-level batching collects N requests, runs them together until *all* finish, then starts the next batch. With LLMs that's wasteful: one request wants 20 tokens and another 2,000, so the short one finishes early and its slot sits idle while new requests wait in the queue.

Orca's **iteration-level scheduling** makes decisions at every decoding step instead. Finished requests leave immediately and waiting requests join at the next iteration. Orca also introduced **selective batching**: batch the operations that benefit (the big matrix multiplies), and handle attention per request, since each request has a different length. On GPT-3 175B, Orca reported **36.9× higher throughput** than NVIDIA FasterTransformer at the same latency.

This is what people now call *continuous batching*, and it's why a good engine's throughput keeps rising with load until memory runs out.

## Idea 2: PagedAttention

Continuous batching moves the bottleneck to **memory**. Each active request needs a KV cache that grows with every token, and its final size is unknown in advance. Early systems reserved a contiguous chunk per request for the maximum possible length. The vLLM paper shows the waste that causes: **over-reservation** for tokens never generated, plus **fragmentation** between differently sized allocations. Wasted memory means fewer concurrent requests, and therefore smaller batches.

**PagedAttention** borrows the operating system's answer, virtual memory paging:

- The KV cache is split into fixed-size **blocks** (for example, 16 tokens each).
- Each request has a **block table** mapping its logical positions to physical blocks, which can be anywhere in GPU memory.
- Blocks are allocated only as tokens are generated, so waste is at most the unused part of the last block.
- Blocks can be **shared**: parallel samples from one prompt, or requests with a common prefix, point to the same physical blocks, with copy-on-write when they diverge.

The paper reports near-zero KV-cache waste and **2–4× higher throughput** than FasterTransformer and Orca at similar latency, with bigger gains for longer sequences, larger models and more complex decoding. Shared blocks are also the basis for **prefix caching**: a long system prompt shared by many requests is computed once and reused.

When memory still runs out, the engine **preempts** a request: it frees that request's blocks and later recomputes them (vLLM's default) or swaps them to CPU memory.

## Idea 3: chunked prefill

One more conflict: a long prompt's prefill is a big compute burst. If it runs as one step, every request currently decoding stalls until it finishes, and users see their streams freeze.

**Chunked prefill** splits long prefills into pieces that share each step with ongoing decodes. vLLM's docs describe the policy: decode requests are batched first, then remaining budget goes to pending prefills, and a prefill that doesn't fit is chunked automatically.

## The knobs that matter

From vLLM's tuning guide:

| Setting | Effect |
|---|---|
| `max_num_batched_tokens` | Token budget per step. **Lower** (around 2048) improves ITL, since fewer prefill tokens slow down decodes. **Higher** improves TTFT and throughput; the docs suggest above 8192 for throughput, especially with smaller models on large GPUs. |
| `max_num_seqs` | Maximum concurrent requests. Lower it if preemptions are frequent, since fewer sequences need less KV cache. |
| `gpu_memory_utilization` | How much GPU memory the instance may use; more memory means a larger KV cache. On CUDA and ROCm the docs advise leaving it unset unless you need headroom, because an explicit value caps everything the instance uses. |
| Preemption mode | `RECOMPUTE` by default; frequent preemption is a sign you're over capacity. |

## How to tune

1. **Decide what you're optimizing.** Interactive chat cares about TTFT and ITL percentiles. Batch jobs, such as evaluations or document processing, care about tokens per second per GPU.
2. **Load test with realistic shapes.** Prompt and output length distributions matter more than request counts. Replay real traffic where you can.
3. **Watch the engine's metrics:** KV-cache usage, queue length, preemptions, and TTFT and ITL percentiles.
4. **Tune one knob at a time.** If preemptions rise, reduce `max_num_seqs` or add memory. If ITL spikes when long prompts arrive, reduce `max_num_batched_tokens`. If TTFT is poor under load, raise it or add replicas.
5. **Use the cache you get for free.** Put shared content (system prompt, tool definitions) at the start of every request so prefix caching can reuse its blocks.

## In short

Modern LLM serving combines three ideas. Continuous batching schedules at every decoding step, so requests join and leave freely. PagedAttention stores the KV cache in shareable fixed-size blocks, which removes memory waste so batches can be bigger. Chunked prefill keeps long prompts from stalling everyone else's streams. Together they turn the same GPU into several times more served tokens, and the remaining tuning is a deliberate trade-off between time to first token and smooth generation.
