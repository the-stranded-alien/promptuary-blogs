---
title: "Consistent hashing: rings, virtual nodes, jump hash and Maglev"
dek: "Spreading keys across servers with hash(key) mod N works until N changes, and then almost every key moves. Consistent hashing fixes that by moving only about 1/N of keys when a server joins or leaves. This post explains the hash ring, why virtual nodes are essential, and two later designs from Google, jump consistent hash and Maglev, along with when to use each."
date: 2026-10-12
topic: engineering
tags: [distributed-systems, hashing, sharding, load-balancing, caching]
takeaways:
  - "With hash mod N, changing N remaps nearly every key; consistent hashing places servers and keys on a ring so a membership change only moves the keys next to the change, roughly 1/N of them."
  - "A plain ring balances poorly; virtual nodes (many tokens per server, as in Dynamo) even out load, spread a failed node's keys across all survivors, and let bigger machines take more tokens."
  - "Jump consistent hash needs no storage and balances almost perfectly but needs sequentially numbered buckets, which suits storage shards; Maglev hashing fills a lookup table for fast, even, minimally disruptive backend selection in load balancers."
sources:
  - title: "Dynamo: Amazon's Highly Available Key-value Store (SOSP 2007)"
    publisher: Amazon (DeCandia et al.)
    url: https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf
  - title: "A Fast, Minimal Memory, Consistent Hash Algorithm"
    publisher: arXiv (Lamping and Veach, Google, 2014)
    url: https://arxiv.org/abs/1406.2294
  - title: "Maglev: A Fast and Reliable Software Network Load Balancer (NSDI 2016)"
    publisher: Google Research (Eisenbud et al.)
    url: https://research.google.com/pubs/archive/44824.pdf
---

You have a cache cluster of 10 servers and you route each key with `hash(key) % 10`. Traffic grows, you add an eleventh server, and the hit rate collapses: suddenly almost every key maps somewhere new. The same thing happens when a server dies. For caches it means a stampede to the database. For data stores it means moving nearly the whole dataset.

**Consistent hashing** solves this. When the number of servers changes, only a small, proportional share of keys moves.

## Why mod N breaks

With `hash(key) % N`, a key stays put when N becomes N+1 only if both remainders happen to match, which is true for only about 1 in N+1 keys. Going from 10 to 11 servers moves roughly **90%** of keys, even though the ideal is to move only the ~9% the new server should own.

What we want, in the words of Lamping and Veach's paper on the subject: a distribution of data among servers such that servers can be added or removed **without totally reorganizing** the data.

## The hash ring

The classic construction, from Karger et al. (1997), cited by Dynamo:

1. Hash every **server** to a point on a circle (the hash space, wrapped around).
2. Hash every **key** to a point on the same circle.
3. A key belongs to the **first server clockwise** from it.

When a server joins, it takes over only the keys between its position and its predecessor's. When a server leaves, its keys pass to its clockwise neighbor. As the Dynamo paper puts it, the arrival or departure of a node **only affects its immediate neighbors**. Everyone else is untouched.

Lookup is a binary search over the sorted server positions: O(log S) for S points.

## Virtual nodes: making the ring fair

The basic ring has problems, which Dynamo's paper names directly:

- **Uneven load.** Random positions give servers arcs of very different lengths, so some own far more keys than others.
- **Ignores heterogeneity.** A big machine and a small one get the same expected share.

Dynamo's fix, now standard, is **virtual nodes**: each physical server is placed on the ring at **many** points ("tokens"). Its benefits, as Dynamo lists them:

- When a node becomes unavailable, its load is **dispersed evenly across all remaining nodes**, not dumped on one neighbor.
- When a node joins or returns, it takes a roughly equal share **from each** existing node.
- The number of tokens per node can be set by **capacity**, so bigger machines carry more.

The Lamping and Veach paper quantifies the balance problem for the ring: with 1 point per bucket, the standard error of bucket size is about 1.0 (some buckets get a tiny share, some five times their fair share). With 1,000 points per bucket it falls to about 0.03, at the cost of memory and a larger search.

### Replication on the ring

