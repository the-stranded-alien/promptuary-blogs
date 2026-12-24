---
title: "Approximate membership filters: Bloom, cuckoo and xor filters, measured"
dek: "A filter that says 'definitely not here' in a few bits per key saves a disk read, a network call or a heap fetch. This post builds a Bloom filter, a cuckoo filter and an xor filter, measures their space and false-positive rates, and shows when each one is the right choice."
date: 2026-12-24
topic: engineering
tags: [data-structures, bloom-filter, databases, performance, storage-engines]
featured: false
takeaways:
  - "A Bloom filter needs about 1.44 × log2(1/ε) bits per key at its best, which is 44% above the theoretical minimum of log2(1/ε); the measured filter here used 9.6 bits per key for a 1% false-positive rate."
  - "Cuckoo filters add deletion and beat Bloom on space below about a 3% false-positive rate, but they fail inserts near 95% load and can only delete keys that were really inserted; xor and binary fuse filters get within roughly 8–23% of the minimum, but only for a static key set."
  - "A filter is sized for a planned key count: the Bloom filter measured here went from a 1% to a 15.7% false-positive rate when it held twice the keys it was sized for, so size from the real count and rebuild when it grows."
sources:
  - title: "Xor Filters: Faster and Smaller Than Bloom and Cuckoo Filters"
    publisher: "ACM Journal of Experimental Algorithmics (Graf and Lemire), arXiv:1912.08258"
    url: https://arxiv.org/abs/1912.08258
  - title: "Binary Fuse Filters: Fast and Smaller Than Xor Filters"
    publisher: "ACM Journal of Experimental Algorithmics (Graf and Lemire), arXiv:2201.01174"
    url: https://arxiv.org/abs/2201.01174
  - title: "Cuckoo Filter: Practically Better Than Bloom"
    publisher: "ACM CoNEXT 2014 (Fan, Andersen, Kaminsky, Mitzenmacher)"
    url: https://www.cs.cmu.edu/~dga/papers/cuckoo-conext2014.pdf
  - title: "Less Hashing, Same Performance: Building a Better Bloom Filter"
    publisher: "Random Structures and Algorithms (Kirsch and Mitzenmacher, 2008)"
    url: https://www.eecs.harvard.edu/~michaelm/postscripts/rsa2008.pdf
  - title: "RocksDB Bloom Filter"
    publisher: RocksDB wiki (Meta)
    url: https://github.com/facebook/rocksdb/wiki/RocksDB-Bloom-Filter
  - title: "LevelDB documentation: Filters"
    publisher: Google (LevelDB repository)
    url: https://github.com/google/leveldb/blob/main/doc/index.md
  - title: "F.4. bloom — bloom filter index access method"
    publisher: PostgreSQL documentation
    url: https://www.postgresql.org/docs/current/bloom.html
further:
  - title: "xor_singleheader: binary fuse and xor filters in C"
    publisher: FastFilter (GitHub)
    url: https://github.com/FastFilter/xor_singleheader
---

Many systems ask the same question millions of times: is this key in that set? A key-value store asks it of every file before reading the file from disk. A cache asks it before a network call. A crawler asks whether it has seen a URL. When the answer is usually "no", the expensive check is wasted nearly every time.

An **approximate membership filter** answers from a few bits per key. It never says "no" for a key that is in the set (no false negatives), but it sometimes says "maybe" for a key that is not (a false positive, at a rate ε you choose). LevelDB's documentation says a filter policy cuts unnecessary disk reads on `Get()` by roughly 100x, with the example setting `NewBloomFilterPolicy(10)`: ten bits per key.

This post builds three filters in Python, measures them, and explains the trade-offs. My code is a teaching implementation, so the numbers below are about space and error rate, not speed. I check them against the papers.

## The bound everything is compared to

To get a false-positive probability ε you need at least log2(1/ε) bits per key. For ε = 1% that is 6.64 bits. The papers measure every design by how far above that line it sits (Graf and Lemire, 2020 and 2022).

## Bloom filter: simple, and 44% above the bound

A Bloom filter is an array of m bits and k hash functions. To add a key, set the k bits its hashes point to. To query, check that all k bits are set. One unset bit proves absence. A false positive happens when other keys have set all k bits by chance.

For n keys and target ε, the usual sizing is m = n·ln(1/ε) / (ln 2)² bits and k = log2(1/ε) hash functions. That works out to 1.44 × log2(1/ε) bits per key, which is the "44% more than the lower bound" figure in the papers. At 1% you need k = 7, so a lookup of a present key touches 7 random locations in memory.

You do not need 7 independent hashes. Kirsch and Mitzenmacher show that two hash functions, combined as gᵢ(x) = h1(x) + i·h2(x), give the same asymptotic false-positive probability. In practice, you compute one 64-bit hash and split it in two:

