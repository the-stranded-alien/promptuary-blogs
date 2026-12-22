---
title: "How HNSW vector search works, and how to tune M and ef for the recall you need"
dek: "Almost every vector database and pgvector index uses HNSW. Here is the layered graph behind it, what M, efConstruction and efSearch actually trade, a benchmark on a million vectors where exact search takes 23 ms and HNSW 0.2 ms, and the filtering trap that makes approximate search return too few rows."
date: 2026-10-05
topic: engineering
tags: [vector-search, rag, postgres, performance, databases]
takeaways:
  - "HNSW is a layered proximity graph: search starts on a sparse top layer and greedily descends, so query cost grows roughly logarithmically with the number of vectors."
  - "M sets graph density (memory, build time, recall ceiling); efSearch sets how much of the graph a query explores, and is the knob to tune per query."
  - "Measure recall against exact search on your own data, and watch filtered queries: filtering after an approximate scan can return fewer rows than you asked for."
sources:
  - title: "Efficient and robust approximate nearest neighbor search using Hierarchical Navigable Small World graphs"
    publisher: arXiv (Malkov and Yashunin)
    url: https://arxiv.org/abs/1603.09320
  - title: "Faiss indexes"
    publisher: Faiss wiki (Meta)
    url: https://github.com/facebookresearch/faiss/wiki/Faiss-indexes
  - title: "pgvector"
    publisher: GitHub (pgvector)
    url: https://github.com/pgvector/pgvector
---

Retrieval-augmented generation, semantic search and agent memory all come down to one operation: given a query embedding, find the nearest stored embeddings. Doing it exactly means comparing against every vector, which is fine for thousands and too slow for millions. The standard answer, inside pgvector, most vector databases and Faiss, is **HNSW** (Hierarchical Navigable Small World graphs, Malkov and Yashunin, 2016).

HNSW is approximate. It trades a little recall for a lot of speed, and you control that trade with three parameters. This post shows what they do, with numbers.

## The structure

HNSW builds a **graph** in which each vector links to some of its nearest neighbours, then stacks several of these graphs in **layers**:

- Every vector is in the bottom layer, linked densely to nearby vectors.
- Each vector also appears in higher layers with exponentially decreasing probability, so the upper layers are sparse, with long-range links.
- A search starts at an entry point on the top layer and greedily moves to whichever neighbour is closest to the query. When it can't get closer, it drops a layer and repeats with finer links.

It works like a skip list for geometry: coarse jumps first, then local refinement. The paper reports roughly logarithmic scaling of search cost with dataset size.

On the bottom layer, the search keeps a candidate list of size **ef** rather than following a single path. A bigger list explores more of the graph and is less likely to miss a true neighbour.

## The three knobs

| Parameter | What it controls | Costs |
|---|---|---|
| `M` | Links per vector per layer | Memory and build time grow with M; recall at a given ef improves |
| `efConstruction` | Candidate list size while inserting | Build time; a better-quality graph |
| `efSearch` | Candidate list size while querying | Query latency; recall |

`M` and `efConstruction` are fixed when you build the index. `efSearch` can change per query, so it's your runtime dial. In pgvector, the defaults are `m = 16`, `ef_construction = 64` and `hnsw.ef_search = 40`.

## A benchmark

One million 128-dimensional normalised vectors (clustered, more like real embeddings than uniform noise), Faiss 1.16, an Apple M4 laptop, one query at a time on one thread, measuring recall@10 against exact search:

```python
idx = faiss.IndexHNSWFlat(128, 16, faiss.METRIC_INNER_PRODUCT)
idx.hnsw.efConstruction = 200
idx.add(xb)                                   # 128 s on 8 threads
for ef in (16, 32, 64, 128, 256):
    idx.hnsw.efSearch = ef
    ...
```

| Search | Recall@10 | Latency per query |
|---|---|---|
| Exact (brute force) | 1.000 | 22.9 ms |
| HNSW, efSearch 16 | 0.777 | 0.09 ms |
| HNSW, efSearch 32 | 0.929 | 0.14 ms |
| HNSW, efSearch 64 | 0.983 | 0.21 ms |
| HNSW, efSearch 128 | 0.997 | 0.32 ms |
| HNSW, efSearch 256 | 1.000 | 0.54 ms |

At efSearch 64, HNSW finds 98.3% of the true top 10 about **100× faster** than brute force. Doubling ef from there cuts the remaining misses by more than half, at about 1.5× the latency.

Varying `M` on a smaller set (200,000 vectors, efSearch 32) shows the other trade:

| M | Recall@10 at efSearch 32 | Graph links | Build time |
|---|---|---|---|
| 8 | 0.787 | 13 MiB | 28 s |
| 16 | 0.930 | 25 MiB | 46 s |
| 32 | 0.969 | 50 MiB | 55 s |

A denser graph reaches high recall with less search effort, but its link storage doubles with M. That's on top of the vectors themselves (512 bytes each at 128 float32 dimensions, 6 KB at 1,536). The Faiss wiki lists memory per vector as the vector plus a term proportional to `M × 2 × 4` bytes.

## How to tune

1. **Build a ground truth.** Take a few hundred real queries, run exact search (a flat index, or `SET enable_indexscan = off` in Postgres) and store the true top-k.
2. **Pick M once.** 16 is a sound default. Go to 32 or more for high-dimensional data or very high recall targets if you can afford the memory.
3. **Build with a generous efConstruction.** It only costs build time, and a better graph helps every query.
4. **Sweep efSearch** and plot recall against latency. Choose the smallest ef that meets your recall target, and recheck as data grows or drifts.

Remember what recall means for RAG: missing the 9th-best chunk rarely changes an answer, but missing the *only* relevant chunk does. Look at failures on real queries, not just the average.

## The filtering trap

Real queries usually have conditions: this tenant, this language, documents from this year. With an approximate index, a naive plan finds the ef nearest candidates first and *then* applies the filter. If only 10% of rows match the filter and the search returned 40 candidates, you get about 4 rows back when you asked for 10, with no error.

Ways around it:

- **Iterative scans.** pgvector can keep scanning the graph until enough rows pass the filter (`hnsw.iterative_scan`). Per its README, pgvector 1.0 enables iterative scans by default for HNSW, bounded by `hnsw.max_scan_tuples`.
- **Partition or index per filter value** for high-selectivity filters, such as a partial index or a separate index per tenant.
- **Use exact search for very selective filters.** The pgvector README notes that exact indexes "work well for conditions that match a low percentage of rows". If a filter leaves a few thousand rows, brute force over those rows is fast and exact.

## Operational notes

- **Deletes are awkward.** The Faiss wiki says HNSW doesn't support removing vectors because it would break the graph. Databases mark deleted rows and clean up during vacuum or rebuilds, so heavy churn degrades graphs and needs periodic reindexing.
- **Build time is real.** Building over millions of vectors takes minutes to hours. Build with parallel workers and enough memory (in Postgres, `maintenance_work_mem`), and do it before peak traffic.
- **Re-embedding means rebuilding.** Changing embedding models changes every vector, so plan for a full rebuild alongside the old index.

## In short

HNSW searches a layered neighbour graph from coarse to fine, which is why it's around 100× faster than brute force at around 98% recall. Set `M` for the memory you can afford, build with a generous `efConstruction`, and tune `efSearch` against an exact ground truth from your own queries. Watch filtered queries, where a post-filter on an approximate scan can silently return too few results.
