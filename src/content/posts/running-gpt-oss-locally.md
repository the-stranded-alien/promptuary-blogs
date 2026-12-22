---
title: "Running gpt-oss on your own machine: MXFP4, the harmony format and what fits in 16 GB"
dek: "OpenAI's open-weight gpt-oss models run on a laptop or a single GPU. Here is why they fit, what the 4.25-bit MXFP4 format does to the weights, how the harmony chat format separates reasoning from answers, and the mistakes that make local deployments misbehave."
date: 2025-08-11
topic: ai-models
tags: [llms, inference, local-models, quantization, llm-api]
takeaways:
  - "gpt-oss-20b has 21B parameters but only 3.6B active per token, and its expert weights ship in MXFP4, so the checkpoint is 12.8 GiB."
  - "MXFP4 stores blocks of 32 four-bit floats with one shared 8-bit power-of-two scale: 4.25 bits per weight."
  - "The models expect the harmony format: reasoning goes in the analysis channel, which you never show users and usually drop from history."
sources:
  - title: "Introducing gpt-oss"
    publisher: OpenAI
    url: https://openai.com/index/introducing-gpt-oss/
  - title: "gpt-oss-120b & gpt-oss-20b Model Card"
    publisher: arXiv (OpenAI)
    url: https://arxiv.org/abs/2508.10925
  - title: "OpenAI harmony response format"
    publisher: OpenAI Cookbook
    url: https://developers.openai.com/cookbook/articles/openai-harmony
  - title: "openai/harmony"
    publisher: GitHub (OpenAI)
    url: https://github.com/openai/harmony
  - title: "Running gpt-oss Locally with Ollama"
    publisher: OpenAI Cookbook
    url: https://developers.openai.com/cookbook/articles/gpt-oss/run-locally-ollama
  - title: "OCP Microscaling Formats (MX) Specification, Version 1.0"
    publisher: Open Compute Project
    url: https://www.opencompute.org/documents/ocp-microscaling-formats-mx-v1-0-spec-final-pdf
---

On 5 August 2025 OpenAI released two open-weight reasoning models under Apache 2.0: **gpt-oss-120b** and **gpt-oss-20b**. The small one is meant to run in 16 GB of memory, which means a recent laptop or a single consumer GPU. This post explains why that works, what you trade for it, and the format details that decide whether your local setup behaves like the hosted one.

## Why a 21B model fits in 16 GB

Two design choices do most of the work.

**Mixture of experts.** The OpenAI announcement and model card give these figures:

| | gpt-oss-120b | gpt-oss-20b |
|---|---|---|
| Total parameters | 117B | 21B |
| Active per token | 5.1B | 3.6B |
| Layers | 36 | 24 |
| Experts (active per token) | 128 (4) | 32 (4) |
| Checkpoint size | 60.8 GiB | 12.8 GiB |
| Context | 128k | 128k |

Each token only passes through 4 experts, so per-token compute is like a 3.6B dense model. All experts still have to be in memory, though. That's where the second choice comes in.

**MXFP4 weights.** The expert weights, which are most of the parameters, are stored in MXFP4 at about 4.25 bits per parameter. Attention and the other layers stay at higher precision, which is why the checkpoint is 12.8 GiB rather than the roughly 10 GiB you'd get if everything were 4-bit.

## What MXFP4 actually is

MXFP4 comes from the Open Compute Project's Microscaling (MX) specification, written by AMD, Arm, Intel, Meta, Microsoft, NVIDIA and Qualcomm. A block of **32** values shares one **8-bit scale** (E8M0: a pure power of two), and each value is a **4-bit float** (E2M1: one sign bit, two exponent bits, one mantissa bit). That gives 4 + 8/32 = 4.25 bits per weight.

E2M1 can represent only ±{0, 0.5, 1, 1.5, 2, 3, 4, 6}. The shared scale slides that small grid up or down to fit each block. Here is a simple quantiser to see the effect:

```python
import numpy as np
FP4 = np.array([0, 0.5, 1, 1.5, 2, 3, 4, 6])            # magnitudes E2M1 can represent
GRID = np.concatenate([-FP4[::-1], FP4])

def mxfp4(block):                                        # one block of 32 values
    amax = np.abs(block).max()
    scale = 2.0 ** (np.floor(np.log2(amax)) - 2) if amax else 1.0   # power-of-two scale; E2M1 max exponent is 2
    q = GRID[np.abs(block[:, None] / scale - GRID[None, :]).argmin(axis=1)]
    return q * scale

rng = np.random.default_rng(0)
w = rng.normal(0, 0.02, size=32 * 4096).astype(np.float32)
deq = np.concatenate([mxfp4(b) for b in w.reshape(-1, 32)])
print(np.sqrt(np.mean((w - deq) ** 2)) / np.sqrt(np.mean(w ** 2)))   # 0.115
```

