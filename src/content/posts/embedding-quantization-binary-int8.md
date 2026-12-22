---
title: "Embedding quantization for vector search: int8 and binary vectors with rescoring, measured"
dek: "A float32 embedding of 768 dimensions takes 3 KB. Binary quantization stores it in 96 bytes, 32 times smaller, at a real cost in ranking quality. On the SciFact benchmark, binary search plus rescoring of the top candidates gave back the full quality. Here is how both methods work and when to use them."
date: 2025-06-09
topic: ai-models
tags: [embeddings, vector-search, rag, quantization, pgvector]
takeaways:
  - "int8 scalar quantization (4x smaller) was effectively lossless here: nDCG@10 unchanged and 99.7% of the top 10 identical."
  - "Binary quantization (one bit per dimension, 32x smaller) alone lost about 6% nDCG and changed 43% of the top 10."
  - "Retrieving candidates with binary vectors and rescoring the top 40-100 with full-precision vectors recovered the full quality, so the big index can be tiny while exact vectors stay on disk."
sources:
  - title: "Binary and Scalar Embedding Quantization for Significantly Faster & Cheaper Retrieval"
    publisher: Hugging Face blog
    url: https://huggingface.co/blog/embedding-quantization
  - title: "pgvector (halfvec, bit, binary_quantize)"
    publisher: pgvector on GitHub
    url: https://github.com/pgvector/pgvector
  - title: "BEIR: A Heterogenous Benchmark for Zero-shot Evaluation of Information Retrieval Models"
    publisher: arXiv (NeurIPS 2021 Datasets and Benchmarks)
    url: https://arxiv.org/abs/2104.08663
---

Vector search costs memory. A 768-dimensional float32 embedding is 3,072 bytes, so 100 million documents need about 300 GB of vectors before any index overhead, and most vector indexes want that in RAM. **Quantization** shrinks each vector by storing fewer bits per dimension. This post measures how much retrieval quality that costs and how rescoring buys it back.

## Two ways to shrink an embedding

**Scalar (int8) quantization** maps each dimension's float range to 256 integer levels. You need the range, so you calibrate it on a sample. The Hugging Face write-up stresses that the calibration data strongly affects results. Storage: 1 byte per dimension, 4× smaller.

```python
lo, hi = D.min(0), D.max(0)                 # per-dimension range from the corpus
scale = (hi - lo) / 255
D8 = np.round((D - lo) / scale).astype(np.uint8)
```

**Binary quantization** keeps only the sign of each dimension of a normalized embedding: positive is 1, otherwise 0. Comparison becomes **Hamming distance**, a XOR and a popcount, which CPUs do very fast. Storage: 1 bit per dimension, 32× smaller.

```python
Db = np.packbits(D > 0, axis=1)             # 768 dims -> 96 bytes
ham = popcount(Db ^ Qb)                     # lower = more similar
```

**Rescoring** combines them. Retrieve candidates with the cheap vectors, then re-rank only those candidates with full-precision vectors. The HF write-up retrieves `rescore_multiplier × top_k` candidates with the binary index before re-ranking.

## The experiment

BEIR SciFact (5,183 scientific abstracts, 300 test queries with labelled answers), embedded with `BAAI/bge-base-en-v1.5` (768 dimensions, normalized). Exact brute-force search for every variant, so the comparison isolates quantization from any approximate index. For each method: nDCG@10 against the labels, and how much of the float32 top 10 it reproduced.

| Method | Bytes/vector | Corpus size | nDCG@10 | Top-10 overlap with float32 |
|---|---|---|---|---|
| float32 | 3,072 | 15.92 MB | 0.736 | 1.000 |
| int8, per-dimension calibration | 768 | 3.98 MB | 0.736 | 0.997 |
| binary, Hamming only | 96 | 0.50 MB | 0.694 | 0.571 |
| binary top-40, rescored in float32 | 96 + rescoring | 0.50 MB in memory | 0.738 | 0.871 |
| binary top-100, rescored in float32 | 96 + rescoring | 0.50 MB in memory | 0.740 | 0.956 |

## Reading the results

**int8 is nearly free.** Same nDCG to three decimals and 99.7% of top-10 results identical, at a quarter of the memory. For most systems, this is the default choice.

**Binary alone is a real trade-off.** nDCG fell about 6% (0.736 to 0.694), and 43% of the top-10 results changed. One bit per dimension can't tell "slightly positive" from "strongly positive", so close candidates shuffle. That's acceptable for a first pass but not for a final ranking.

**Rescoring restores quality.** Ranking the 40 best binary candidates with full-precision vectors brought nDCG back to 0.738, and 100 candidates to 0.740. Both are within noise of float32: on 300 queries, differences of a few thousandths aren't meaningful. Overlap with the float32 top 10 rose to 95.6% at 100 candidates.

In this test I rescored with full-precision *document* vectors, kept out of the main index (on disk or in a cheaper store) and fetched only for the candidates. The HF write-up describes a cheaper variant that rescores with the float32 *query* against binary or int8 document vectors. They report that binary keeps about 92.5% of retrieval performance without rescoring and about 96% with it, and that rescoring int8 with a multiplier of 4–5 keeps about 99%.

## Caveats

- **Model dependence.** The HF authors found some models, e5-base-v2 for example, lost much more under quantization. Measure with *your* model and data, not a leaderboard.
- **Calibration for int8.** Ranges from a non-representative sample clip real values. Recalibrate when your corpus changes a lot.
- **Normalization.** Binary quantization by sign assumes embeddings centred around zero, and works best on normalized embeddings. Check your model's output before relying on it.
- **Approximate indexes add their own error.** HNSW or IVF on top of quantized vectors compounds two approximations. Evaluate the full pipeline, and keep the rescoring step.

## Doing it in Postgres

pgvector supports both ideas directly. Its README shows an HNSW **expression index** on `binary_quantize(embedding)` with Hamming distance (`<~>`), then a query that fetches the top 20 by Hamming distance and re-ranks them by cosine distance on the original column:

```sql
CREATE INDEX ON items USING hnsw ((binary_quantize(embedding)::bit(768)) bit_hamming_ops);

SELECT * FROM (
    SELECT * FROM items
    ORDER BY binary_quantize(embedding)::bit(768) <~> binary_quantize($1)
    LIMIT 100
) AS candidates ORDER BY embedding <=> $1 LIMIT 10;
```

There's also `halfvec`, half-precision storage at 2 bytes per dimension, for a simple 2× saving with no calibration.

## Choosing

- **Memory is fine:** use float32 or `halfvec`, and stop here.
- **Need about 4× smaller:** int8 with calibration. Expect no measurable quality loss, but verify.
- **Need 32× smaller, or very fast first-pass search:** binary for candidates, plus rescoring of the top 40–100 with higher-precision vectors kept on disk or in a cheaper tier.
- **Always:** measure nDCG or recall at the depth your RAG pipeline uses, before and after.

## In short

Quantization trades bits per dimension for memory. On SciFact, int8 cost nothing measurable at 4× smaller. Binary cost about 6% nDCG at 32× smaller, until the top 40–100 binary candidates were rescored with full-precision vectors, which restored float32 quality. A tiny binary index plus a rescoring step lets very large corpora fit in RAM.
