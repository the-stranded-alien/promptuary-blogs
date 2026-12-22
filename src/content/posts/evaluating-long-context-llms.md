---
title: "How long is your model's context really? Evaluating long-context LLMs beyond needle-in-a-haystack"
dek: "A model card saying '128K context' tells you how many tokens fit, not how well the model uses them. This post explains what research has found: the lost-in-the-middle effect, RULER's gap between claimed and effective context length, and NoLiMa's evidence that easy needle tests rely on literal word matches. It ends with how to test long-context behavior on your own data."
date: 2026-10-28
topic: ai-models
tags: [long-context, evaluation, benchmarks, llm, rag]
takeaways:
  - "Models use information at the start and end of long inputs best; in Lost in the Middle, GPT-3.5-Turbo answered worse with the right document in the middle than with no documents at all."
  - "Passing needle-in-a-haystack proves little: on RULER's 13 tasks (retrieval, multi-hop tracing, aggregation, QA), only about half of models claiming 32K+ context held up at 32K, so measure effective length, not claimed length."
  - "Needle tests are easy when question and needle share words; NoLiMa removed that overlap and 11 of 13 models fell below half their short-context score by 32K, so test with realistic, paraphrased queries at the lengths you'll actually use."
sources:
  - title: "Lost in the Middle: How Language Models Use Long Contexts"
    publisher: arXiv (Liu et al., 2023; TACL 2024)
    url: https://arxiv.org/abs/2307.03172
  - title: "RULER: What's the Real Context Size of Your Long-Context Language Models?"
    publisher: arXiv (Hsieh et al., NVIDIA; COLM 2024)
    url: https://arxiv.org/abs/2404.06654
  - title: "NoLiMa: Long-Context Evaluation Beyond Literal Matching"
    publisher: arXiv (Modarressi et al., 2025)
    url: https://arxiv.org/abs/2502.05167
---

Context windows grew from a few thousand tokens to hundreds of thousands, and in some models millions, in a couple of years. The tempting conclusion is that retrieval and careful context management no longer matter: put everything in the prompt and let the model sort it out.

Research on how models actually use long inputs says otherwise. A context window is a **capacity**. How much of it a model can **use** well is a separate number, usually smaller, and it depends heavily on the task.

## Lost in the middle

Liu et al. tested models on two tasks: answering a question from a set of retrieved documents, only one of which contains the answer, and retrieving a value from a long list of key-value pairs. Then they moved the relevant information around.

The result was a **U-shaped curve**. Models did best when the relevant information was at the **beginning** (primacy) or **end** (recency) of the input, and performance dropped significantly when it was in the **middle**. In the multi-document task, GPT-3.5-Turbo with the answer in the middle did **worse than with no documents at all** (its closed-book score, 56.1%). The authors also found that extended-context versions of models often performed the same as their shorter-context counterparts, so a bigger window didn't mean better use of it.

Practical consequence: **position matters**. Put the most important material, and the instructions, near the start or end, and don't assume a model reads a long prompt uniformly.

## Needle-in-a-haystack: a useful smoke test, not a capability measure

The popular **needle-in-a-haystack** (NIAH) test hides one fact in a long stretch of filler text and asks for it back. Many models now score near-perfectly across their whole window, and those charts often appear in model announcements.

The RULER paper (NVIDIA, COLM 2024) argues this shows only a **superficial** form of long-context understanding. Finding one unusual sentence by matching its words is much easier than using information spread across a long input.

## RULER: effective context length

RULER is a synthetic benchmark with configurable length and difficulty, across four task categories:

1. **Retrieval:** NIAH variants with different types and numbers of needles, including several needles to retrieve at once and distracting needles that look similar.
2. **Multi-hop tracing:** **variable tracking**, for example `X1 = 12345 … X2 = X1 … X3 = X2`, then "find all variables assigned 12345", a stand-in for following references through a document.
3. **Aggregation:** finding the most **common** or **frequent** words across the whole input, a proxy for summarization-like tasks that need information from everywhere.
4. **Question answering:** existing short QA datasets padded with distracting documents.

Synthetic tasks let them control length and difficulty precisely, and reduce the chance a model answers from memorized knowledge rather than the context.

The findings from evaluating 17 models on 13 tasks:

- Despite **near-perfect** vanilla NIAH scores, **almost all models dropped substantially** as context grew.
- Of models claiming 32K or more, **only about half** performed satisfactorily at 32K.
- RULER defines **effective context length** as the longest length at which a model's average score stays above a fixed bar (Llama 2 7B's score at 4K, 85.6%). In their table, models claiming 128K often had effective lengths of 32K or 64K.
- As inputs grew, models leaned more on **parametric knowledge** and more often **copied** text from the context on non-retrieval tasks.
- Training on longer sequences didn't always help, while **larger models** tended to do better. The non-Transformer models they tested (RWKV, Mamba) lagged Transformers by large margins.

## NoLiMa: take away the literal match

NoLiMa ("no literal matching", 2025) found another way needle tests flatter models: the question and the needle usually **share words**, so a model can find the needle by surface matching.

NoLiMa's needles avoid that. A question asks "Which character has been to **Dresden**?", while the needle says a character "lives next to the **Semper Opera**". Answering requires knowing the Semper Opera is in Dresden, a **latent association** rather than a keyword hit.

Results across 13 models claiming at least 128K context:

- Strong at short lengths (under 1K), but performance **degraded significantly** with length.
- At **32K**, **11 of 13** models fell **below 50%** of their own short-context scores.
- Even one of the strongest, GPT-4o, fell from **99.3%** to **69.7%**.
- Reasoning-enhanced models and chain-of-thought prompting **didn't** close the gap.

The authors attribute the decline to attention struggling to find relevant information in long contexts **when there's no literal match** to latch onto, which is exactly how real questions usually relate to source documents.

## Evaluating for your own use

Benchmarks tell you about tendencies. Your use case needs its own test, and it's cheap to build one:

- **Test at your real lengths.** If production prompts are 40K tokens, test at 40K, not 4K and not the model's maximum.
- **Paraphrase questions.** Write questions that don't reuse the source's wording, as users' questions won't.
- **Vary position.** Put the key evidence at the start, middle and end, and check whether accuracy changes.
- **Include multi-hop and aggregation tasks** if your workload needs them, such as "which clauses reference section 4.2" or "list every customer who mentioned refunds".
- **Add realistic distractors**: similar documents that don't contain the answer, rather than unrelated filler.
- **Compare against retrieval.** For many workloads, retrieving the relevant 5–10K tokens beats sending 200K, in accuracy as well as cost and latency.

And design with the findings in mind:

- Put instructions and the most important context at the **start or end** of the prompt.
- Prefer **focused context** (retrieval, summarization, pruning old tool output) over dumping everything in.
- Treat "fits in the window" as necessary, not sufficient.

## In short

A model's context window is how much it can accept, not how much it uses well. Models favor information at the start and end of long inputs. RULER showed that near-perfect needle scores hide large drops on retrieval with distractors, multi-hop tracing, aggregation and QA, with effective lengths often a fraction of claimed ones. NoLiMa showed that removing literal word overlap makes most models lose half their accuracy by 32K. Test long-context behavior on your own data, at your real lengths, with paraphrased questions and evidence in varied positions, and keep using retrieval and focused context where it helps.
