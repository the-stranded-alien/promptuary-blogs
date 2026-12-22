---
title: "How LLMs pick the next token: greedy decoding, temperature, top-k, top-p and min-p"
dek: "Every word a language model writes is a choice from a probability distribution, and the decoding strategy, not the model, makes that choice. This post explains what temperature, top-k, top-p and min-p actually do to the distribution, why pure likelihood maximization produces bland, repetitive text, and how to choose settings for extraction, code and creative work."
date: 2026-07-22
topic: ai-models
tags: [llm, decoding, sampling, temperature, inference]
takeaways:
  - "The model outputs a probability for every token; decoding turns that into text. Greedy and beam search maximize likelihood and tend toward bland, repetitive output on open-ended text; sampling adds diversity."
  - "Temperature rescales the whole distribution (lower is sharper, approaching greedy at 0); top-k keeps a fixed number of candidates; top-p keeps the smallest set covering probability p, adapting to the model's confidence; min-p sets a floor relative to the top token."
  - "Use low temperature for extraction, classification and code, moderate settings for chat, and higher temperature with a truncation method for brainstorming; usually tune temperature or top-p, not both at once."
sources:
  - title: "The Curious Case of Neural Text Degeneration"
    publisher: ICLR 2020 (Holtzman et al.)
    url: https://arxiv.org/abs/1904.09751
  - title: "Turning Up the Heat: Min-p Sampling for Creative and Coherent LLM Outputs"
    publisher: ICLR 2025 (Nguyen et al.)
    url: https://arxiv.org/abs/2407.01082
  - title: "How to generate text: using different decoding methods for language generation with Transformers"
    publisher: Hugging Face blog
    url: https://huggingface.co/blog/how-to-generate
  - title: "Generation strategies"
    publisher: Hugging Face Transformers documentation
    url: https://huggingface.co/docs/transformers/main/en/generation_strategies
---

A language model doesn't output text. At each step it outputs a **probability distribution** over its whole vocabulary: maybe 41% "the", 12% "a", 3% "this", and a long tail of tens of thousands of tokens with tiny probabilities. Something has to turn that distribution into one chosen token, append it, and repeat. That something is the **decoding strategy**, and the same model can produce sharp, varied prose or flat, looping text depending on it.

Holtzman and colleagues put it bluntly in *The Curious Case of Neural Text Degeneration*: decoding strategy alone can dramatically change output quality, even with the same model.

## Deterministic decoding: greedy and beam search

**Greedy decoding** always picks the single most likely token. It's simple and deterministic, and it's the default in Hugging Face Transformers. The docs say it works for short outputs where creativity doesn't matter, but "breaks down when generating longer sequences because it begins to repeat itself."

**Beam search** keeps several candidate sequences and picks the one with the highest overall probability, so it can look past a locally attractive token. It suits **input-grounded** tasks like captioning or speech recognition, where there's essentially one right output.

Both **maximize likelihood**, and that turns out to be the problem for open-ended text. Holtzman et al. found that likelihood-maximizing decoding produces text that's "bland and strangely repetitive". Human writing isn't the most probable sequence, it's full of individually less likely choices. The Hugging Face guide notes that beam search "heavily suffers from repetitive generation". n-gram penalties patch the symptom, but crudely: block repeated 2-grams and "New York" can appear only once.

## Sampling: choosing randomly, in proportion

**Sampling** picks the next token at random according to its probability: 41% of the time "the", 12% "a", and so on. That restores diversity, but pure sampling has the opposite problem: the **long tail**. Thousands of individually unlikely tokens add up to real probability mass, so every so often the model samples something nonsensical, and one bad token can derail everything after it.

The knobs below all reshape or truncate the distribution before sampling.

### Temperature: sharpen or flatten everything

Temperature divides the model's logits before the softmax:

- **T < 1** sharpens the distribution: likely tokens get likelier, and the tail shrinks.
- **T > 1** flattens it: more diversity, and more risk from the tail.
- **T → 0** approaches greedy decoding, inheriting its repetitiveness on long open-ended text.

Temperature changes the **shape** but removes nothing. Every token keeps a non-zero chance.

### Top-k: keep the k most likely tokens

**Top-k** (popularized by Fan et al., 2018) keeps only the k most probable tokens and renormalizes among them. It cuts the tail, but with a fixed k that ignores how confident the model is:

- When the distribution is **sharp** (after "The capital of France is"), k=50 still admits 49 poor candidates.
- When it's **flat** (the first word of a story), k=50 may cut perfectly good options.

### Top-p (nucleus sampling): keep enough to cover probability p

Holtzman et al.'s fix is **nucleus sampling**: keep the **smallest set of tokens whose cumulative probability reaches p** (say 0.9), and sample from that. The set **adapts**: a confident step might keep 2 tokens, an uncertain one 200. It truncates the unreliable tail while keeping diversity, and the authors report text that's more diverse without losing fluency or coherence.

### Min-p: a floor relative to the top token

**Min-p** (Nguyen et al., ICLR 2025) keeps tokens whose probability is at least a fraction of the **most likely token's** probability. With min-p = 0.1 and a top token at 60%, anything under 6% is cut. With a top token at 10%, the floor drops to 1% and many options survive. The authors argue this scales better than top-p at **high temperatures**, keeping output coherent while allowing more creativity. In their experiments with Mistral and Llama 3 models (1B to 123B), they report better quality and diversity, especially at higher temperatures. It's implemented in Hugging Face Transformers and vLLM.

## Putting the knobs together

Implementations usually apply these as a pipeline over the logits: temperature scaling and truncation filters (top-k, top-p, min-p), then sampling from what's left. Since the knobs interact, a common recommendation from API providers is to adjust **temperature or top-p, not both**, so you know which change caused which effect.

## Choosing settings by task

| Task | Suggested approach | Why |
|---|---|---|
| Extraction, classification, structured output | Temperature 0 or low | You want the most likely answer, repeatably. Use structured outputs for format |
| Code generation | Low temperature | Correctness over variety. Sample several at higher temperature only if you'll test and pick |
| Chat and explanations | Moderate temperature, or the provider default | Natural phrasing without drift |
| Brainstorming, fiction, naming | Higher temperature with top-p or min-p | Diversity, with the tail kept in check |
| Multiple candidates for reranking or evals | Higher temperature, n samples | You need genuinely different options to choose between |

Three practical notes:

- **Temperature 0 isn't a guarantee of determinism.** Batching, floating-point non-associativity and hardware differences can still change outputs. If you need reproducibility, store outputs rather than regenerating them.
- **Sampling doesn't fix knowledge.** Lower temperature makes a model more consistent, not more correct. A confidently wrong answer is still wrong at T=0.
- **Defaults are tuned.** Hosted models ship defaults chosen for general use. Change them for a measurable reason, and check the change against your evals.

## Why this matters for reasoning models and agents

Many modern systems **sample several answers** and then select: self-consistency voting, best-of-n with a verifier, or test-based selection for code. Those strategies **require** diversity: five identical greedy answers give no signal. Conversely, a tool-calling agent emitting JSON arguments wants low randomness on that step. Some stacks vary decoding per step for exactly this reason.

## In short

A model outputs probabilities, and decoding makes the choices. Greedy and beam search maximize likelihood and get bland and repetitive on open-ended text. Sampling restores diversity but has to tame the long tail. Temperature sharpens or flattens everything, top-k keeps a fixed number of candidates, top-p keeps an adaptive nucleus covering probability p, and min-p keeps tokens above a fraction of the top token's probability, which holds up well at high temperatures. Pick low randomness for extraction and code, more for creative work and multi-sample selection, and change one knob at a time.
