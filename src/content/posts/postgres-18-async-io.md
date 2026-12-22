---
title: "PostgreSQL 18's asynchronous I/O: how it works, which io_method to pick, and how to tell if it helps"
dek: "PostgreSQL 18 can now queue many reads at once instead of waiting for each block. Here is what the new subsystem covers, the difference between the worker, io_uring and sync methods, the settings that matter, and a benchmark that shows why you must test on your real storage."
date: 2025-10-06
topic: cloud
tags: [postgres, databases, performance, latency, observability]
takeaways:
  - "PostgreSQL 18 issues reads asynchronously for sequential scans, bitmap heap scans and vacuum; the default io_method is worker, with io_uring available on builds that include liburing."
  - "The gain depends on storage latency: on high-latency network volumes AIO can help a lot, on a laptop with cached storage it may change nothing."
  - "Measure with EXPLAIN (ANALYZE, BUFFERS) and pg_stat_io on your own disks before and after, and keep io_method = sync as a known-good fallback."
sources:
  - title: "PostgreSQL 18 Released!"
    publisher: PostgreSQL Global Development Group
    url: https://www.postgresql.org/about/news/postgresql-18-released-3142/
  - title: "PostgreSQL 18 Release Notes"
    publisher: PostgreSQL documentation
    url: https://www.postgresql.org/docs/18/release-18.html
  - title: "19.4. Resource Consumption (io_method, io_workers, io_combine_limit)"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/runtime-config-resource.html
  - title: "53.2. pg_aios"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/view-pg-aios.html
---

PostgreSQL 18, released on 25 September 2025, adds the biggest change to how Postgres reads data in years: an **asynchronous I/O (AIO) subsystem**. Until now, a backend that needed a block from disk asked the OS for it and waited, relying on OS readahead to guess what came next. The release announcement notes that readahead can't anticipate database-specific access patterns. With AIO, a backend can queue many reads at once and keep working while they complete. The project reports gains of up to 3× in certain scenarios.

This post covers what AIO does and doesn't do in 18, how to choose and tune it, and how to find out whether it helps *your* system, which is not a given.

## What uses AIO in PostgreSQL 18

The release notes describe AIO as letting backends **queue multiple read requests**, which speeds up:

- sequential scans,
- bitmap heap scans,
- vacuum, and some other operations.

It's about reads, and the operations the notes name are scans and vacuum. Plain index lookups aren't on that list, so an OLTP workload dominated by them shouldn't expect much change. Analytics-style scans, large table reads and vacuum are where to look.

Related changes in the same release:

- `effective_io_concurrency` and `maintenance_io_concurrency` now default to **16**, which the notes say "more accurately reflects modern hardware".
- `io_combine_limit` (default 128kB) controls how many adjacent blocks are merged into one larger read.
- `EXPLAIN ANALYZE` now includes `BUFFERS` output automatically, and `pg_stat_io` reports bytes read and written.
- A new view, `pg_aios`, shows in-flight asynchronous I/O handles.

## The three methods

`io_method` chooses how asynchronous reads are carried out. It can only be set at server start:

| `io_method` | How it works | Notes |
|---|---|---|
| `worker` (default) | Backends hand reads to a pool of I/O worker processes | Works everywhere; pool size is `io_workers` (default 3) |
| `io_uring` | Backends submit reads straight to the kernel through io_uring | Needs a PostgreSQL build with liburing; Linux kernel feature |
| `sync` | Asynchronous-eligible I/O is done synchronously | Previous behaviour; your fallback |

`worker` is the portable default. `io_uring` avoids the hand-off to another process. On Linux builds that include liburing, it's the one most likely to give the largest gains, but test that it works and helps in your environment before relying on it. Keep `sync` in mind as a one-line rollback if you see regressions.

```conf
# postgresql.conf
io_method = 'io_uring'          # or 'worker' (default), or 'sync'
io_workers = 3                  # only used with io_method = 'worker'
effective_io_concurrency = 16   # default in 18; raise for storage with deep queues
```

## A benchmark that teaches the real lesson

I ran PostgreSQL 18.7 in Docker on a laptop: a 2.3 GB table (12 million rows), `shared_buffers` at 128 MB, parallel query off, and before every run the server restarted and the Linux page cache dropped. `EXPLAIN (ANALYZE, BUFFERS)` confirmed every run read all 300,032 blocks from outside shared buffers.

```bash
for m in sync worker io_uring; do
  docker exec pg18 psql -U postgres -qAtc "alter system set io_method = '$m'"
  for r in 0 1 2 3 4; do
    docker exec pg18 sh -c 'sync; echo 3 > /proc/sys/vm/drop_caches'
    docker restart pg18 >/dev/null; sleep 4
    docker exec pg18 psql -U postgres -qAt \
      -c 'set max_parallel_workers_per_gather = 0' \
      -c 'explain (analyze, buffers, timing off) select count(*) from t'
  done
done
```

The result: all three methods took about **2 seconds**, with run-to-run noise bigger than any difference between them. That isn't a flaw in AIO. Dropping the Linux VM's page cache doesn't drop the host's, and Docker Desktop's virtual disk is backed by host storage, so each "disk read" was most likely served quickly from the host. There was little latency for AIO to hide, and the scan was limited by CPU instead.

AIO helps when each read *waits*. On cloud network block storage, a high-latency SAN, or any volume where single reads take a while but many can be in flight, queueing reads converts latency into throughput. On local NVMe with a warm cache, the gain may be small. You can only know by measuring on the storage you actually run.

## How to evaluate it on your system

1. **Pick real queries** that do sequential or bitmap heap scans, plus a vacuum of a large table.
2. **Make the cache state explicit.** Restart, or run each query twice, and compare cold runs to cold runs.
3. **Record evidence, not just time.** Use `EXPLAIN (ANALYZE, BUFFERS)` for blocks read, and `pg_stat_io` (now with `read_bytes`) for totals per backend type.
4. **Test `sync`, `worker` and `io_uring`** where available, with a few values of `effective_io_concurrency`.
5. **Watch `pg_aios`** during a run to confirm reads are actually in flight. By default only superusers and members of `pg_read_all_stats` can read it.

```sql
SELECT pid, state, operation, length, target_desc
FROM pg_aios
WHERE state <> 'COMPLETED_LOCAL';
```

## Pitfalls

- **Benchmarking on a laptop and deploying to EBS** (or the reverse). The result doesn't transfer, as the benchmark above shows.
- **Too few workers.** With `worker`, three processes serve the whole server. If many sessions scan at once, raise `io_workers` and measure.
- **Forgetting the restart.** `io_method` only changes at server start. Plan it like any other restart.
- **Expecting OLTP miracles.** The operations named in the release notes are scans and vacuum, not the index lookups that dominate transactional workloads.

## Also in 18 worth knowing

`uuidv7()` gives timestamp-ordered UUIDs that index well. Virtual generated columns are now the default. Skip scan lets multicolumn B-tree indexes serve queries that omit a leading `=` condition. Planner statistics now survive `pg_upgrade`, and `initdb` enables data checksums by default.

## In short

PostgreSQL 18 can finally keep many reads in flight for scans and vacuum. Use the default `worker` method or `io_uring` where your build and platform allow it, and keep `sync` as a fallback. Then measure on your real storage, because how much AIO helps depends on how much your disks make Postgres wait.
