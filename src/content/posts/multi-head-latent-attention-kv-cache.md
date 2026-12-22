---
title: "Multi-head latent attention: how DeepSeek-V3 shrinks the KV cache without dropping heads"
dek: "Long contexts are limited by the key-value cache, not by weights. Here is how multi-head latent attention caches one small latent vector per token instead of full keys and values, why RoPE needed a workaround, and what it does to memory, worked through with numbers and code."
date: 2025-02-10
topic: ai-models
tags: [llms, deepseek, inference, attention, latency]
takeaways:
  - "MLA caches one 512-wide latent and one 64-wide RoPE key per token per layer, instead of a key and a value for every head."
  - "At DeepSeek-V3's size that is about 69 KiB per token in BF16, against roughly 3.8 MiB for full multi-head attention."
  - "The up-projections can be folded into the query and output projections, so decoding runs over the latent cache directly, much like multi-query attention."
sources:
  - title: "DeepSeek-V2: A Strong, Economical, and Efficient Mixture-of-Experts Language Model"
    publisher: arXiv (DeepSeek-AI)
    url: https://arxiv.org/abs/2405.04434
  - title: "DeepSeek-V3 Technical Report"
    publisher: arXiv (DeepSeek-AI)
    url: https://arxiv.org/abs/2412.19437
  - title: "DeepSeek-V3 config.json"
    publisher: Hugging Face (deepseek-ai)
    url: https://huggingface.co/deepseek-ai/DeepSeek-V3/raw/main/config.json
  - title: "vllm.model_executor.layers.attention.mla_attention"
    publisher: vLLM documentation
    url: https://docs.vllm.ai/en/v0.23.0/api/vllm/model_executor/layers/attention/mla_attention/
  - title: "GQA: Training Generalized Multi-Query Transformer Models from Multi-Head Checkpoints"
    publisher: arXiv
    url: https://arxiv.org/abs/2305.13245
  - title: "Fast Transformer Decoding: One Write-Head is All You Need"
    publisher: arXiv (Noam Shazeer)
    url: https://arxiv.org/abs/1911.02150
further:
  - title: "FlashMLA: Efficient Multi-head Latent Attention Kernels"
    publisher: GitHub (deepseek-ai)
    url: https://github.com/deepseek-ai/FlashMLA
---

DeepSeek-V3 and R1 are now the open-weight models everyone wants to serve, and the first thing people notice when they try is that a 671B-parameter model is somehow practical at long context. Part of the answer is mixture-of-experts: only 37B parameters are active per token. The other part, the one that decides how many users fit on a GPU at 128K tokens, is **multi-head latent attention (MLA)**.

This post explains what MLA caches, why it can skip rebuilding keys and values at decode time, and why rotary position embeddings needed a special path. Everything here comes from the DeepSeek-V2 paper, which introduced MLA, and the V3 report, which kept it.

## The problem: the KV cache, not the weights

During generation, every layer keeps the keys and values of every previous token so the new token can attend to them. With standard multi-head attention (MHA), that is two vectors of size `heads × head_dim` per token per layer. The weights are loaded once and shared by every request. The cache grows with each request's context length, so at long context it is what fills the GPU.

The older fixes cut the number of key-value heads:

- **Multi-query attention (MQA)** shares one key and one value head across all query heads. It is very small, and the original paper reports a small quality cost.
- **Grouped-query attention (GQA)** sits in between: a few key-value groups, each shared by several query heads. The GQA paper shows uptrained GQA gets close to MHA quality at close to MQA speed.

Both save memory by throwing away per-head keys and values. MLA keeps per-head keys and values in the computation, but stores them compressed.

## What MLA stores

For each token, MLA projects the hidden state `h_t` down to one small latent vector, and derives every head's key and value from it:

```text
c_t   = W_DKV · h_t          # the latent, d_c wide (512 in V3)   ← cached
k_t^C = W_UK  · c_t          # all heads' content keys
v_t   = W_UV  · c_t          # all heads' values
```

`W_DKV` is a down-projection shared by keys and values, and `W_UK`, `W_UV` are up-projections back to `heads × head_dim`. The latent is the only content part that has to be cached. Queries get a similar low-rank treatment (a 1536-wide latent in V3), but that saves activation memory during training, not cache.

### Why RoPE needed its own path

Rotary position embeddings (RoPE) rotate each key by an angle that depends on its position. If you applied RoPE to the up-projected keys, a position-dependent rotation would sit between the query and `W_UK`. The paper points out that this blocks the trick in the next section, because matrix multiplication doesn't commute and the prefix keys would have to be recomputed.

MLA's fix is **decoupled RoPE**: a separate, small key `k_t^R` carries position. It is computed straight from `h_t`, has RoPE applied, and is **shared across all heads**. Each head's query gets a matching RoPE part. The full key for head *i* is the concatenation:

```text
k_t,i = [ k_t,i^C ; k_t^R ]      # content part (128) + shared position part (64)
```

So per token and layer the cache holds `c_t` (512 values) and `k_t^R` (64 values). The V3 report says exactly that: during generation only these two need caching.

## How much smaller

