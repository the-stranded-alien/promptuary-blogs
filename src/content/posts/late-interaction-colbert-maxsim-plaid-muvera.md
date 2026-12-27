---
title: "Late interaction retrieval: how ColBERT, MaxSim, PLAID and MUVERA work"
dek: "Why storing one vector per token beats one vector per passage on hard queries, what it costs in storage and latency, and how compression, centroid pruning and fixed dimensional encodings make it practical."
date: 2026-12-27
topic: ai-models
tags: [retrieval, rag, embeddings, vector-search, search]
featured: false
takeaways:
  - "Late interaction keeps one vector per token and scores a document as the sum, over query tokens, of the best match in that document (MaxSim), so a query keeps its separate pieces instead of being squeezed into one point."
  - "The cost is storage and candidate generation, not scoring: ColBERTv2 cut a 154 GiB MS MARCO index to 16 to 25 GiB with centroid-plus-residual compression, and PLAID and MUVERA then cut search latency by avoiding most of the full scoring."
  - "For most teams the practical entry point is not a standalone ColBERT index but a reranking stage: retrieve with a single-vector or hybrid search, then rerank the top tens or hundreds with MaxSim."
sources:
  - title: "ColBERT: Efficient and Effective Passage Search via Contextualized Late Interaction over BERT"
    publisher: "arXiv (Khattab and Zaharia, SIGIR 2020)"
    url: https://arxiv.org/abs/2004.12832
  - title: "ColBERTv2: Effective and Efficient Retrieval via Lightweight Late Interaction"
    publisher: "arXiv (Santhanam et al., NAACL 2022)"
    url: https://arxiv.org/abs/2112.01488
  - title: "PLAID: An Efficient Engine for Late Interaction Retrieval"
    publisher: "arXiv (Santhanam et al., CIKM 2022)"
    url: https://arxiv.org/abs/2205.09707
  - title: "MUVERA: Multi-Vector Retrieval via Fixed Dimensional Encodings"
    publisher: "arXiv (Dhulipala et al.)"
    url: https://arxiv.org/abs/2405.19504
  - title: "Multivector Search and Late Interaction (ColBERT)"
    publisher: "Qdrant documentation"
    url: https://qdrant.tech/documentation/tutorials-search-engineering/using-multivector-representations/
  - title: "Announcing the Vespa ColBERT embedder"
    publisher: "Vespa blog (Jo Kristian Bergum, 14 Feb 2024)"
    url: https://blog.vespa.ai/announcing-colbert-embedder-in-vespa/
further:
  - title: "stanford-futuredata/ColBERT"
    publisher: "GitHub (MIT licence)"
    url: https://github.com/stanford-futuredata/ColBERT
---

A single-vector embedding model has to squeeze a whole passage into one point, and a whole query into another. That works well for "what is this about?" and badly for queries with several separate requirements, such as a rare entity plus a condition plus a time frame. The compression happens before the query is known, so the passage vector cannot be tuned to the question being asked.

**Late interaction** keeps the detail. It encodes the query and the passage independently, like a bi-encoder, but keeps one vector per token and delays the comparison until search time. ColBERT introduced the design in 2020. Two later systems, PLAID (2022) and MUVERA (2024), tackled its real problem: a lot of vectors per document. This post covers the scoring function, why it is expensive, how those two systems fix the cost, and how to adopt it without running a research codebase. It builds on the posts on hybrid search, embedding training and HNSW tuning; read those first if retrieval basics are new.

## The scoring function: MaxSim

Take a query with vectors `q_1 … q_N` and a passage with vectors `d_1 … d_M`, all L2-normalised. ColBERT scores the pair as:

```
S(q, d) = Σ_i  max_j  (q_i · d_j)
```

Each query token picks the passage token it matches best, and the best-match scores are summed. This is MaxSim. The ColBERTv2 paper describes the intuition: align each query token with the most contextually relevant passage token, then combine the partial scores. Because every vector comes from a transformer that has read the surrounding text, the "token" `bank` in a passage about rivers is a different vector from `bank` in a passage about loans.