```python
import math

M = (1 << 64) - 1
def mix(x, seed=0):                      # splitmix64-style finaliser
    x = (x + seed * 0x9E3779B97F4A7C15 + 0x9E3779B97F4A7C15) & M
    x = ((x ^ (x >> 30)) * 0xBF58476D1CE4E5B9) & M
    x = ((x ^ (x >> 27)) * 0x94D049BB133111EB) & M
    return x ^ (x >> 31)

class Bloom:
    def __init__(self, n, eps):
        self.m = math.ceil(-n * math.log(eps) / math.log(2) ** 2)
        self.k = round(-math.log2(eps))
        self.bits = bytearray((self.m + 7) // 8)
    def _idx(self, key):
        h = mix(key)
        h1, h2 = h & 0xFFFFFFFF, (h >> 32) | 1   # odd step
        return [(h1 + i * h2) % self.m for i in range(self.k)]
    def add(self, key):
        for i in self._idx(key):
            self.bits[i >> 3] |= 1 << (i & 7)
    def __contains__(self, key):
        return all(self.bits[i >> 3] >> (i & 7) & 1 for i in self._idx(key))
```

### Bloom filters in real systems

RocksDB's wiki lists the trade-off at several settings: about 4.9 bits per key gives a 10% false-positive rate, 9.9 bits gives 1%, and 15.5 bits gives 0.1%. Its current filter is not the textbook one. With `format_version=5` (RocksDB 6.6 and later) it uses a cache-local layout, where a key's probes are confined to one small block, so a lookup should cost about one cache miss. The wiki's example for that layout has an average 0.95% false-positive rate against 0.84% for the unrestricted design. The xor paper makes the same point: blocked variants typically need about 30% more space for the same error rate.

PostgreSQL's `bloom` extension uses the idea differently, as an index. Each row gets a fixed-size signature (default 80 bits, `length` rounded to a multiple of 16) and a scan compares signatures. It is lossy, so every hit is rechecked against the heap (`Recheck Cond` in `EXPLAIN`). It supports only `=` and has operator classes only for `int4` and `text`. The docs' benchmark uses one bloom index on six integer columns to serve queries on any two of them: 153 MB and about 22.6 ms, against 357 ms for a sequential scan. Six single-column btrees were faster still (about 0.05 ms) but used 531 MB.

## Cuckoo filter: deletion, and better below ~3% error

A standard Bloom filter cannot delete: clearing a bit may erase evidence for other keys. A cuckoo filter stores a short **fingerprint** of each key in a table of buckets, with 4 entries per bucket. Each key has two candidate buckets. To insert, put the fingerprint in either bucket if one has room. If both are full, evict an existing fingerprint, move it to its other bucket, and repeat up to a limit.

The problem: to find an evicted fingerprint's other bucket you need the original key, and you only stored the fingerprint. The paper's answer, *partial-key cuckoo hashing*, is to derive the second bucket from the first and the fingerprint alone:

```text
i1 = hash(x)
i2 = i1 XOR hash(fingerprint)
```

XOR is its own inverse, so from either bucket and the fingerprint you reach the other. In the simple form shown here, the table size must therefore be a power of two. Lookup reads both buckets and compares fingerprints.

The false-positive rate depends on fingerprint size f and bucket size b: each lookup compares against up to 2b stored fingerprints, so ε ≈ 2b / 2^f. Solving for f gives log2(1/ε) + log2(2b) bits per entry, divided by the load factor α. With b = 4, α is about 95%. The paper's semi-sorting trick saves one more bit per entry, and with it cuckoo filters use less space than Bloom filters when ε is below about 3%.

Deletion is supported: remove one matching fingerprint from either bucket. Two caveats from the paper. First, you may only delete keys that you know were inserted; deleting a never-inserted key can remove another key's fingerprint and create a false negative. The paper says this holds for every deletion-capable filter. Second, inserting the same key more than 2b times overflows its two buckets, so duplicates need handling.

## Xor and binary fuse filters: smallest, but static

If the key set is fixed (an SSTable, a published blocklist), you can build a filter that is nearly optimal. The **xor filter** stores one fingerprint per array slot and arranges the array so that, for every key x in the set:

```text
fingerprint(x) = B[h0(x)] XOR B[h1(x)] XOR B[h2(x)]
```

A query computes three positions, XORs three slots, and compares to the key's fingerprint. A key outside the set matches only by chance, about 2^-f for f-bit fingerprints.

Construction is the interesting part. The array has about 1.23·n slots, split into three segments, one per hash function. Count how many keys land in each slot. A slot hit by exactly one key is *peelable*: remove that key, decrement its other two slots, and repeat, pushing keys onto a stack. If every key gets peeled, you walk the stack in reverse and set each key's own slot so the XOR equation holds. Each key's own slot (the one it was peeled from) is set last for that key, so it can be chosen freely to make the XOR come out right, and the keys peeled before it, which are processed after it in reverse order, are not disturbed. If peeling stalls, choose a new hash seed and retry. The paper reports that for large sets, the success probability per attempt is high, and an array of 1.23n + 32 slots succeeds more than 90% of the time even for small sets.

