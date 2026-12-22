---
title: "How mixture-of-experts routing works: top-k gates, expert capacity and load balancing"
dek: "Llama 4, DeepSeek-V3 and Mixtral all run only a fraction of their weights per token. Here is what the router actually does, why unbalanced experts drop tokens, the Switch Transformer balancing loss, DeepSeek's bias trick, and a small simulation that shows each one."
date: 2025-04-14
topic: ai-models
tags: [llm, moe, inference, transformers, gpu]
takeaways:
  - "An MoE layer replaces one feed-forward block with many experts plus a router that sends each token to the top-k of them; total parameters grow, compute per token doesn't."
  - "Experts have a fixed capacity per batch; when the router favours a few experts, tokens overflow and skip the layer, so balance is a quality problem, not only a speed one."
  - "Switch Transformers balance with an auxiliary loss; DeepSeek-V3 instead adds a per-expert bias that only affects which experts are picked, adjusted after every step."
sources:
  - title: "Switch Transformers: Scaling to Trillion Parameter Models with Simple and Efficient Sparsity"
    publisher: arXiv (Fedus, Zoph, Shazeer)
    url: https://arxiv.org/abs/2101.03961
  - title: "Mixtral of Experts"
    publisher: arXiv (Mistral AI)
    url: https://arxiv.org/abs/2401.04088
  - title: "DeepSeek-V3 Technical Report"
    publisher: arXiv (DeepSeek-AI)
    url: https://arxiv.org/abs/2412.19437
  - title: "The Llama 4 herd: The beginning of a new era of natively multimodal AI innovation"
    publisher: Meta AI
    url: https://ai.meta.com/blog/llama-4-multimodal-intelligence/
---

When Meta released Llama 4 on 5 April 2025, the headline numbers were odd at first glance. **Scout: 17B active parameters, 16 experts, 109B total. Maverick: 17B active, 128 experts, 400B total.** Two models of very different size cost about the same to run per token. That's mixture-of-experts (MoE), and it's now the default design for large open models: Mixtral, DeepSeek-V3 and Llama 4 all use it.

This post explains the moving parts (the router, top-k selection, expert capacity and load balancing) with a small simulation you can run.

## The idea

In a dense transformer, every token goes through the same feed-forward network (FFN) in each layer. In an MoE layer, that FFN is replaced by **N expert FFNs** and a small **router**: a linear layer that scores each token against each expert. The token goes to the top-k experts, and their outputs are combined using the router's weights:

```text
scores   = softmax(x · W_router)                 # one probability per expert
chosen   = top_k(scores)                         # e.g. k = 1 or 2
gates    = scores[chosen] / sum(scores[chosen])  # renormalised weights
output   = Σ gates[i] · Expert_i(x)              # only k experts run
```

Total parameters grow with N, but compute per token grows only with k. Some concrete designs:

| Model | Experts per MoE layer | Active per token |
|---|---|---|
| Switch Transformer | many | 1 (top-1) |
| Mixtral 8x7B | 8 | 2 (47B total, about 13B active) |
| DeepSeek-V3 | 256 routed + 1 shared | 8 routed + the shared one |
| Llama 4 Maverick | 128 routed + 1 shared | 1 routed + the shared one, in alternating layers |

A *shared expert* sees every token and holds common knowledge, so the routed experts can specialise. Llama 4 also alternates dense and MoE layers.

## Why balance matters: expert capacity

Experts run on accelerators in parallel, often on different devices, and they need fixed-size buffers. So each expert gets a **capacity**, the number of token slots it can take per batch. The Switch Transformer paper defines it as:

```text
expert capacity = (tokens per batch / number of experts) × capacity factor
```

(With top-k routing there are k assignments per token, so multiply the tokens by k.) If the router sends more tokens to an expert than its capacity, the extras are **dropped**: the paper says computation is skipped and the token passes to the next layer through the residual connection, as if the layer weren't there. A bigger capacity factor drops fewer tokens but wastes memory and compute on padding when the load is even.

