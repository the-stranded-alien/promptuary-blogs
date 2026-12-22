---
title: "Fine-tuning with LoRA and QLoRA: how low-rank adapters work and when fine-tuning is the right tool"
dek: "LoRA trains a tiny pair of matrices per layer instead of the whole model, and QLoRA does it on top of a 4-bit base, which put 65-billion-parameter fine-tuning on a single GPU. This post explains the maths, the settings that matter (rank, alpha, target modules), serving adapters, and when to fine-tune at all."
date: 2026-02-18
topic: ai-models
tags: [fine-tuning, lora, qlora, llm, training]
takeaways:
  - "LoRA freezes the base weights and learns a low-rank update B·A per layer; for GPT-3 175B it cut trainable parameters about 10,000x and GPU memory about 3x, with no added inference latency once merged."
  - "QLoRA backpropagates through a frozen 4-bit (NF4) base into LoRA adapters, using double quantization and paged optimizers, enough to fine-tune a 65B model on one 48 GB GPU."
  - "Fine-tune for format, style, narrow skills and cost, not for knowledge that changes; try prompting and retrieval first, and evaluate against them."
sources:
  - title: "LoRA: Low-Rank Adaptation of Large Language Models"
    publisher: arXiv (Hu et al., 2021)
    url: https://arxiv.org/abs/2106.09685
  - title: "QLoRA: Efficient Finetuning of Quantized LLMs"
    publisher: arXiv (Dettmers et al., 2023)
    url: https://arxiv.org/abs/2305.14314
  - title: "LoRA developer guide"
    publisher: Hugging Face PEFT documentation
    url: https://huggingface.co/docs/peft/main/en/developer_guides/lora
---

Full fine-tuning updates every weight in a model. For a 7B-parameter model with the Adam optimizer, that means holding the weights, gradients and two optimizer states for every parameter: far more memory than inference, and a full-size copy of the model for every variant you train. **LoRA** (Low-Rank Adaptation, Hu et al., 2021) made fine-tuning cheap by training almost none of those parameters, and **QLoRA** (Dettmers et al., 2023) shrank the base model too. Together they're why adapting an open-weight model is now a single-GPU job.

## The idea: updates are low-rank

A linear layer computes `y = W·x`, with `W` a `d × k` matrix. Fine-tuning learns a change `ΔW`. LoRA's bet is that `ΔW` doesn't need full rank: the adjustment a task needs lives in a much smaller subspace. So LoRA **freezes `W`** and learns `ΔW` as the product of two thin matrices:

```text
y = W·x + (alpha / r) · B·(A·x)        A: r × k,   B: d × r,   r << min(d, k)
```

For a 4096 × 4096 projection, full `ΔW` has 16.8 million parameters. With `r = 16`, `A` and `B` together have 131,072, under 1%. `B` starts at zero, so training begins from the unmodified model.

The paper's results, for GPT-3 175B compared with full fine-tuning using Adam:

- about **10,000× fewer trainable parameters**,
- about **3× less GPU memory**,
- quality **on par or better** on RoBERTa, DeBERTa, GPT-2 and GPT-3,
- **no extra inference latency**, because `B·A` can be merged into `W` after training.

## QLoRA: a 4-bit base underneath

LoRA reduces what you *train*, but the frozen base still has to sit in GPU memory in 16 bits. QLoRA **quantizes the frozen base to 4 bits** and backpropagates through it into the LoRA adapters, which stay in higher precision. Three techniques make that work without losing quality:

- **NF4 (4-bit NormalFloat):** a 4-bit data type designed for normally distributed weights.
- **Double quantization:** the quantization constants are themselves quantized, saving more memory.
- **Paged optimizers:** absorb memory spikes during training so long sequences don't crash the run.

The headline: fine-tuning a **65B model on a single 48 GB GPU**, with performance close to 16-bit fine-tuning. The authors' Guanaco models reached 99.3% of ChatGPT's score on the Vicuna benchmark after about 24 hours on one GPU, a result that, as they note, depends on how far you trust chatbot benchmarks.

## The settings that matter

With Hugging Face PEFT, a typical configuration:

```python
from peft import LoraConfig
config = LoraConfig(
    r=16,                         # rank: capacity of the update
    lora_alpha=16,                # scale; the update is multiplied by alpha / r
    target_modules="all-linear",  # every linear layer, as QLoRA does
    lora_dropout=0.05,
    use_rslora=True,              # scale by alpha / sqrt(r), steadier at higher ranks
)
```

- **Rank `r`.** Higher means more capacity and more parameters. 8–64 covers most tasks. Raise it if the model underfits the task's patterns.
- **`lora_alpha`.** Scales the update. The original scale is `alpha / r`, so changing `r` changes the effective learning rate. PEFT's docs describe **rsLoRA** (`alpha / sqrt(r)`), which keeps adapters stable as rank grows.
- **Target modules.** The original paper adapted attention projections, and PEFT notes that other layers may be worth targeting. QLoRA applied adapters to all linear layers (`"all-linear"`), which is a common default now.
- **Initialization.** By default, PEFT gives an identity start (A random, B zero). Options such as **PiSSA** initialize from the weight's principal singular vectors and can converge faster. **LoftQ** targets quantized bases.

The hyperparameters that matter most are often not the LoRA ones: **data quality, learning rate and number of epochs.** A few thousand clean, representative examples beat a hundred thousand noisy ones.

## Serving adapters

- **Merge for a single variant.** `merge_and_unload()` folds `B·A` into `W`, giving a normal model with no extra latency. It returns a new model, not an in-place change.
- **Keep adapters separate for many variants.** One base model can serve many small adapters, one per customer or task, swapped per request. Adapters are megabytes, not gigabytes. Many serving engines support multi-adapter (multi-LoRA) serving.
- **Watch quantized merges.** Merging into a 4-bit base isn't the same as training-time behaviour. If you trained with QLoRA, evaluate the exact artifact you'll serve.

## When to fine-tune at all

Fine-tuning changes *behaviour*. It's a poor way to add *facts*.

Good reasons:

- **Format and structure:** always emit your schema, your house style, your report layout.
- **Narrow skills:** classification, extraction or routing at high volume, where a small fine-tuned model can replace a large prompted one at a fraction of the cost and latency.
- **Domain language:** jargon, abbreviations and conventions the base model handles poorly.
- **Shorter prompts:** move long, repeated instructions and examples into the weights.

Poor reasons:

- **Knowledge that changes,** such as prices, policies and documentation. Use retrieval: it updates instantly and can cite sources.
- **Fixing a prompt you haven't tried hard on.** Iterate on prompts and examples first. They're cheaper to change and easier to evaluate.

Whatever you choose, build the **eval set first** and compare the fine-tuned model with a well-prompted base model and a retrieval baseline. Fine-tuning that doesn't beat a better prompt isn't worth maintaining.

## In short

LoRA learns a low-rank update `B·A` beside each frozen weight matrix, cutting trainable parameters by orders of magnitude with no inference cost once merged. QLoRA puts the frozen base in 4-bit NF4 so even very large models fit on one GPU. Tune rank, alpha and target modules, but spend most of your effort on data and evaluation, and use fine-tuning for behaviour and efficiency, with retrieval for knowledge.