The V2 paper gives the per-token cache as `(d_c + d_h^R) · layers` elements, which with its settings (`d_c = 4·d_h`, `d_h^R = d_h/2`) is about `4.5 · d_h · layers`. That's the same as GQA with only 2.25 groups. Here is the arithmetic at V3's real shape, which I checked against the published `config.json`: 61 layers, 128 heads of 128 dimensions, `kv_lora_rank` 512, `qk_rope_head_dim` 64, BF16.

```python
layers, heads, d_h, d_c, d_r, bytes_per = 61, 128, 128, 512, 64, 2
designs = {
    "MHA (128 KV heads)": 2 * heads * d_h * layers,
    "GQA (8 KV groups)":  2 * 8 * d_h * layers,
    "MQA (1 KV head)":    2 * 1 * d_h * layers,
    "MLA (d_c=512 + RoPE key 64)": (d_c + d_r) * layers,
}
ctx = 128 * 1024
for name, elems in designs.items():
    per_tok = elems * bytes_per
    print(f"{name:30} {per_tok/1024:8.1f} KiB/token  {per_tok*ctx/2**30:7.1f} GiB @128K")
```

```text
MHA (128 KV heads)               3904.0 KiB/token    488.0 GiB @128K
GQA (8 KV groups)                 244.0 KiB/token     30.5 GiB @128K
MQA (1 KV head)                    30.5 KiB/token      3.8 GiB @128K
MLA (d_c=512 + RoPE key 64)        68.6 KiB/token      8.6 GiB @128K
```

One 128K-token conversation needs about 8.6 GiB of cache with MLA, against 488 GiB with full MHA at the same head count. MQA is smaller still, but MLA keeps 128 distinct keys and values per token. The V2 paper reports a 93.3% smaller KV cache and 5.76× the maximum generation throughput compared with DeepSeek 67B. That's a comparison between two different models, so read it as direction, not as a controlled ablation.

## The absorption trick: never rebuild the keys

If decoding had to up-project every cached latent back into 128 keys and values on each step, the memory saving would cost a lot of compute. It doesn't, because of associativity. The attention score for head *i* is `q_iᵀ · (W_UK,i · c_j)`, which equals `(W_UK,iᵀ · q_i)ᵀ · c_j`. So you fold `W_UK` into the query once per step and score directly against the cached latents. On the output side, `W_UV` can be applied once, after the weighted sum, and folded into the output projection.

This is easy to check numerically for one head:

```python
import numpy as np
rng = np.random.default_rng(0)
d, d_h, d_c, T = 64, 16, 8, 5
W_dkv = rng.normal(size=(d_c, d))
W_uk  = rng.normal(size=(d_h, d_c))
W_uv  = rng.normal(size=(d_h, d_c))
h = rng.normal(size=(T, d))
q = rng.normal(size=d_h)

c = h @ W_dkv.T                                  # the cache

k, v = c @ W_uk.T, c @ W_uv.T                    # naive: rebuild K and V
s = k @ q / np.sqrt(d_h); p = np.exp(s - s.max()); p /= p.sum()
out_naive = p @ v

q_lat = W_uk.T @ q                               # absorbed: query into latent space
s2 = c @ q_lat / np.sqrt(d_h); p2 = np.exp(s2 - s2.max()); p2 /= p2.sum()
out_absorbed = W_uv @ (p2 @ c)

print(np.abs(out_naive - out_absorbed).max())    # ~1e-14
```

The two outputs match to floating-point error. The decoupled RoPE part is just added to the score, since `k^R` is cached as is.

The result is that decoding looks like **multi-query attention over a 576-wide key** (512 latent + 64 RoPE). Every head reads the same cached vectors. vLLM's MLA implementation describes exactly this split. Decode uses a "data-movement friendly" path that runs like MQA with a key width of `Lkv + R`, while prefill uses a "compute friendly" path that expands to ordinary multi-head attention, because then there are many query tokens to amortise the expansion.

## Trade-offs and practical notes

- **It is an architecture choice, not a serving flag.** You can't switch an existing GQA model to MLA at serve time. The model has to be trained (or converted and further trained) with the low-rank projections.
- **Decode becomes less memory-bound.** Reading 576 values per token for all 128 heads means far fewer bytes per generated token than MHA. That's also why DeepSeek published dedicated MLA kernels (FlashMLA) rather than relying on generic attention kernels.
- **The extra matmuls are real.** Absorbed queries are 512 wide per head instead of 128, so score computation does more arithmetic per cached byte. At long context the memory saving dominates. For short prompts it matters less.
- **Quantising the cache still applies.** The latent is just a tensor; FP8 KV caches and paged attention work the same way, with smaller pages.
- **MoE is the other half.** V3 routes each token to 8 of 256 routed experts plus 1 shared expert, so the per-token weight traffic is small too. MLA and MoE together are why such a large model is practical to serve.

## In short

MLA turns per-head keys and values into a cached 512-wide latent plus one shared 64-wide RoPE key. Associativity lets decoding work directly on that latent. If you are choosing a model for long-context serving, look at the KV cache bytes per token in its config before the parameter count. That number, not the weights, decides how many conversations fit on a GPU.
