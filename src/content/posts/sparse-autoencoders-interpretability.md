---
title: "Looking inside a language model: superposition, sparse autoencoders and interpretable features"
dek: "Individual neurons in language models respond to jumbles of unrelated things, which makes them nearly useless for understanding what a model is doing. Sparse autoencoders, a form of dictionary learning, pull out directions that each mean one thing, from DNA sequences to the Golden Gate Bridge to code vulnerabilities. This post explains superposition, how SAEs are trained, what Anthropic found scaling them to a production model, and their limits."
date: 2026-08-19
topic: ai-models
tags: [interpretability, sparse-autoencoders, transformers, ai-safety, research]
takeaways:
  - "Neurons are polysemantic because of superposition: models represent more features than they have neurons by giving each feature its own direction, a linear combination of neurons, which works when features are sparse."
  - "A sparse autoencoder learns an overcomplete dictionary from model activations, trained to reconstruct them with an L1 sparsity penalty; on a 512-neuron layer it found thousands of mostly interpretable features, and features split into finer ones as the dictionary grows."
  - "On Claude 3 Sonnet, SAEs with up to 34M features found multilingual, multimodal and abstract features, and clamping them steered behavior, but the authors stress they found nowhere near all features and that the objective is only a proxy for interpretability."
sources:
  - title: "Toy Models of Superposition"
    publisher: Anthropic, Transformer Circuits Thread (2022)
    url: https://transformer-circuits.pub/2022/toy_model/index.html
  - title: "Towards Monosemanticity: Decomposing Language Models With Dictionary Learning"
    publisher: Anthropic, Transformer Circuits Thread (2023)
    url: https://transformer-circuits.pub/2023/monosemantic-features/index.html
  - title: "Scaling Monosemanticity: Extracting Interpretable Features from Claude 3 Sonnet"
    publisher: Anthropic, Transformer Circuits Thread (2024)
    url: https://transformer-circuits.pub/2024/scaling-monosemanticity/index.html
---

When a language model answers a question, millions of numbers flow through it. Mechanistic interpretability asks whether we can break that computation into parts a human can understand, much as we'd read a program by its functions. The obvious parts are **neurons**. They turn out to be the wrong unit, and the reason why leads to one of the most productive interpretability techniques of the last few years.

## Polysemantic neurons

Anthropic's *Towards Monosemanticity* (2023) opens with examples. In the vision model Inception v1, one neuron responds to both cat faces and car fronts. In a small language model, a single neuron responds to a mixture of academic citations, English dialogue, HTTP requests and Korean text. Neurons like that are **polysemantic**, and you can't reason about a model in terms of units that each mean four unrelated things.

## Superposition: more features than neurons

The leading explanation is **superposition**: a network represents **more independent features than it has neurons** by giving each feature its own **direction**, a linear combination of neurons, rather than its own neuron. Treated as vectors, the features form an **overcomplete basis** for the activation space.

*Toy Models of Superposition* (2022) showed this arises naturally during training when features are **sparse** (any given input uses only a few of them). As in compressed sensing, sparsity lets the network work out which few features produced a given activation vector, even though there are far more possible features than dimensions. The cost is interference, and the observable symptom is neurons that respond to several unrelated things.

If that's right, the meaningful units are **directions in activation space**, and the task is to find them.

## Sparse autoencoders: learning the dictionary

A **sparse autoencoder (SAE)** is a small network trained on a model's internal activations:

```text
activation x (e.g. 512 dims)
  → encoder: f = ReLU(W_enc · (x − b) + b_enc)    # many more dims, e.g. 4,096; mostly zeros
  → decoder: x̂ = W_dec · f + b                     # reconstruct the activation
loss = ‖x − x̂‖²  +  λ · ‖f‖₁                       # reconstruct well, using few features
```

- The hidden layer is **wider** than the activation (an "expansion factor"), giving room for an overcomplete dictionary.
- The **L1 penalty** forces sparsity: each activation should be explained by a handful of active features.
- Each hidden unit is a candidate **feature**. Its decoder column is the feature's direction in the model's activation space.

