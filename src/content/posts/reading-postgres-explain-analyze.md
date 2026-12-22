---
title: "Reading Postgres EXPLAIN ANALYZE: costs, loops, buffers, and the row-estimate mismatches that cause bad plans"
dek: "A slow query's plan tells you exactly what Postgres did and why it thought that was a good idea. Most of the skill is knowing which numbers matter: actual time times loops, rows removed by filters, buffers read from disk, and above all estimated versus actual rows. This guide walks through each, with the fixes they point to."
date: 2026-06-10
topic: engineering
tags: [postgres, performance, sql, databases, debugging]
takeaways:
  - "Costs are arbitrary planner units; actual time is milliseconds per loop, so multiply by loops to find where time really goes."
  - "The most important check is estimated vs actual rows: large mismatches mean the planner chose a plan on wrong assumptions, usually stale or insufficient statistics or correlated columns."
  - "In Postgres 18, EXPLAIN ANALYZE includes buffer counts automatically; 'shared read' shows pages fetched from outside the cache. And ANALYZE executes the statement, so wrap writes in BEGIN … ROLLBACK."
sources:
  - title: "Using EXPLAIN"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/using-explain.html
  - title: "EXPLAIN"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/sql-explain.html
  - title: "Statistics Used by the Planner"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/planner-stats.html
---

When a Postgres query is slow, `EXPLAIN ANALYZE` shows you the plan the planner chose, what it expected each step to do, and what actually happened. Plans look intimidating, but you only need to read a few fields well.

## The shape of a plan

A plan is a tree. Each node (Seq Scan, Index Scan, Hash Join, Sort…) consumes rows from its children and emits rows to its parent. Indentation shows nesting, and execution flows from the innermost nodes outwards.

```text
EXPLAIN ANALYZE
SELECT o.id, c.name FROM orders o JOIN customers c ON c.id = o.customer_id
WHERE o.status = 'open' AND o.created_at > now() - interval '7 days';

Hash Join  (cost=48.10..2150.32 rows=120 width=40) (actual time=1.9..412.7 rows=18450.00 loops=1)
  Hash Cond: (o.customer_id = c.id)
  Buffers: shared hit=310 read=9120
  ->  Seq Scan on orders o  (cost=0.00..2095.00 rows=120 width=16) (actual time=0.03..398.1 rows=18450.00 loops=1)
        Filter: ((status = 'open') AND (created_at > (now() - '7 days'::interval)))
        Rows Removed by Filter: 981550
        Buffers: shared hit=12 read=9100
  ->  Hash  (cost=30.60..30.60 rows=1400 width=32) (actual time=1.8..1.8 rows=1400.00 loops=1)
        ->  Seq Scan on customers c  (…)
```

## Costs: the planner's estimates

`(cost=48.10..2150.32 rows=120 width=40)`:

- **Startup cost**, before the first row can be emitted (high for sorts and hashes, which must consume input first),
- **Total cost** to run to completion, including all children,
- **rows**: estimated rows *emitted* by this node, not rows scanned,
- **width**: estimated average row size in bytes.

Costs are in **arbitrary units**, by convention relative to `seq_page_cost = 1.0`. They're useful for comparing alternative plans for the same query, not for predicting milliseconds.

## Actuals: what really happened

`(actual time=1.9..412.7 rows=18450.00 loops=1)`:

- **actual time** is in **milliseconds**, startup..total, **per loop**,
- **rows** is the actual rows emitted per loop,
- **loops** is how many times the node ran.

**Multiply by loops.** A node inside a nested loop showing `actual time=0.003..0.003 rows=1 loops=10` took 0.03 ms in total, and with `loops=500000` it's where your query spends its life. The docs note the per-loop averaging is deliberate, so actuals are comparable with estimates.

## The check that matters most: estimated vs actual rows

The Postgres docs single this out: check "whether the estimated row counts are reasonably close to reality." In the example, the planner expected **120** open orders from the last week and got **18,450**. That's a 150× underestimate, and it's why it chose a plan that would be fine for 120 rows and isn't for 18,000.

Row misestimates cascade: a wrong count at the bottom of the tree makes every join method, join order and memory decision above it wrong too. Common causes and fixes:

