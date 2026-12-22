---
title: "Designing Postgres indexes for real queries: column order, covering indexes and partial indexes"
dek: "Adding an index is easy; adding the right one takes knowing how Postgres uses it. Column order decides which queries a multicolumn index can serve, INCLUDE columns can skip the table entirely, and a partial index can be a fraction of the size. This guide explains each with the rules from the Postgres documentation, and how to confirm the planner agrees."
date: 2026-07-13
topic: engineering
tags: [postgres, indexes, performance, sql, databases]
takeaways:
  - "In a multicolumn B-tree, equality conditions on the leading columns plus a range on the next column narrow the scan; put equality-filtered columns first and the range or sort column after. Postgres 18's skip scan helps only when leading columns have few distinct values."
  - "Index-only scans skip the table when every referenced column is in the index and the page is marked all-visible; INCLUDE adds non-key payload columns, but it bloats the index and only pays off on slowly changing tables. Watch Heap Fetches."
  - "Partial indexes cover only rows matching a predicate (unbilled orders, open tickets), but the query's WHERE must visibly imply that predicate, and parameterized predicates don't match."
sources:
  - title: "Multicolumn Indexes"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/indexes-multicolumn.html
  - title: "Index-Only Scans and Covering Indexes"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/indexes-index-only-scans.html
  - title: "Partial Indexes"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/indexes-partial.html
---

The usual index workflow is "the query is slow, add an index on the column in the WHERE clause". It often works, and it leaves a lot on the table. A well-designed index matches the **shape** of the query: which columns are filtered by equality, which by range, what's sorted and what's returned. Three tools from the Postgres documentation cover most of that design space.

## 1. Multicolumn indexes: order matters

A B-tree index on `(a, b, c)` is sorted by `a`, then by `b` within each `a`, then by `c`. That's why the docs say it's most efficient with constraints on the **leading (leftmost) columns**:

> Equality constraints on leading columns, plus any inequality constraints on the first column that does not have an equality constraint, will always be used to limit the portion of the index that is scanned.

So for a common query shape:

```sql
SELECT id, total FROM orders
WHERE tenant_id = $1 AND status = 'open' AND created_at > now() - interval '30 days'
ORDER BY created_at DESC LIMIT 50;
```

the index that serves it best is:

```sql
CREATE INDEX orders_tenant_status_created ON orders (tenant_id, status, created_at);
```

- `tenant_id` and `status` are **equality** filters, so they go first.
- `created_at` is the **range** filter and the **sort** column, so it goes next. Postgres can walk the index backwards to return the newest 50 rows without sorting.

Put `created_at` first and the range condition would scan every tenant's recent orders, checking `tenant_id` and `status` along the way. That's correct, but far more work. Conditions on later columns are still checked inside the index (avoiding table visits), but they don't shrink how much of it is scanned.

**Skip scan in Postgres 18.** Postgres 18 can use a later column even when an earlier one has no condition: for an index on `(x, y)` and `WHERE y = 7700`, it can do a separate search per distinct `x`. The docs are clear this is only worthwhile when `x` has **few distinct values**. Otherwise the planner will usually pick a sequential scan. It's a nice bonus, not a substitute for good column order.

**Don't over-do it.** The docs advise using multicolumn indexes sparingly: "Indexes with more than three columns are unlikely to be helpful unless the usage of the table is extremely stylized." Every index slows writes and uses memory.

## 2. Index-only scans and covering indexes

Normally an index lookup finds row pointers, then visits the **heap** (the table) to fetch columns and check visibility. An **index-only scan** skips the heap, under two conditions:

1. The index type supports it (B-tree always does), and
2. The query references **only columns stored in the index**.

There's a third, runtime condition: because index entries don't carry MVCC visibility information, Postgres checks the **visibility map**. If a page is marked **all-visible** (every row old enough to be visible to all transactions), the heap visit is skipped. If not, it visits the heap anyway. The benefit therefore depends on how much of the table is all-visible, which in turn depends on how recently it changed and on **vacuum**.