Here's a simulation: 4,096 tokens, 16 experts, top-2, and a router that slightly favours expert 0, as an untrained or drifting router might:

```python
def route(logits, k, capacity_factor, bias=None):
    T, N = logits.shape
    probs = softmax(logits)
    select = probs + (bias if bias is not None else 0)   # bias changes WHICH experts
    topk = np.argsort(-select, axis=1)[:, :k]
    capacity = int(np.ceil(T * k / N * capacity_factor))
    load = np.zeros(N, int); dropped = 0
    for t in range(T):
        for e in topk[t]:
            if load[e] < capacity: load[e] += 1
            else: dropped += 1
    return load, dropped, topk
```

| Capacity factor | Slots per expert | Assignments dropped |
|---|---|---|
| 1.0 | 512 | 7.0% |
| 1.25 | 640 | 3.9% |
| 2.0 | 1,024 | 0.0% |

The busiest expert got 1.87× the average load. Doubling every buffer to absorb one hot expert is expensive, so the better fix is to keep the router balanced.

## Fix 1: an auxiliary loss (Switch Transformers)

Switch Transformers add a loss for each MoE layer during training:

```text
loss_aux = α · N · Σ_i f_i · P_i

f_i = fraction of tokens dispatched to expert i      (from the argmax; not differentiable)
P_i = mean router probability given to expert i      (differentiable)
```

Under perfectly uniform routing both are 1/N and the sum is 1/N, so multiplying by N gives 1. The loss pushes the router to spread probability, through `P`, especially where tokens actually pile up, through `f`. The paper used **α = 10⁻²**: large enough to balance, small enough not to fight the main language-modelling loss. It also computes the router's softmax in float32 for stability while the rest of the model runs in bfloat16.

The catch is that the auxiliary loss is a second objective. Too strong, and it pushes the model to route for balance rather than quality.

## Fix 2: a bias that only affects selection (DeepSeek-V3)

DeepSeek-V3 drops the auxiliary loss as the main tool (it keeps only a tiny sequence-level one) and uses **auxiliary-loss-free balancing**:

- Each expert has a bias `b_i` that's added to its score **only to choose the top-k**. The gate weight that scales the expert's output still comes from the original score.
- After each training step, an overloaded expert's bias goes down by γ and an underloaded one's goes up by γ.

Because the bias never enters the output computation, it steers traffic without distorting what the model learns. The report says DeepSeek-V3 drops no tokens in training. It also limits each token to experts on at most 4 nodes, to bound cross-node traffic.

Adding the same update to the simulation:

```python
bias, gamma = np.zeros(N), 0.002
for step in range(300):
    _, _, topk = route(logits, k, 99, bias)
    counts = np.bincount(topk.ravel(), minlength=N)
    bias -= gamma * np.sign(counts - counts.mean())
```

The busiest expert's load went from **1.87× the mean to 1.02×**, and at capacity factor 1.25 the drop rate fell from 3.9% to **0%**, without touching the gate weights.

## What this means when you run MoE models

- **Memory follows total parameters, compute follows active ones.** Maverick needs memory for 400B weights even though each token uses 17B. That's why MoE models suit multi-GPU servers, or quantisation and offloading on smaller machines.
- **Batching gets harder.** With a large batch, every expert is busy. With a batch of one, each layer loads a few experts' weights for one token, so single-user decoding is memory-bandwidth bound.
- **Expert parallelism means all-to-all communication.** Tokens are sent to the devices holding their experts and the results sent back. Node-limited routing, as in DeepSeek-V3, exists to cap that traffic.
- **Fine-tuning can unbalance the router.** If you fine-tune an MoE model on narrow data, watch per-expert load. A collapsed router quietly wastes most of the model.

## In short

An MoE router picks a few experts per token, so models can grow far larger without costing more per token. Experts have finite capacity, so an unbalanced router drops tokens. Switch Transformers fix it with an auxiliary loss. DeepSeek-V3 nudges a selection-only bias after every step, which balances load without bending the training objective.