Training details matter. The 2023 paper trained on **8 billion** activation samples, finding that more data made features sharper and more interpretable. It also periodically **resampled "dead" units** that had stopped firing, so the dictionary didn't waste capacity.

## What came out of a tiny model

The 2023 study used a **one-layer transformer with a 512-neuron MLP** and trained SAEs from 1× (512 features) up to 256× (**131,072 features**), analysing a 4,096-feature run in detail. The findings:

- Many features were **monosemantic**: features for **Arabic script**, **DNA sequences**, **base64** and **Hebrew**, each firing on one recognizable thing.
- **Feature splitting:** a base64 feature in a small dictionary splits into several finer, still interpretable features in a larger one. Dictionary size works like a **resolution** setting.
- **512 neurons held tens of thousands of features**, and bigger dictionaries kept finding new ones.
- Features combine into **"finite-state automata"-like** circuits, for example a set that together produce valid HTML.

## Scaling to a production model

*Scaling Monosemanticity* (2024) applied the method to **Claude 3 Sonnet**, training SAEs on a middle layer's **residual stream** with about **1M, 4M and 34M** features. Highlights:

- **Abstract, general features:** many are **multilingual** (the same concept across languages) and **multimodal** (the same concept in text and images), and cover both concrete and abstract cases, such as code containing security vulnerabilities as well as discussion of security vulnerabilities.
- **Safety-relevant features:** features related to security vulnerabilities and backdoors in code, bias, lying and deception, power-seeking, sycophancy, and dangerous content. The authors warn against over-reading this: knowing about lies, being able to lie and actually lying are different things.
- **Features cause behavior.** **Clamping** a feature to a high value during the forward pass ("feature steering") changed outputs in the expected ways. Clamping the **Golden Gate Bridge** feature to 10× its maximum made the model start identifying itself as the bridge. Steering could also change tone, induce specific errors, and get around safeguards, which is strong evidence that the labels match what the model uses the features for.
- **Neighborhoods make sense.** Features close together (by cosine similarity of their directions) share related meanings, such as other San Francisco landmarks near the Golden Gate Bridge feature.

## The limits, in the authors' words

The papers are candid about what SAEs don't yet do:

- **Nowhere near all features.** The authors think they're likely **orders of magnitude short** of the features in even one layer, and that finding them all with current methods could take more compute than training the model.
- **No ground-truth objective.** Reconstruction plus sparsity is only a **proxy** for interpretability, and how to trade one against the other isn't clear.
- **Dead features** grow with dictionary size: roughly 2%, 35% and 65% for the 1M, 4M and 34M SAEs.
- **Shrinkage:** the L1 penalty systematically underestimates feature activations. Newer SAE variants try to fix this.
- **Cross-layer superposition** and **attention superposition**: features smeared across layers or attention heads are hard to capture with a single-layer dictionary.
- **Features aren't circuits.** Knowing what's represented is a step towards knowing how the model computes, not the whole answer.

## Why engineers should care

- **Debugging and auditing:** features give a vocabulary for "what was the model representing when it did that?", useful for investigating jailbreaks, biases or unexpected behavior.
- **Monitoring:** features tied to concepts like deception or unsafe code are candidates for runtime monitors, with the caveat that existence doesn't mean reliable detection.
- **Steering:** clamping features is a precise intervention, but the same research shows it can also bypass safeguards, so it's a tool that cuts both ways.
- **Tooling exists:** open-source SAE libraries and published dictionaries for open-weight models make this approachable for research teams.

## In short

Neurons are polysemantic because models store more features than they have neurons, in superposition, as directions in activation space. Sparse autoencoders recover those directions by reconstructing activations through a much wider, sparse hidden layer. On small models they found clean features like DNA, base64 and Arabic script, with dictionary size acting as resolution. On Claude 3 Sonnet they found multilingual, multimodal and abstract features that causally steer behavior. The method is powerful but incomplete: far from all features, a proxy objective, dead units and shrinkage. Treat it as a microscope still being built.