- **Stale statistics.** Statistics come from `ANALYZE` (run by autovacuum or manually) on a random sample, and are "always approximate even when freshly updated." After big loads or deletes, run `ANALYZE table`.
- **Not enough detail.** `default_statistics_target` (100) controls how many most-common values and histogram buckets are kept. For skewed columns, raise it per column: `ALTER TABLE orders ALTER COLUMN status SET STATISTICS 500; ANALYZE orders;`
- **Correlated columns.** The planner assumes conditions on different columns are **independent**. If `status = 'open'` is mostly true for recent orders, multiplying the two selectivities badly underestimates. **Extended statistics** fix this:

```sql
CREATE STATISTICS orders_status_created (dependencies, mcv) ON status, created_at FROM orders;
ANALYZE orders;
```

`dependencies` captures functional dependencies, `ndistinct` fixes `GROUP BY` estimates across columns, and `mcv` keeps common *combinations*. The docs' example shows combination frequencies underestimated by about two orders of magnitude without it. Note that `dependencies` only helps equality conditions, so a range like `created_at > …` is better served by `mcv` or by query and index changes.

Some mismatches are expected and harmless: under a `LIMIT`, nodes stop early, so actual rows are lower than estimated. Merge joins can rescan and inflate counts, and BitmapAnd/BitmapOr nodes always report zero actual rows.

## Rows Removed by Filter

```text
Filter: ((status = 'open') AND …)
Rows Removed by Filter: 981550
```

The scan read about a million rows to return 18,450. A large removed count relative to rows emitted means the filter is selective and probably wants an **index**, here something like `(status, created_at)`, or a partial index `WHERE status = 'open'` if open orders are a small fraction.

## Buffers: where the I/O went

In Postgres 18, buffer statistics are **included automatically** with `ANALYZE` (turn them off with `BUFFERS OFF`). Per node:

- **shared hit**: pages found in Postgres's shared buffer cache,
- **shared read**: pages fetched from outside it (the OS page cache or disk),
- **dirtied / written**: pages modified or written by this query,
- **temp read/written**: spill files, usually sorts or hashes that exceeded `work_mem`.

`read=9100` on the orders scan says this query touched about 71 MB of data not in shared buffers. A query that's fast on the second run and slow on the first is usually a buffer story. With `track_io_timing` on, `EXPLAIN` also shows time spent on I/O.

## Other useful options

- **`SETTINGS`** lists planner-relevant settings that differ from defaults, which is invaluable when a plan differs between environments.
- **`SERIALIZE`** measures the cost of converting output to text or binary. `EXPLAIN ANALYZE` doesn't do this by default, so it under-reports queries that return large rows.
- **`MEMORY`** reports planner memory use.
- **`FORMAT JSON`** feeds plan visualizers.

## Caveats

- **`EXPLAIN ANALYZE` runs the query**, including writes. Wrap `INSERT`/`UPDATE`/`DELETE` in `BEGIN; … ROLLBACK;`.
- **Network transfer isn't included**, and output conversion is excluded unless you use `SERIALIZE`.
- **Don't extrapolate from small tables.** Plans change with data size, because costs aren't linear. Test on production-like volumes.
- **Timing overhead** can be noticeable on some systems. `pg_test_timing` measures it.

## A workflow

1. Run `EXPLAIN (ANALYZE, SETTINGS)` on production-like data.
2. Find the nodes where **actual time × loops** is largest.
3. Compare **estimated and actual rows** from the bottom up, and find the first big mismatch.
4. Fix the estimate (`ANALYZE`, statistics target, extended statistics) and re-check the plan.
5. If estimates are right but the plan is still slow, look at **Rows Removed by Filter** and **buffers** for missing indexes, and at **temp** I/O for `work_mem`.
6. Change one thing at a time and keep the before and after plans.

## In short

Read plans bottom-up. Costs are the planner's arbitrary-unit estimates, and actual time is milliseconds per loop, so multiply by loops. The most valuable check is estimated versus actual rows: large mismatches point to stale statistics, too little detail, or correlated columns that need extended statistics. Rows Removed by Filter points to missing indexes, and buffers (automatic with `ANALYZE` in Postgres 18) show where I/O went. Always remember `EXPLAIN ANALYZE` executes the statement.