```python
import numpy as np

def maxsim(Q: np.ndarray, D: np.ndarray) -> float:
    """Q: (n_query_tokens, dim), D: (n_doc_tokens, dim); rows L2-normalised."""
    return float((Q @ D.T).max(axis=1).sum())
```

### What the encoder does

Details from the original paper that matter when you integrate it:

- Queries get a `[Q]` marker after `[CLS]`, and documents get `[D]`. A query shorter than a fixed length `N_q` is padded with BERT's `[mask]` tokens, and a longer one is truncated; the paper fixes `N_q = 32`. The authors describe the padding as a soft, learned query expansion and report that it matters for quality. Documents are not padded.
- A linear layer with no activation projects BERT's output down to a small dimension, 128 in the main configuration, and the output is L2-normalised so a dot product equals cosine similarity.
- Document embeddings of punctuation symbols are dropped to save space.

Training uses triples of query, positive passage and negative passage with a pairwise softmax cross-entropy loss over the MaxSim scores. Nothing about the final score requires the query and passage to attend to each other, which is why the passage side can be computed once, offline.

### Why this sits between bi-encoders and cross-encoders

| | Bi-encoder (one vector) | Late interaction | Cross-encoder |
|---|---|---|---|
| Passage side precomputed | Yes | Yes | No |
| Query–passage token interaction | None (one dot product) | Per-token max, after encoding | Full attention |
| Stored per passage | 1 vector | tens to hundreds of vectors | Nothing |
| Typical use | First-stage retrieval | Retrieval or reranking | Reranking only |

The ColBERT paper's MS MARCO results show the trade. Re-ranking BM25's top 1000 with ColBERT reached MRR@10 34.9 in 61 ms per query and about 7 billion FLOPs, against 34.7 (their reimplementation: 36.0) for BERT-base at 10,700 ms and about 97 trillion FLOPs. End to end over all 8.8M passages, ColBERT retrieved with MRR@10 36.0 and Recall@1000 of 96.8 at 458 ms, compared with Recall@1000 of 85.7 for a tuned BM25. These are 2020 numbers on one benchmark with specific hardware (a Tesla V100 for the GPU runs); read them as the shape of the trade, not as current performance.

## The real cost: index size

If a passage has 100 tokens, you store about 100 vectors. For 128 dimensions at 16-bit precision that is 256 bytes per vector. The original paper's MS MARCO index took 154 GiB at 2 bytes per dimension (286 GiB at 4 bytes). That number is the reason most teams in 2021 did not try this. The paper also showed the knobs: shrinking to 24 dimensions at 2 bytes cut it to 27 GiB for a MRR@10 of 33.9 versus 34.9 for the 128-dimension configuration, in the re-ranking setup.

### ColBERTv2: centroid plus residual

ColBERTv2 observed that token vectors cluster tightly around regions that correspond to specific word senses. So it runs k-means over token embeddings to get a set of centroids `C`, and stores each vector as:

- the ID of its nearest centroid (4 bytes), and
- a **residual** `r = v − C_t`, with each dimension quantised to 1 or 2 bits (16 or 32 bytes for 128 dimensions).

That is 20 or 36 bytes per vector instead of 256. At search time the vector is approximated as `C_t + r̃`. On MS MARCO the index fell from 154 GiB to 16 GiB (1-bit) or 25 GiB (2-bit), a 6 to 10 times reduction, including 4.5 GiB for the inverted list. The paper also reports that this matches the storage of a typical single-vector model at 768 dimensions in float32.

ColBERTv2 also changed training. For each training query it retrieves candidates with an existing ColBERT index, scores them with a 22M-parameter MiniLM cross-encoder, and distils those scores into ColBERT with a KL-divergence loss over 64-passage lists, plus in-batch negatives. This "denoised supervision" improves quality on its own and is separate from the compression.

## Candidate generation and PLAID

A ColBERT index is searched in two steps. First, find candidate passages: for each query token vector, look up the nearest centroids (`nprobe`) and gather the passages that have a token in those clusters. Second, fetch those passages' compressed vectors, decompress them and compute MaxSim. The PLAID paper profiled this and found that gathering and decompressing residuals dominated latency.