To make an index cover a query without changing its search key, use **`INCLUDE`**:

```sql
-- Frequent query: SELECT total FROM orders WHERE id = $1
CREATE UNIQUE INDEX orders_id_incl_total ON orders (id) INCLUDE (total);
```

Included columns are **payload**. They aren't part of the key, uniqueness applies only to the key columns, and their types don't need to be indexable.

The docs' caveats:

- **Payload bloats the index**, which can slow searches. Be conservative, especially with wide columns. An index tuple that exceeds the size limit makes inserts fail.
- **Only worthwhile for slowly changing tables.** If most pages aren't all-visible, the heap is visited anyway, and fetching the extra column from it costs nothing extra.

Check what actually happened in `EXPLAIN ANALYZE`: look for an **Index Only Scan** node and its **Heap Fetches** count. A high count means the visibility map isn't helping, and a `VACUUM` (or tuning autovacuum for that table) usually restores the benefit.

## 3. Partial indexes: index only the rows you query

A **partial index** contains entries only for rows matching a predicate. Two classic uses from the docs:

- **Skip common values** that the index wouldn't be used for anyway.
- **Index only the interesting subset**, such as unbilled orders, open tickets, or pending jobs, when queries almost always target it:

```sql
CREATE INDEX orders_unbilled ON orders (order_nr) WHERE billed IS NOT TRUE;
```

If 2% of orders are unbilled, this index is about 2% of the size of a full one, cheaper to maintain on writes and more likely to stay in memory.

They also enable **conditional uniqueness**:

```sql
-- At most one successful test per (subject, target); failures are unlimited
CREATE UNIQUE INDEX tests_success ON tests (subject, target) WHERE success;
```

The catch is the matching rule. A partial index is used only if the planner can see that the query's `WHERE` **implies** the index predicate. Postgres has no general theorem prover: it recognizes simple inequality implications, and otherwise the predicate must match part of the query's conditions. So:

```sql
SELECT * FROM orders WHERE billed IS NOT TRUE AND order_nr < 10000;  -- can use it
SELECT * FROM orders WHERE order_nr = 3501;                          -- can't
```

Matching happens at **planning** time, so a parameterized condition like `x < $1` never implies `x < 2`. Write the predicate's condition literally in the query, which ORMs and query builders don't always do.

## Putting it together

The three combine well. For a queue table polled by workers:

```sql
CREATE INDEX jobs_pending ON jobs (queue, run_at) INCLUDE (id) WHERE status = 'pending';

SELECT id FROM jobs
WHERE status = 'pending' AND queue = 'emails' AND run_at <= now()
ORDER BY run_at LIMIT 10;
```

It's small (pending rows only), ordered for the query (equality on `queue`, range and sort on `run_at`), and covering for `id`.

## A checklist

- [ ] Start from the slow query's `EXPLAIN ANALYZE`, not from the table
- [ ] Equality-filtered columns first, then one range or sort column
- [ ] Rarely more than three key columns. Prefer extending an existing index to adding an overlapping one
- [ ] `INCLUDE` only small, frequently returned columns, on tables that change slowly. Check Heap Fetches
- [ ] Partial indexes for hot subsets, with queries that spell out the predicate literally
- [ ] Build in production with `CREATE INDEX CONCURRENTLY`
- [ ] Remove indexes nothing uses (check `pg_stat_user_indexes`)

## In short

Design indexes from query shapes. In multicolumn B-trees, equality columns go first and the range or sort column next. Postgres 18's skip scan helps only when leading columns have few distinct values. Covering indexes with `INCLUDE` enable index-only scans that skip the table on all-visible pages, at the cost of index size. Partial indexes shrink an index to the rows you query, but only when the query's `WHERE` visibly implies their predicate. Confirm every choice in `EXPLAIN ANALYZE`.
