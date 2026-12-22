---
title: "RAG retrieval that finds the right chunk: chunking, contextual retrieval and reranking"
dek: "Most RAG failures happen before the model sees anything: the right passage was never retrieved, because chunking cut it off from the context that made it findable. This post covers chunking choices, Anthropic's contextual retrieval technique (which cut retrieval failures by 49%, and 67% with reranking), and how to measure retrieval separately from generation."
date: 2026-04-15
topic: ai-models
tags: [rag, retrieval, embeddings, search, llm]
takeaways:
  - "A chunk loses meaning when split from its document ('revenue grew 3%': whose, when?); prepending 50–100 tokens of model-written context per chunk before embedding and BM25 indexing restores it."
  - "In Anthropic's tests, contextual embeddings cut top-20 retrieval failures by 35%, adding contextual BM25 by 49%, and adding a reranker by 67%."
  - "Measure retrieval on its own (recall@k on labelled questions), retrieve wide and rerank narrow, and skip RAG entirely when the corpus fits in the context window."
sources:
  - title: "Introducing Contextual Retrieval"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/contextual-retrieval
  - title: "Lost in the Middle: How Language Models Use Long Contexts"
    publisher: arXiv (Liu et al., TACL)
    url: https://arxiv.org/abs/2307.03172
  - title: "Hybrid search: combining BM25 and vectors with reciprocal rank fusion"
    publisher: Promptuary Blog
    url: https://blogs.promptuary.in/blog/hybrid-search-bm25-rrf
---

When a RAG system answers badly, people usually blame the model or the prompt. More often, the right passage was never retrieved. The model answered from the wrong chunks, or from none. Retrieval quality sets the ceiling on answer quality, and it's mostly decided by how you **split, describe and rank** your documents.

## The chunking problem

Embedding models and BM25 index **chunks**, pieces of a few hundred tokens, because whole documents are too long to embed well and too long to put in a prompt. But splitting strips context. Anthropic's example is a chunk from a quarterly filing:

> "The company's revenue grew by 3% over the previous quarter."

Which company? Which quarter? The filing's title and headings said so. The chunk doesn't. A query like "ACME Q2 2023 revenue growth" may never match it, by embedding or by keyword.

### Chunking choices that help

- **Split on structure, not character counts.** Use headings, sections, paragraphs and code blocks, so a chunk is a coherent unit.
- **Size for your queries.** Small chunks (100–300 tokens) match precise questions. Larger ones (500–1,000) carry more context. Test with your queries rather than guessing.
- **Overlap modestly**, so sentences at boundaries appear in both neighbours.
- **Carry metadata**: document title, section path, date, source. Store it for filtering, and, as the next section shows, put some of it *into the indexed text*.

## Contextual retrieval

Anthropic's **contextual retrieval** fixes the missing context directly: before indexing, ask a model to write a short explanation of where each chunk sits in its document, and **prepend it to the chunk**. Both the embedding and the BM25 index then see the enriched text.

The prompt gives the model the whole document and one chunk, and asks for a brief situating context. It ends: "Answer only with the succinct context and nothing else." The result is typically **50–100 tokens**. An illustrative example (the figures are made up):

> "This chunk is from ACME Corp's quarterly filing for Q2 2023, in the section on financial results. The company's revenue grew by 3% over the previous quarter."

### The results

Anthropic measured the **top-20 retrieval failure rate**, the share of questions where the relevant chunk wasn't in the top 20:

| Setup | Failure rate | Reduction |
|---|---|---|
| Standard embeddings | 5.7% | — |
| Contextual embeddings | 3.7% | 35% |
| Contextual embeddings + contextual BM25 | 2.9% | 49% |
| + reranking | 1.9% | 67% |

Each layer helps, and they compound: context makes chunks findable, BM25 catches exact terms (IDs, error codes, names) that embeddings blur, and a reranker sorts the candidates.

### The cost

Generating context means one model call per chunk, each including the full document, which sounds expensive. **Prompt caching** makes it cheap: the document is cached once and reused for each of its chunks. Anthropic estimated about **$1.02 per million document tokens**, one-time, with a small, fast model. Re-run it only for documents that change.

## Retrieve wide, rerank narrow

A practical pipeline:

1. **Hybrid retrieval**: run contextual embeddings and contextual BM25, fuse the lists (for example with reciprocal rank fusion), and take the top 100–150 candidates.
2. **Rerank** those candidates with a cross-encoder or reranking model that reads the query and each chunk together. It's slower per item but far more accurate than vector similarity.
3. **Pass the top 10–20** to the generator. In Anthropic's tests, 20 chunks did better than 10 or 5.

Ordering in the prompt matters too. *Lost in the Middle* (Liu et al.) found models use information best when it's at the **beginning or end** of long contexts, and that accuracy drops significantly in the middle. Put the strongest chunks first, and don't pad the context with marginal ones.

## Measure retrieval separately

You can't improve what you only measure end to end. Build a **retrieval eval**:

- 100–300 real questions, each labelled with the chunk or chunks that answer it.
- **Recall@k**: is a correct chunk in the top *k*? This is the number contextual retrieval moves.
- **MRR or nDCG**: how high does it rank?
- Slice by question type: keyword-heavy, paraphrased, multi-hop.

Then change one thing at a time (chunk size, context prompt, hybrid weights, reranker) and watch recall@k. Generation quality is a separate eval on top.

## When not to use RAG

If the whole knowledge base fits in the model's context window, Anthropic suggests under about **200,000 tokens** (roughly 500 pages), consider **putting it all in the prompt** with prompt caching. No chunking, no retrieval misses, and caching keeps repeated queries fast and cheap. RAG is for corpora that don't fit, or that change faster than you want to re-send them.

## In short

Retrieval misses usually come from chunks that lost their context. Split on structure, prepend a short model-written context to each chunk before building both embedding and BM25 indexes, retrieve wide with hybrid search, rerank narrow, and put the best chunks first. Measure recall@k on labelled questions so you know which change helped, and skip RAG when the corpus fits in the context window.
