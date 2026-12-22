---
title: "Hybrid search for RAG, measured: BM25, embeddings and reciprocal rank fusion on a real benchmark"
dek: "\"Combine keyword and vector search\" is standard RAG advice. On the SciFact benchmark, embeddings alone beat BM25, the textbook fusion setting did slightly worse than embeddings at the top of the list, and a different constant did best. Here is how BM25, dense retrieval and RRF work, the numbers, and how to evaluate fusion on your own data."
date: 2025-01-13
topic: ai-models
tags: [rag, search, embeddings, evaluation, python]
takeaways:
  - "BM25 and embeddings fail on different queries: on SciFact, BM25 beat embeddings on 50 of 300 queries even though embeddings won overall."
  - "Reciprocal rank fusion combines rankings using only positions, 1/(k + rank), so it needs no score calibration; the constant k controls how much the top ranks dominate."
  - "Fusion reliably improved deep recall (what a re-ranker sees) but not always the top 10; measure nDCG and recall at the depth you actually use before adopting it."
sources:
  - title: "Reciprocal Rank Fusion outperforms Condorcet and individual Rank Learning Methods"
    publisher: SIGIR 2009 (Cormack, Clarke, Büttcher)
    url: http://cormack.uwaterloo.ca/cormacksigir09-rrf.pdf
  - title: "BEIR: A Heterogenous Benchmark for Zero-shot Evaluation of Information Retrieval Models"
    publisher: arXiv (NeurIPS 2021 Datasets and Benchmarks)
    url: https://arxiv.org/abs/2104.08663
  - title: "Reciprocal rank fusion"
    publisher: Elasticsearch docs
    url: https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion
  - title: "BAAI/bge-small-en-v1.5"
    publisher: Hugging Face
    url: https://huggingface.co/BAAI/bge-small-en-v1.5
---

Retrieval-augmented generation lives or dies on retrieval: if the right passage isn't in the context, the model can't use it. The standard advice is **hybrid search**. Run a keyword search (BM25) and a vector search (embeddings), then merge the results, usually with **reciprocal rank fusion** (RRF).

The advice is sound on average, but "on average" hides a lot. This post explains each piece and then measures them on a public benchmark.

## Two kinds of retrieval

**BM25** scores a document by the query terms it contains, weighting rare terms more and dampening repeated ones. It's excellent at exact matches: error codes, product names, gene symbols, function names. It knows nothing about meaning: "heart attack" and "myocardial infarction" share no terms.

**Dense retrieval** embeds queries and documents as vectors, and nearness means semantic similarity. It handles paraphrase and synonyms, but it can blur exact identifiers and is only as good as the embedding model on your domain. The BEIR paper found BM25 a robust baseline across 18 datasets, and noted that dense models often generalise poorly to new domains.

Because they fail differently, combining them makes sense. The question is how.

## Reciprocal rank fusion

BM25 scores and cosine similarities are on different scales and can't be added directly. RRF sidesteps that by using only **positions**. From Cormack, Clarke and Büttcher (SIGIR 2009):

```text
RRF_score(d) = Σ over rankings r   1 / (k + rank_r(d))
```

A document ranked 1st in one list and 3rd in another scores `1/61 + 1/63` with the paper's `k = 60`. The paper says that value was fixed in a pilot study and never tuned afterwards. Elasticsearch also defaults `rank_constant` to 60. Its docs explain that a higher value gives lower-ranked documents more influence. With a large k, ranks 1 and 10 score almost the same. With a small k, the top of each list dominates.

```python
from collections import defaultdict

def rrf(rankings, k=60):
    score = defaultdict(float)
    for ranking in rankings:
        for rank, doc in enumerate(ranking, start=1):
            score[doc] += 1 / (k + rank)
    return sorted(score, key=score.get, reverse=True)
```

## The experiment

**SciFact** from BEIR: 5,183 scientific abstracts and 300 test claims, each with labelled supporting abstracts. Retrieval with:

- BM25 (`rank_bm25`, simple lowercase word tokens),
- dense: `BAAI/bge-small-en-v1.5` (384 dimensions) via `fastembed`, cosine similarity, using its query-side embedding,
- RRF over the top 100 of each, with k = 60 and k = 10.

| Method | nDCG@10 | Recall@10 | Recall@100 |
|---|---|---|---|
| BM25 | 0.652 | 0.774 | 0.873 |
| Dense (bge-small) | 0.720 | 0.845 | 0.953 |
| Hybrid RRF, k = 60 | 0.711 | 0.821 | **0.962** |
| Hybrid RRF, k = 10 | **0.726** | **0.863** | **0.962** |

Per query, BM25 beat dense on **50** queries, dense beat BM25 on 89, and they tied on the rest.

Three things to notice:

1. **The textbook setting didn't win at the top.** With k = 60, fusion scored slightly *below* dense alone on nDCG@10. BM25 was clearly the weaker retriever here, and a large k gives its mid-ranked documents nearly as much weight as dense's top hits.
2. **A smaller k did win.** At k = 10, the top of each list dominates, so documents ranked highly by *either* method rise. That beat both single retrievers on every metric.
3. **Deep recall improved either way.** Both fusions found 96.2% of relevant abstracts in the top 100, against 95.3% for dense and 87.3% for BM25. If a re-ranker reads the top 50–100 next, fusion's job is to get the document *into* that set, and it does.

That's one dataset and one small model. On domains full of identifiers, BM25 tends to be stronger, and fusion helps more. The point isn't that RRF is good or bad: it's that the right setting depends on your data, and you can measure it in an afternoon.

## Measuring it on your data

```python
import numpy as np

def ndcg10(ranked_ids, relevant):
    dcg = sum(1 / np.log2(i + 2) for i, d in enumerate(ranked_ids[:10]) if d in relevant)
    idcg = sum(1 / np.log2(i + 2) for i in range(min(len(relevant), 10)))
    return dcg / idcg

def recall(ranked_ids, relevant, n):
    return len(set(ranked_ids[:n]) & relevant) / len(relevant)
```

1. **Collect 100–300 real queries** with the documents that answer them. Sample them from logs and label by hand, or have a model propose labels that a human checks.
2. **Run each retriever and the fusions** and compute nDCG@10 and recall at the depth your pipeline uses (the number of chunks in the prompt, or the re-ranker's input size).
3. **Look at the disagreements.** The queries where BM25 wins show what your embedding model misses: often codes, names or rare terms. That can point to a better model, or to query rewriting.
4. **Sweep k** (or try weighted fusion) only after the basics work.

## Practical notes

- **Tokenisation matters for BM25.** Lowercasing and splitting on word characters is a weak baseline. Stemming, handling of hyphenated terms and code identifiers, and stop words all change results.
- **Use the model's query mode.** Many embedding models embed queries and passages differently. The bge-v1.5 model card recommends a query instruction ("Represent this sentence for searching relevant passages:") and notes that skipping it costs only a little.
- **Fuse with a re-ranker after it.** RRF is cheap and robust for building a candidate set. A cross-encoder re-ranker over the fused top 50 usually adds more to the top 10 than any fusion constant.
- **Keep filters consistent.** Both retrievers must apply the same permission and tenant filters before fusion, or fusion will happily surface a document one side shouldn't have returned.

## In short

BM25 and embeddings find different things, and RRF merges their rankings using positions alone, `1/(k + rank)`. On SciFact, fusion clearly improved recall at depth. At the top of the list, it only helped with a smaller k than the classic 60. Treat hybrid search as a hypothesis: label a few hundred real queries, measure at the depth you use, and pick the configuration your data supports.