PLAID's observation: the centroids alone are a good proxy. In its experiments, when it took 10·k passages ranked using only centroids, those passages contained over 99% of the top k that full ColBERTv2 returned. It also found that for a given query, a small tail of centroids carries far higher relevance scores than the rest. From those two facts it builds a four-stage pipeline:

1. **Candidate generation.** Compute the query-to-centroid score matrix `C · Qᵀ` and take passages in the top `nprobe` centroids per query token. PLAID keys the inverted list by passage ID rather than embedding ID, which on the 140M-passage MS MARCO v2 collection cut the list from 71 GB to 27 GB.
2. **Centroid pruning, then centroid interaction.** Score each candidate with MaxSim after replacing each passage vector by its centroid. Centroids whose best query score is below a threshold (`t_cs`) are dropped first. Keep the top `ndocs` passages.
3. **Centroid interaction again**, over the survivors, keeping the top `ndocs/4`.
4. **Decompress and run full MaxSim** on the survivors only.

The paper's settings scale with the depth `k` requested: for k = 10 it uses `nprobe` 1, `t_cs` 0.5, `ndocs` 256; for k = 100, 2, 0.45, 1024; for k = 1000, 4, 0.4, 4096. Against vanilla ColBERTv2 it reports up to 7 times lower latency on GPU and up to 45 times on CPU, reaching tens of milliseconds on GPU and tens to a few hundred milliseconds on CPU at 140M passages, with no loss in quality reported in the abstract. The ColBERT repository's `main` branch implements ColBERTv2 with PLAID and exposes `ncells`, `centroid_score_threshold` and `ndocs` as search settings.

## MUVERA: turn multi-vector search into single-vector search

PLAID is still a bespoke engine. MUVERA asks a different question: can you approximate the MaxSim score (which the paper calls Chamfer similarity) with one ordinary dot product, so any approximate nearest neighbour index can do the first stage?

It builds a **fixed dimensional encoding** (FDE) of each set of vectors:

1. Partition the space with a SimHash of `k_sim` random hyperplanes, giving `B = 2^k_sim` buckets.
2. For a **query**, sum the token vectors that land in each bucket. For a **document**, average them. The FDE is the concatenation over buckets, so the inner product of two FDEs adds up per-bucket sums of dot products.
3. For documents only, a bucket with no vectors is filled with the closest vector (by Hamming distance between bucket codes), because otherwise a query token in an empty bucket matches nothing. This is not done for queries, since it would count one query token several times.
4. Optionally project each bucket block with a random ±1 matrix to `d_proj` dimensions, repeat the whole process `R_reps` times with independent partitions, and concatenate. The final dimension is `B · d_proj · R_reps`.

The paper proves that this gives an ε-additive approximation of normalised Chamfer similarity. In experiments, the authors evaluate FDEs of 10,240 dimensions, compressed 32 times with product quantisation to 1,280 bytes. They report that FDE retrieval reaches the same recall as the earlier heuristic (retrieve neighbours per query token, union them) while retrieving 2 to 5 times fewer candidates, and, on six BEIR datasets against PLAID, about 10% higher recall with about 90% lower latency on average. Two caveats from the paper: they did not beat PLAID on MS MARCO, which PLAID was tuned for, and k-means partitioning did not improve on SimHash and loses the useful property that FDE construction needs no training data.

A toy version is below. It uses synthetic clustered vectors, so it only demonstrates the mechanism, not real retrieval quality. In my run (2,000 documents of 60 tokens, 64 dimensions, `k_sim = 4`, `d_proj = 16`, 10 repetitions, 2,560-dimension FDEs), FDE scores correlated at about 0.93 with exact MaxSim, and all of the exact top 10 appeared in the FDE top 50.

```python
def fde(X, planes, proj, is_doc):
    """X: (n, d) unit vectors. planes: (reps, k_sim, d). proj: (reps, d, d_proj)."""
    reps, k_sim, d = planes.shape
    B, out = 2 ** k_sim, []
    for r in range(reps):
        code = ((X @ planes[r].T > 0) * (1 << np.arange(k_sim))).sum(1)
        M = np.zeros((B, d))
        for k in range(B):
            hit = code == k
            if hit.any():
                M[k] = X[hit].mean(0) if is_doc else X[hit].sum(0)
            elif is_doc:  # fill_empty_clusters, documents only
                ham = [bin(int(c) ^ k).count("1") for c in code]
                M[k] = X[int(np.argmin(ham))]
        out.append((M @ proj[r]).ravel())
    return np.concatenate(out)
# score(query, doc) ≈ fde(Q, ..., False) @ fde(D, ..., True)
```

