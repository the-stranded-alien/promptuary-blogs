---
title: "Prefill, decode and goodput: why LLM serving splits the two phases"
dek: "Every LLM request has two very different phases: a compute-heavy prefill that reads the prompt, and a memory-bound decode that writes the answer one token at a time. Running both on the same GPU makes them fight. This post explains TTFT, TPOT and goodput, and the two answers the field has converged on: chunked prefill and prefill/decode disaggregation."
date: 2026-05-13
topic: ai-models
tags: [llm-serving, inference, gpus, latency, vllm]
takeaways:
  - "Prefill processes the whole prompt in parallel and is compute-bound; decode generates one token per step per request and is memory-bandwidth-bound; they drive TTFT and TPOT respectively."
  - "Goodput, the request rate that still meets both TTFT and TPOT targets, is the metric that matters; raw throughput can rise while users wait longer."
  - "Chunked prefill (Sarathi-Serve) interleaves prompt chunks with decodes on one GPU; disaggregation (DistServe, Splitwise) runs the phases on separate GPUs and moves the KV cache between them, trading network transfer for independent tuning."
sources:
  - title: "DistServe: Disaggregating Prefill and Decoding for Goodput-optimized Large Language Model Serving"
    publisher: arXiv (Zhong et al., OSDI 2024)
    url: https://arxiv.org/abs/2401.09670
  - title: "Splitwise: Efficient generative LLM inference using phase splitting"
    publisher: arXiv (Patel et al., 2023)
    url: https://arxiv.org/abs/2311.18677
  - title: "Taming Throughput-Latency Tradeoff in LLM Inference with Sarathi-Serve"
    publisher: arXiv (Agrawal et al., 2024)
    url: https://arxiv.org/abs/2403.02310
further:
  - title: "Disaggregated Prefilling (experimental)"
    publisher: vLLM documentation
    url: https://docs.vllm.ai/en/latest/features/disagg_prefill.html
---

From the outside, an LLM request is one call: prompt in, text out. Inside the server it's two jobs with opposite characters, and much of the progress in LLM serving over the last two years has come from treating them differently.

## Two phases

**Prefill** processes the entire prompt. All prompt tokens go through the model in parallel, producing the **KV cache** (the attention keys and values for every token) and the first output token. It's large matrix-matrix work, so it saturates GPU **compute**. Its duration grows with prompt length.

**Decode** generates the rest of the output, **one token per step**. Each step reads all model weights and the request's KV cache to produce a single token. That's very little arithmetic per byte moved, so decode is bound by **memory bandwidth**, and the GPU's compute sits mostly idle unless many requests are batched together.

Splitwise (Patel et al.) summarizes it as a "compute-intensive prompt computation" phase and a "memory-intensive token generation" phase, with different latency, throughput, memory and power profiles.

## The metrics that follow

- **TTFT (time to first token)**: how long the user waits before anything appears. Dominated by queueing plus prefill.
- **TPOT (time per output token)**, also called inter-token latency: how smoothly text streams. Dominated by decode step time, which depends on batch size and on interference.
- **Throughput**: tokens or requests per second across the server.

Throughput alone is misleading. You can raise it by batching harder while TTFT and TPOT get worse for everyone. DistServe defines **goodput**: the maximum request rate per GPU at which requests still meet **both** a TTFT and a TPOT target. That's what capacity planning should use: how much traffic you can serve *within your latency SLOs*.

## The interference problem

Modern servers use continuous batching: new requests join the running batch every step. But when a new request's **prefill** runs, it takes a big chunk of GPU time in one go, and every request in the decode batch waits. Their TPOT spikes. Long prompts, such as RAG contexts, agent histories or documents, make it worse.

You end up trading one phase against the other. Prioritize prefills and TTFT is good but streaming stutters. Prioritize decodes and streaming is smooth but new requests wait. One GPU pool has one parallelism configuration, even though the phases would prefer different ones.

## Answer 1: chunked prefill

**Sarathi-Serve** (Agrawal et al., 2024) keeps both phases on the same GPUs but breaks the conflict up:

- **Chunked prefills** split a long prompt into roughly equal chunks.
- **Stall-free scheduling** builds each batch from ongoing decodes plus a prefill chunk, so new requests join *without pausing* running decodes.
- Batches stay **uniform** in cost, which also reduces pipeline bubbles when the model is split across GPUs.

The authors report 2.6× higher serving capacity than vLLM for Mistral-7B on one A100 under tail-latency constraints, and up to 5.6× end-to-end for Falcon-180B with pipeline parallelism. Chunked prefill has since become a standard scheduling option in mainstream serving engines. It's the first thing to enable before considering a more complex architecture.

## Answer 2: disaggregation

**DistServe** and **Splitwise** go further: run prefill and decode on **separate GPUs** (or machines).

1. A **prefill instance** processes the prompt and builds the KV cache.
2. The KV cache is **transferred** to a **decode instance**.
3. The decode instance generates the rest of the tokens, batched with other decodes, without prefill interruptions.

Benefits:

- **No interference.** Decode batches never stall behind a prefill, so TPOT is stable.
- **Independent tuning.** Each pool gets its own GPU count, batch size and parallelism, optimized for its own SLO.
- **Hardware fit.** Splitwise notes decode underuses compute and can run on cheaper, lower-power hardware.

Reported results: DistServe serves up to **7.4× more requests** or meets a **12.6× tighter SLO** than the systems it compares with, with over 90% of requests within latency targets. Splitwise reports **1.4× throughput at 20% lower cost**, or **2.35× throughput** at the same cost and power.

The cost is **moving the KV cache**. For long prompts it's large, so disaggregation depends on fast interconnects, and DistServe places phases with cluster bandwidth in mind. vLLM's documentation of its experimental disaggregated-prefill feature is a useful reality check: it lets you tune TTFT and inter-token latency **separately** and control tail latency, but it states plainly that it "DOES NOT improve throughput."

## Which one do you need?

- **Start with chunked prefill** and a sensible max batch size in your serving engine. It's cheap, built in, and fixes most TPOT spikes caused by long prompts.
- **Measure goodput, not throughput**: load test at increasing request rates, and find where p90 TTFT or p90 TPOT crosses your targets.
- **Consider disaggregation** when you run at scale with long prompts and strict, separate TTFT and TPOT targets, and you have the interconnect to move KV caches cheaply. It's operationally heavier: two pools, a transfer layer and routing between them.
- **Reduce prefill work anyway**: prompt caching and prefix reuse skip recomputing shared prefixes (system prompts, tool definitions, documents), which cuts TTFT whatever the architecture.

## In short

Prefill is compute-bound and sets TTFT. Decode is memory-bound and sets TPOT. Sharing a GPU makes them interfere, so measure goodput, the rate that meets both targets. Chunked prefill interleaves prompt chunks with decodes to smooth streaming on one pool. Disaggregation separates the phases entirely and ships the KV cache between them, buying independent tuning and stable latency at the cost of transfer bandwidth and operational complexity.