Dynamo also uses the ring for replication: a key is stored on the first **N** nodes clockwise, its **preference list**. With virtual nodes, the next N positions may belong to fewer than N physical machines, so Dynamo skips positions to make sure replicas land on **distinct physical nodes**.

### Fixed partitions

Dynamo's paper describes migrating to a further refinement, which gave the best load balance of the strategies it evaluated and shrank per-node membership data by three orders of magnitude: divide the hash space into **Q equal-sized partitions** up front, and assign partitions (tokens) to nodes, about Q/S each for S nodes. Joining nodes "steal" partitions and leaving nodes give theirs away. Partitioning and placement are decoupled, which makes rebalancing and bookkeeping simpler. Many sharded databases use this "fixed number of partitions, movable assignment" model.

## Jump consistent hash: no ring at all

Google's **jump consistent hash** (Lamping and Veach, 2014) takes a key and a number of buckets and returns a bucket in `[0, num_buckets)`, in about five lines of code:

```cpp
int32_t JumpConsistentHash(uint64_t key, int32_t num_buckets) {
  int64_t b = -1, j = 0;
  while (j < num_buckets) {
    b = j;
    key = key * 2862933555777941757ULL + 1;
    j = (b + 1) * (double(1LL << 31) / double((key >> 33) + 1));
  }
  return b;
}
```

The idea: when going from n to n+1 buckets, a balanced consistent hash must leave a key where it is with probability n/(n+1) and **jump** it to the new bucket with probability 1/(n+1). The algorithm uses the key as a random seed and computes only the points where the key jumps, so it takes fewer than ln(n) + 1 iterations on average.

Compared with the ring, the paper reports it needs **no storage**, is faster, and balances keys **better**. Its limitation: buckets must be numbered **sequentially**, and you can only add or remove at the **end**. That fits **data storage shards** (shard 0..N-1, with replication handling failures) better than caches whose arbitrary servers come and go.

## Maglev hashing: built for load balancers

**Maglev**, Google's software network load balancer (NSDI 2016), needs to pick a backend for every packet very fast, with two properties the paper names: **load balancing** (each backend gets an almost equal number of connections) and **minimal disruption** (when backends change, a connection is likely to go to the same backend as before).

Maglev hashing builds a **lookup table** of size M, a **prime** number (the paper's experiments use 65,537 and 655,373 entries):

1. For each backend, derive an `offset` and `skip` from two hashes of its name, giving a **permutation** of table positions: `(offset + j × skip) mod M`. M being prime makes every skip value cycle through all positions.
2. Backends take turns claiming their next preferred **unclaimed** position until the table is full.
3. A packet's 5-tuple hash indexes the table: an **O(1)** lookup.

Because backends take turns, each gets an almost equal share of the table. When the backend set changes and the table is rebuilt, most entries keep their owners. The paper describes this as perfect balance at the cost of slightly reduced resilience, and pairs the table with a **connection tracking** table so existing connections stick to their backend when possible.

## Which one to use

| Need | Good fit |
|---|---|
| Cache or storage nodes with arbitrary names that join and leave | Ring with virtual nodes (or rendezvous hashing) |
| Many partitions, rebalanced explicitly | Fixed partitions assigned to nodes (Dynamo strategy 3) |
| Numbered shards, grow at the end, memory-free | Jump consistent hash |
| Per-packet or per-request backend choice at high speed | Maglev-style lookup table, plus connection tracking |

Practical notes:

- **Use a good, stable hash** (not a language's randomized per-process hash) so every client computes the same mapping.
- **Hot keys** aren't solved by any of these. A single very popular key still lands on one node. Add replication or request coalescing for those.
- **Membership agreement** matters as much as the algorithm: clients with different views of the server list disagree on placement.

## In short

`hash % N` remaps nearly everything when N changes. Consistent hashing places servers and keys on a ring so membership changes move only the neighboring keys, about 1/N of the total. Virtual nodes make it balanced and capacity-aware, as in Dynamo. Jump consistent hash removes the ring entirely for sequentially numbered shards, and Maglev's lookup table gives load balancers O(1), evenly balanced, minimally disruptive backend selection.
