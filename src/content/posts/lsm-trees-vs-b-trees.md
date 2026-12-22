---
title: "LSM trees vs B-trees: how write-optimized storage engines work, and what compaction costs you"
dek: "RocksDB and the many data stores built on it use log-structured merge trees, while classic relational databases use B-trees. This post explains how an LSM tree turns random writes into sequential ones, why reads need Bloom filters, how leveled and tiered compaction trade write, read and space amplification, and how to choose between the two designs."
date: 2026-10-26
topic: engineering
tags: [databases, storage-engines, lsm-tree, rocksdb, data-structures]
takeaways:
  - "An LSM tree buffers writes in an in-memory memtable (backed by a write-ahead log), flushes it as an immutable sorted file, and merges files in the background; writes become sequential, which is why LSMs suit write-heavy workloads."
  - "Reads may check the memtable and several files, so per-file Bloom filters are essential: RocksDB's common setting of about 10 bits per key gives roughly a 1% false positive rate."
  - "Compaction is the price: leveled compaction (RocksDB's default) favors lower space and read amplification, while tiered or universal compaction favors lower write amplification at the cost of more space and read work. Deletes are tombstones that only free space after compaction."
sources:
  - title: "The Log-Structured Merge-Tree (LSM-Tree)"
    publisher: Acta Informatica (O'Neil, Cheng, Gawlick and O'Neil, 1996)
    url: https://www.cs.umb.edu/~poneil/lsmtree.pdf
  - title: "RocksDB Overview"
    publisher: RocksDB wiki (Meta)
    url: https://github.com/facebook/rocksdb/wiki/RocksDB-Overview
  - title: "Leveled Compaction"
    publisher: RocksDB wiki (Meta)
    url: https://github.com/facebook/rocksdb/wiki/Leveled-Compaction
further:
  - title: "Universal Compaction"
    publisher: RocksDB wiki (Meta)
    url: https://github.com/facebook/rocksdb/wiki/Universal-Compaction
  - title: "RocksDB Bloom Filter"
    publisher: RocksDB wiki (Meta)
    url: https://github.com/facebook/rocksdb/wiki/RocksDB-Bloom-Filter
  - title: "Write Stalls"
    publisher: RocksDB wiki (Meta)
    url: https://github.com/facebook/rocksdb/wiki/Write-Stalls
  - title: "Delete a range of keys"
    publisher: RocksDB wiki (Meta)
    url: https://github.com/facebook/rocksdb/wiki/Delete-A-Range-Of-Keys
---

Pick almost any database and underneath it is one of two data structures. Traditional relational databases index with **B-trees**. Many write-heavy stores, including RocksDB and the systems that embed it, use **log-structured merge trees**. The choice decides how a system behaves under heavy writes, how much disk it needs, and where its latency spikes come from.

## B-trees: update in place

A B-tree keeps keys sorted in fixed-size pages, organized as a shallow, wide tree. A lookup walks from root to leaf, a few page reads at most. An insert or update finds the right leaf page and **modifies it in place**, splitting pages when they fill up.

That's excellent for reads and range scans. The cost is on writes: each update touches a page at an essentially **random** location, and the whole page gets rewritten even if one small row changed. The LSM paper's motivating example was exactly this: maintaining a B-tree index on a fast-growing history table would, by the authors' estimate, effectively **double the I/O cost** of each transaction.

## LSM trees: defer and batch

O'Neil and colleagues' 1996 paper proposed the alternative: **defer and batch** index changes, cascading them from a memory component through disk components "in an efficient manner reminiscent of merge sort." Modern LSM engines follow the same idea. RocksDB's overview describes three basic pieces:

1. **Memtable:** an in-memory sorted structure that receives every new write.
2. **Write-ahead log (WAL):** writes are also appended to a sequential log file, so the memtable can be rebuilt after a crash.
3. **SST files:** when the memtable fills, it's **flushed** to disk as an immutable, **sorted** file, and the corresponding log can be deleted.

Writes are now an in-memory insert plus a **sequential** log append, and flushes are large sequential writes. Nothing is updated in place. An update is just a newer version of the key, and a **delete** writes a marker, a **tombstone**, that hides older versions.

## Reads: checking several places

The cost moves to reads. A key might be in the memtable or in any of several files, so a point lookup checks the **newest** data first and stops at the first match. Without help, a miss could mean reading many files.

