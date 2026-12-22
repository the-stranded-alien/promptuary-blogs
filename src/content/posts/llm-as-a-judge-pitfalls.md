---
title: "LLM-as-a-judge without fooling yourself: biases, calibration and checking the judge"
dek: "Using a model to grade model outputs makes evaluating open-ended text cheap enough to run on every change. It also brings systematic biases: judges prefer whichever answer comes first, the longer answer, and sometimes their own writing. This post covers the evidence, the mitigations that work, and how to validate a judge before trusting its scores."
date: 2026-06-03
topic: ai-models
tags: [evals, llm-as-judge, testing, llm, quality]
takeaways:
  - "Strong LLM judges reached over 80% agreement with human preferences in the MT-Bench study, the same level humans reach with each other, but they show position, verbosity and self-enhancement biases."
  - "Position bias is large: with ChatGPT as judge, simply reordering answers let Vicuna-13B 'win' on 66 of 80 queries; always evaluate both orders and aggregate."
  - "Prefer specific rubric questions or pairwise comparisons over vague 1–10 scores, use deterministic checks wherever possible, and measure the judge against a human-labelled set before trusting it."
sources:
  - title: "Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena"
    publisher: arXiv (Zheng et al., NeurIPS 2023)
    url: https://arxiv.org/abs/2306.05685
  - title: "Large Language Models are not Fair Evaluators"
    publisher: arXiv (Wang et al., 2023)
    url: https://arxiv.org/abs/2305.17926
  - title: "Evals for AI agents"
    publisher: Promptuary Blog
    url: https://blogs.promptuary.in/blog/evals-for-ai-agents
---

Exact-match tests work for code that must compile or JSON that must parse. They don't work for summaries, support replies, explanations or agent transcripts, where many different outputs are acceptable. Human review handles those well but doesn't scale to running on every prompt change. So teams use **a model as the grader**: give a strong LLM the input, the output and some criteria, and ask for a verdict.

It works, with caveats that are well documented and easy to overlook.

## How well do LLM judges agree with people?

The most cited study is *Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena* (Zheng et al., NeurIPS 2023). Using GPT-4 as a judge of open-ended chat responses, the authors found it matched controlled and crowdsourced human preferences with "over 80% agreement, the same level of agreement between humans."

That's the encouraging half. The same paper documents the limitations:

- **Position bias:** preferring an answer because of where it appears.
- **Verbosity bias:** preferring longer answers, even when they aren't better.
- **Self-enhancement bias:** tending to favour answers written by the judge's own model.
- **Limited reasoning:** judges can be wrong on maths and logic questions they couldn't solve themselves.

## Position bias is bigger than you'd think

*Large Language Models are not Fair Evaluators* (Wang et al., 2023) measured position bias directly. With ChatGPT as the judge, simply **swapping the order** of two answers changed the outcome so much that "Vicuna-13B could beat ChatGPT on 66 over 80 tested queries." The ranking was being decided by order, not quality.

Their mitigations:

- **Balanced position calibration:** evaluate both orders and aggregate. If the verdict flips when the order flips, call it a tie.
- **Multiple evidence calibration:** have the judge write out evidence and reasoning *before* the score.
- **Human-in-the-loop calibration:** detect examples where the judge is inconsistent and send them to humans.

The first is cheap and should be standard for any pairwise comparison.

## Designing a judge that behaves

### Ask narrow questions

"Rate this response from 1 to 10" invites inconsistency: what's the difference between a 6 and a 7? Break quality into **specific, checkable questions**:

```text
Given the support ticket, the knowledge-base articles and the agent's reply, answer each question yes or no, quoting evidence:
1. Does the reply answer the customer's actual question?
2. Is every factual claim supported by the provided articles?
3. Does the reply avoid promising refunds or timelines not in policy?
4. Is the tone polite and free of blame?
Return JSON: {"q1": {...}, "q2": {...}, ...}
```

Binary, evidence-backed answers are more consistent, easier to audit and easier to compare with human labels.

### Prefer pairwise comparisons for "which is better"

When comparing two prompts or models, ask the judge which of two outputs is better on a stated criterion, in **both orders**, rather than scoring each separately and comparing numbers. Relative judgments tend to be more stable than absolute scores.

### Control for length

To counter verbosity bias, tell the judge length isn't a criterion, and report response lengths alongside win rates so you can see when "better" just means "longer".

### Separate the judge from the contestant

Self-enhancement bias means a model grading its own family's outputs may be generous. Where you can, use a judge from a different model family, or check that conclusions hold with two different judges.

### Give the judge what it needs

A judge asked whether an answer is factually correct, without the source documents or a reference answer, is guessing. Provide references, retrieved documents and the expected behaviour. For questions the judge couldn't answer itself, provide a reference answer.

## Use deterministic checks first

Many "quality" criteria aren't subjective at all:

- valid JSON matching a schema,
- required fields present, forbidden phrases absent,
- code that compiles and passes tests,
- citations that point to real, provided sources,
- an agent that called the right tool with the right arguments.

Check these with code. It's faster, cheaper and never biased. Reserve the LLM judge for what genuinely needs judgment.

## Validate the judge

Treat the judge like any other classifier, and measure it:

1. **Label a set** of 100–300 representative outputs by hand, ideally with two people, so you know human-to-human agreement.
2. **Run the judge** on the same set.
3. **Measure agreement**: accuracy for binary questions, or Cohen's kappa if classes are imbalanced. Look at *where* it disagrees.
4. **Check the biases** directly: swap orders, pad answers with irrelevant text, and see whether verdicts move.
5. **Re-validate** whenever you change the judge model, prompt or rubric. A judge upgrade can shift every score in your history.

If agreement with humans is close to agreement between humans, you can trust the judge for that task. If not, fix the rubric or keep humans in the loop.

## Report results honestly

- Report **win rates with confidence intervals**, not single numbers. On a 100-example set, a 54% win rate is usually noise.
- Keep **ties** as ties. Forcing a winner when position-swapped verdicts disagree hides uncertainty.
- Track **cost and length** next to quality, since a judge that rewards verbosity will push your system towards it.

## In short

LLM judges can match human agreement levels on open-ended evaluation, which makes them invaluable for iterating quickly. But they favour first positions, longer answers and their own style, and they're weak where they can't solve the problem themselves. Ask narrow, evidence-backed questions, compare pairwise in both orders, control for length, use a different model family where you can, check what you can deterministically, and validate the judge against human labels before trusting its scores.