## Using it in practice

You rarely need the full research stack. The two most common deployments:

**Rerank stage.** Qdrant's documentation recommends exactly this: store a dense vector for first-pass retrieval and a ColBERT multivector for reranking, and turn off HNSW on the multivector (`hnsw_config=HnswConfigDiff(m=0)`) because indexing every token vector causes high RAM use and slow inserts. The query prefetches with the dense vector, then reranks with the multivector. Vespa takes the same approach: its ColBERT embedder can store token vectors binarised to int8 (a 128-float vector packed into 16 bytes, 32 times smaller), and the Vespa post uses ColBERT as a second-phase ranker over the top 50 hits of a first-stage E5 retriever. On trec-covid it reports nDCG@10 of 0.7449 for E5 alone and 0.7939 for E5 followed by ColBERT (0.8003 with compressed vectors). That is one vendor's benchmark on one dataset.

```python
client.create_collection(
    collection_name="docs",
    vectors_config={
        "dense": models.VectorParams(size=384, distance=models.Distance.COSINE),
        "colbert": models.VectorParams(
            size=128, distance=models.Distance.COSINE,
            multivector_config=models.MultiVectorConfig(
                comparator=models.MultiVectorComparator.MAX_SIM),
            hnsw_config=models.HnswConfigDiff(m=0),
        ),
    },
)
```

**Full retrieval.** Use a PLAID-based index (the Stanford repository, or tools built on it) when a rerank over a first-stage candidate list is not enough, for example when the first stage misses documents that only token-level matching would find. Expect to own index building: centroids come from k-means over a sample of the corpus's token vectors, so check how your tooling handles documents added later before committing.

### Trade-offs and common mistakes

- **Storage is the budget.** Estimate `documents × tokens × bytes per vector` before choosing. Compression (ColBERTv2 residuals, int8 binarisation) trades a small quality loss for a large size reduction; check it on your own data.
- **Reranking only sees the first stage's candidates.** If recall at the first stage is poor, a better reranker cannot fix it. Measure first-stage recall at your rerank depth.
- **Query length is fixed.** ColBERT pads or truncates to `N_q`, so very long queries are cut. Check how your model and library handle it.
- **Mix of models.** The query and document encoders, the dimension, and the normalisation must match the model the index was built with. Reindex if you swap the model.
- **Long documents.** Token counts, and so storage, grow linearly. Chunk as you would for a single-vector system, and score chunks, then aggregate.
- **Out-of-domain claims.** The ColBERTv2 authors built LoTTE (long-tail topics) to test beyond MS MARCO, but no public benchmark replaces a test set from your own queries.

### Choosing

| Situation | Choice |
|---|---|
| Short passages, keyword and meaning mix, small corpus | Hybrid BM25 plus dense; add a reranker only if evaluation shows a gap |
| Hybrid is good but ordering of top 20–100 is weak | MaxSim rerank over stored multivectors (Qdrant, Vespa) |
| Millions of passages, need token-level matching at first stage | PLAID-style engine, or FDE plus ANN index if your database supports it |
| Latency budget is tight and storage is tight | Single-vector with quantisation |
| Highest quality on a small candidate list, latency allowed | Cross-encoder |

## In short

- Late interaction scores a passage as the sum over query tokens of the best-matching passage token (MaxSim). Passage vectors are precomputed, the query is not squeezed into a single point, and no cross-attention happens at query time.
- The price is one vector per token. ColBERTv2's centroid-plus-residual compression shrank a 154 GiB index to 16 to 25 GiB.
- PLAID speeds up search by scoring with centroids first and decompressing only the few survivors. MUVERA turns the multi-vector comparison into a single dot product on fixed-size encodings, so an ordinary ANN index can do the first stage.
- Start with the rerank pattern, measure first-stage recall and your own query set, and move to a full multi-vector index only if the data says you need it.