**Bloom filters** fix most of this. Each SST file carries a compact probabilistic filter that answers "definitely not here" or "maybe here". RocksDB's wiki describes about **10 bits per key** as working well for many workloads: 9.9 bits per key gives about a **1% false positive rate**, so 99% of unnecessary file reads are skipped. The filters live mostly in memory, which is the trade-off: more bits means fewer wasted reads but more RAM.

Range scans can't use Bloom filters in the same way. They merge iterators over the memtable and every relevant file, which is why scan-heavy workloads care about how many files overlap.

## Compaction: the real cost of an LSM

Left alone, files would pile up, reads would slow down, and overwritten and deleted data would never be freed. **Compaction** merges files in the background: it combines sorted runs, keeps only the newest version of each key, and drops tombstoned data once it's safe.

Engine designers describe the trade-offs with three **amplification** factors:

- **Write amplification:** bytes written to disk per byte written by the application (data is rewritten each time it's compacted).
- **Read amplification:** work per read (files or blocks consulted).
- **Space amplification:** disk used relative to the logical data size (stale versions, tombstones, compaction temporary space).

You can't minimize all three. Compaction strategy picks the balance.

### Leveled compaction (RocksDB's default)

Files are organized in **levels**. **L0** holds files freshly flushed from the memtable, whose key ranges can overlap. Every level below is a single **sorted run**, partitioned into non-overlapping files, so finding a key means one binary search per level.

Each level has a **target size**, usually growing exponentially. With RocksDB's example of a multiplier of 10, L1, L2, L3 and L4 grow 10× at each step. When L0 accumulates enough files, they're merged into L1. When a level exceeds its target, files are picked and merged into the next level, rewriting the overlapping files there.

Per RocksDB's overview, leveled compaction optimizes **space amplification** by merging one file in Ln with only its overlapping files in Ln+1. Reads are cheap because each level has at most one candidate file. The cost is **write amplification**: data is rewritten as it moves down each level.

### Tiered (universal) compaction

The alternative, called **size-tiered** or tiered in the literature and **universal** in RocksDB, merges runs of similar size together less often. RocksDB's docs say it typically gives **lower write amplification** but **higher space and read amplification** than leveled compaction. One sharp edge: a full compaction temporarily needs both inputs and output on disk, so universal compaction can briefly **double** disk usage, and you must keep that much free space.

RocksDB also offers **FIFO** compaction for cache-like data, which simply drops the oldest file once the total size exceeds a limit.

### Deletes aren't free

Because deletes are tombstones, deleted space comes back only after compaction reaches the old data. RocksDB's wiki notes two consequences for deleting large ranges: the space isn't reclaimed immediately, and a dense chunk of tombstones can **slow down iterators** that have to skip over them. Queue-like patterns that insert and delete constantly are a classic LSM pitfall.

## Choosing between them

| | B-tree | LSM tree |
|---|---|---|
| Writes | Random in-place page writes | Sequential appends and flushes, plus background compaction |
| Point reads | Predictable: one root-to-leaf path | Memtable plus files, kept cheap by Bloom filters |
| Range scans | Excellent: sorted, contiguous leaves | Merge across files, good after compaction |
| Space | Page fill factor and fragmentation | Stale versions and tombstones until compaction |
| Latency surprises | Page splits and fragmentation | Compaction debt, write stalls when compaction falls behind |
| Best fit | Read-heavy, mixed OLTP, many range queries | Write-heavy ingest: logs, events, time series, key-value stores |

Practical advice:

- **Write-heavy and append-mostly?** An LSM engine will usually ingest far more per unit of I/O.
- **Read-heavy with many updates in place and range queries?** B-trees remain hard to beat.
- **Running an LSM:** watch compaction backlog and write stalls, size Bloom filters to fit memory, leave free space for compaction, pick the compaction style for your bottleneck (disk space versus write endurance or throughput), and avoid mass-delete patterns or use range deletes.

## In short

B-trees update pages in place, which makes reads predictable and writes random. LSM trees buffer writes in a memtable with a write-ahead log, flush immutable sorted files sequentially, and merge them through compaction, using Bloom filters (about 10 bits per key for about 1% false positives) to keep point reads cheap. Compaction trades write, read and space amplification: leveled favors space and reads, while tiered or universal favors writes. Deletes are tombstones that only free space after compaction. Pick LSMs for write-heavy ingest and B-trees for read-heavy, update-in-place workloads.