On random Gaussian "weights" this naive rounding gives about 11.5% relative error. That's too much to apply blindly to a model trained in higher precision. The model card says OpenAI post-trained the models with the MoE weights quantised to MXFP4, so the shipped weights were tuned at this precision. Taking an arbitrary BF16 model and rounding it down is a different thing. It also means you shouldn't re-quantise gpt-oss to another 4-bit scheme and expect the same quality. Use the MXFP4 weights as shipped where your runtime supports them.

## The KV cache stays small too

The attention design also helps memory. The model card describes 64 query heads and **8 key-value heads** of dimension 64 (grouped-query attention), and layers that alternate between full attention and a **banded window of 128 tokens**. For gpt-oss-20b in BF16, each layer stores 8 × 64 × 2 × 2 = 2,048 bytes per token:

- The 12 full-attention layers at 128k tokens: 12 × 2,048 × 131,072 ≈ **3 GiB**.
- The 12 banded layers keep only the last 128 tokens: about **3 MiB** in total.

So a full 128k context costs about half what it would if every layer attended to everything. For short chats the cache is negligible.

## Running it

The OpenAI cookbook covers several runtimes. The shortest path is Ollama, which serves an OpenAI-compatible API:

```bash
ollama pull gpt-oss:20b
ollama run gpt-oss:20b
```

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:11434/v1", api_key="ollama")  # key is required by the SDK, unused
r = client.chat.completions.create(
    model="gpt-oss:20b",
    messages=[{"role": "user", "content": "Explain MXFP4 in two sentences."}],
)
print(r.choices[0].message.content)
```

The cookbook recommends at least 16 GB of VRAM or unified memory for the 20B model, and about 60 GB for the 120B. With less, layers spill to the CPU and generation slows down sharply.

## The harmony format: where people go wrong

gpt-oss was trained on a specific chat format called **harmony**. If your runtime applies it for you, as Ollama's chat endpoint does, you only need to know the rules. If you build prompts by hand, use OpenAI's `openai-harmony` library rather than writing the template yourself:

```python
from openai_harmony import (Conversation, DeveloperContent, HarmonyEncodingName, Message,
                            ReasoningEffort, Role, SystemContent, load_harmony_encoding)

enc = load_harmony_encoding(HarmonyEncodingName.HARMONY_GPT_OSS)
convo = Conversation.from_messages([
    Message.from_role_and_content(Role.SYSTEM, SystemContent.new().with_reasoning_effort(ReasoningEffort.LOW)),
    Message.from_role_and_content(Role.DEVELOPER, DeveloperContent.new().with_instructions("Answer in one sentence.")),
    Message.from_role_and_content(Role.USER, "What is MXFP4?"),
])
tokens = enc.render_conversation_for_completion(convo, Role.ASSISTANT)
print(enc.decode(tokens))
```

Running that prints the actual prompt the model sees. Messages are wrapped in `<|start|>…<|message|>…<|end|>`, the system message carries `Reasoning: low`, and it ends with `<|start|>assistant` for the model to continue. The rules that matter:

- **Three channels.** The model writes its chain of thought to `analysis`, tool-call preambles to `commentary`, and the answer to `final`. Your UI should show only `final`.
- **Don't show the reasoning.** The cookbook says not to show chain of thought to users, because it isn't held to the same safety standard as final answers.
- **Drop old reasoning, except around tools.** After a turn that ended with a `final` message, remove its `analysis` from the history you send next time. The exception is tool use: when the model calls a tool from within its reasoning, pass that reasoning back with the tool result so it can continue.
- **Stop tokens.** `<|return|>` means the answer is complete and `<|call|>` means the model wants a tool. Both should stop generation. A runtime that doesn't treat them as stop tokens will ramble on.
- **Reasoning effort is a prompt setting.** Low, medium (the default) and high trade latency for quality. For quick local tasks, low is often enough and much faster.

## Pitfalls

- **Comparing to the hosted model with a broken template.** Most "it's much worse than reported" complaints come from a template that drops channels or doesn't stop on `<|return|>`. Check what your runtime actually sends.
- **Logging reasoning into user-visible places.** Analysis text in chat transcripts, support tickets or traces that customers can see breaks the guidance above.
- **Assuming 16 GB is enough for everything.** The weights fit, but a long context, a browser and an IDE compete for the same unified memory on a laptop.
- **Trusting it as a knowledge base.** The model card describes training data focused on STEM, coding and general knowledge, mostly in English and text only. Give it tools or retrieval for anything current.

## In short

gpt-oss fits on modest hardware because only four experts run per token, the expert weights are stored in a 4.25-bit format the model was trained to use, and half its layers attend to only the last 128 tokens. Use the shipped MXFP4 weights, let a harmony-aware runtime build the prompt, show users only the `final` channel, and pick the reasoning effort per task.
