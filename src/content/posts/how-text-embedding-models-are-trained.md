---
title: "How text embedding models are trained: bi-encoders, contrastive learning and hard negatives"
dek: "Every semantic search and RAG system depends on an embedding model that turns text into vectors where similar meanings land close together. Knowing how those models are trained (paired texts, in-batch negatives, hard negatives, a cross-encoder teacher) tells you why they fail where they do, how to read benchmarks, and when to fine-tune your own."
date: 2026-06-24
topic: ai-models
tags: [embeddings, retrieval, contrastive-learning, rag, search]
takeaways:
  - "Bi-encoders embed each text separately so documents can be indexed ahead of time; Sentence-BERT cut a 10,000-sentence similarity search from about 65 hours with a BERT cross-encoder to about 5 seconds."
  - "Modern embedders are trained contrastively (InfoNCE): pull each query towards its paired passage and away from others in the batch; E5 pre-trained on 270M filtered pairs, then fine-tuned with mined hard negatives and distillation from a cross-encoder."
  - "No embedding model wins every task (MTEB's main finding), so evaluate on your own queries, use the model's expected input format and prefixes, and consider fine-tuning on in-domain pairs."
sources:
  - title: "Sentence-BERT: Sentence Embeddings using Siamese BERT-Networks"
    publisher: arXiv (Reimers & Gurevych, EMNLP 2019)
    url: https://arxiv.org/abs/1908.10084
  - title: "Text Embeddings by Weakly-Supervised Contrastive Pre-training (E5)"
    publisher: arXiv (Wang et al., 2022)
    url: https://arxiv.org/abs/2212.03533
  - title: "MTEB: Massive Text Embedding Benchmark"
    publisher: arXiv (Muennighoff et al., 2022)
    url: https://arxiv.org/abs/2210.07316
---

An embedding model maps a piece of text to a vector, so that texts with similar meaning end up close together. That simple contract underlies semantic search, RAG, deduplication, clustering and recommendation. But "similar" is whatever the model was **trained** to treat as similar, and that's why embedding search can be brilliant on one corpus and puzzling on another.

## Cross-encoders vs bi-encoders

There are two ways to score how well a passage matches a query with a Transformer:

- **Cross-encoder:** feed query and passage **together** and output a relevance score. Every token of one can attend to every token of the other, so it's accurate, but you must run the model for **every pair**.
- **Bi-encoder:** embed query and passage **separately** into vectors, and compare them with cosine similarity or a dot product. Documents can be embedded once, ahead of time, and stored in a vector index. At query time you embed only the query.

*Sentence-BERT* (Reimers & Gurevych, 2019) made the cost difference concrete. Finding the most similar pair among 10,000 sentences with a BERT cross-encoder needs about **50 million** inference computations, roughly **65 hours**. With SBERT's siamese bi-encoder it takes about **5 seconds**, with comparable accuracy on semantic similarity tasks.

That's why retrieval pipelines use bi-encoders to **retrieve** from millions of documents, and cross-encoders (rerankers) to **re-score** the top few dozen.

## Contrastive learning: the core recipe

How do you teach a bi-encoder that "how do I reset my password" and "Steps to recover account access" belong together? With **pairs** of related texts and a **contrastive loss**.

The standard loss is **InfoNCE**. For each query *qᵢ* with its positive passage *pᵢ* and a set of negatives:

```text
L = − log( exp(s(qᵢ, pᵢ)) / ( exp(s(qᵢ, pᵢ)) + Σⱼ exp(s(qᵢ, p⁻ⱼ)) ) )
```

It's a softmax classification problem: out of all candidate passages, pick the right one. Minimizing it pulls each query towards its positive and pushes it away from the negatives.

**In-batch negatives** make this cheap: in a batch of *n* pairs, every other pair's passage serves as a negative for each query. A batch of 32,000 pairs gives each query 31,999 negatives for free. E5's pre-training used exactly this simple recipe, with a large batch size.

## Data is the model

The pairs define what "similar" means, so data curation is where embedding models differ most. **E5** (Wang et al., 2022) built **CCPairs** from semi-structured web sources (community Q&A, Common Crawl, scientific papers) where pairs occur naturally: question and answer, title and body, paper title and abstract. From about 1.3 billion raw pairs, a consistency-based filter kept around **270 million** higher-quality ones.

Contrastive pre-training on that weakly supervised data made E5, per its authors, the first model to beat **BM25** on the BEIR zero-shot retrieval benchmark **without labelled data**, a long-standing baseline that earlier dense retrievers struggled to beat out of domain.

## Hard negatives and teacher distillation

Random in-batch negatives are mostly easy: a passage about tax law is obviously not the answer to a password question. To learn fine distinctions, models need **hard negatives**: passages that look relevant but aren't.

In E5's fine-tuning stage, for example:

- **Mined hard negatives** for retrieval datasets (MS MARCO, Natural Questions), typically passages a retriever ranks highly that aren't the labelled answer,
- **Contradiction sentences** from NLI data, used as hard negatives,
- **Knowledge distillation from a cross-encoder teacher**: the more accurate cross-encoder's scores guide the bi-encoder, combining the contrastive loss with a KL-divergence term.

That last point closes the loop: the slow, accurate cross-encoder teaches the fast bi-encoder.

## Practical consequences

**Use the expected input format.** Many embedding models are trained with **prefixes** or instructions. E5's architecture diagram shows inputs prefixed `query:` and `passage:`, for example. Omitting or mixing them up quietly hurts retrieval. Check the model card.

**Queries and documents are asymmetric.** A short question and a long passage aren't the same kind of text, and models trained on question–answer pairs handle that. Embedding documents as if they were queries, or comparing two documents with a query-tuned model, can behave unexpectedly.

**Benchmarks are averages.** **MTEB** (Muennighoff et al.) evaluates embedders across 8 task types, 58 datasets and 112 languages, and its key finding is that **no single method dominates across all tasks**. A top average score can hide weak retrieval in your domain or language. Evaluate on **your** queries: build a small labelled set and measure recall@k.

**Exact terms are a known weakness.** Contrastive training learns meaning, and can blur identifiers, error codes and rare names. Pair embeddings with BM25 in hybrid search.

**Fine-tuning is often worth it.** If you have in-domain pairs (search logs with clicks, support tickets with resolving articles, questions with accepted answers), a short contrastive fine-tune with mined hard negatives often beats a larger general model on your data. Keep a held-out set to confirm it, and watch that general performance doesn't collapse.

**Changing models means re-embedding.** Vectors from different models aren't comparable. Plan for re-indexing whenever you upgrade.

## In short

Embedding models are bi-encoders, fast because documents are embedded once, trained contrastively to pull paired texts together and push others apart. In-batch negatives make training scale, curated pair data defines what "similar" means, and hard negatives plus cross-encoder distillation sharpen the fine distinctions. Because no model wins everywhere, use the model's expected prefixes, evaluate on your own queries, combine with keyword search for exact terms, and fine-tune on in-domain pairs when general models fall short.