Binary fuse filters (Graf and Lemire, 2022) make the three positions fall in nearby segments, which lets the array shrink to about 1.125n slots (3-wise) or 1.075n (4-wise). The authors measure about 8.6 bits per key (7.5% over the minimum) at 8-bit fingerprints, against 9.84 bits (23% over) for the xor filter. The FastFilter C library implements them (`binary_fuse8_populate` and friends). Its README says keys must be 64-bit integers, so hash strings first, duplicates should be removed before building, and construction needs about 24 bytes of temporary memory per key.

## Measured: space and false-positive rate

I wrote all three filters in Python (the Bloom class above, a cuckoo filter with b = 4 buckets and random-walk eviction, and a three-segment xor filter with peeling), loaded 124,000 random 40-bit keys, and queried 400,000 keys known not to be present. The count was chosen so the cuckoo table (2^15 buckets × 4 entries) was 94.6% full.

| Filter | Bits per key | Measured false-positive rate | False negatives |
|---|---|---|---|
| Bloom, ε = 1%, k = 7 | 9.59 | 1.02% | 0 |
| Bloom, ε = 0.1%, k = 10 | 14.38 | 0.099% | 0 |
| Cuckoo, f = 8, b = 4 | 8.46 | 2.93% | 0 |
| Cuckoo, f = 12, b = 4 | 12.68 | 0.19% | 0 |
| Xor, 8-bit | 9.84 | 0.37% | 0 |
| Xor, 16-bit | 19.68 | 0.001% | 0 |

Read it this way. The Bloom rows match the formulas, and the xor 8-bit row matches the 9.84 bits per key the xor paper reports. The cuckoo f = 8 row is under its 2b/2^f = 3.1% bound. At about 9–10 bits per key, the xor filter gives 0.37% where Bloom gives 1%, so the same memory buys about a 2.7x lower error rate. Cuckoo at 8.5 bits gives 2.9%: it uses less space, but only because it accepts a higher error rate. These are Python teaching implementations with one random seed each; use them to check the shape, not to benchmark speed.

Two more measurements show the failure modes.

**Overfilling a Bloom filter.** I sized one for 100,000 keys at ε = 1% and kept adding:

| Keys held | False-positive rate |
|---|---|
| 50,000 | 0.03% |
| 100,000 | 1.01% |
| 200,000 | 15.7% |
| 400,000 | 67.8% |

The degradation is steep: a filter at twice its design capacity is nearly useless as an optimisation. A standard Bloom filter cannot grow, so size from a real count, and rebuild or chain filters when the set grows.

**Cuckoo load limits.** In a table with 131,072 slots, the first failed insert came after 126,381 keys, a load of 96.4%. Practically, plan for about 95% and handle an insert failure by rebuilding a larger table.

## Which one to use

| Need | Pick | Why |
|---|---|---|
| Keys added over time, no deletes | Bloom (blocked or cache-local if lookups are hot) | Simple, no insert failures, well supported everywhere |
| Deletes, or a target error below ~3% | Cuckoo | Deletion, and fewer bits than Bloom at low ε |
| Immutable key set, built once (SSTable, snapshot, blocklist) | Xor or binary fuse | Closest to the minimum, and fast lookups with a few probes |
| Memory is tight and CPU is spare | Ribbon-style filters | RocksDB's wiki says Ribbon saves about 30% of Bloom's space for 3–4x the filter CPU |

When is a filter not worth it? When most queries hit (a filter only helps on negatives), when the thing it protects is already cheap, or when you need exact answers. A filter saves work only if "maybe" is rare enough that checking the real store on a "maybe" is still cheap.

## Checklist

1. Write down the real expected key count n and the cost of a false positive. Choose ε so that ε × (cost of the check) is acceptable. At 10 bits per key you get about 1%.
2. Decide whether the set is static. If it is, prefer xor or binary fuse and rebuild on change; the XOR construction retries with a new seed, so handle a failed build.
3. If you need deletes, use a cuckoo filter and only delete keys that you know were inserted.
4. Hash with a good 64-bit hash, and derive the k probes by double hashing instead of computing k hashes.
5. Monitor the observed false-positive rate (for example, wasted lookups per query) and alert when it drifts past the design value, which signals overfill.
6. Where a false positive causes harm (for example, blocking a legitimate user), treat "maybe" as a prompt to check the real store, never as the final answer.

## In short

A membership filter spends a few bits per key to make "no" cheap and certain, and "yes" mean only "maybe". Bloom filters are the simple default but cost 44% more than the minimum; cuckoo filters add deletion and win at low error rates; xor and binary fuse filters get closest to the bound for sets that never change. Whichever you choose, size it for the real key count, because the error rate climbs steeply once the filter is past its design capacity.
