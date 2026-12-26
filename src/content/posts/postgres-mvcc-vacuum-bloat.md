---
title: "Why Postgres tables bloat: MVCC row versions, vacuum, and the idle transaction that stops it"
dek: "An UPDATE in Postgres writes a new row and leaves the old one behind. We measured how vacuum reclaims that space, and how one open transaction made the same workload grow a table from 15 MB to 54 MB."
date: 2026-12-26
topic: cloud
tags: [postgres, databases, mvcc, vacuum, performance]
featured: false
takeaways:
  - "Postgres never edits a row in place: UPDATE and DELETE leave the old version in the heap, and VACUUM (or HOT pruning) later marks that space reusable. It rarely gives it back to the operating system."
  - "Vacuum can only remove a dead row version that no snapshot can still see, so one long or idle-in-transaction session holds back cleanup for every table. In our test the same workload left a table 54 MB instead of 15 MB."
  - "Fix bloat at its cause: cap idle transactions, lower autovacuum scale factors on big tables, leave page room for HOT updates, and alert on the oldest transaction age. VACUUM FULL is a lock-heavy last resort."
sources:
  - title: "Routine Vacuuming"
    publisher: PostgreSQL 16 documentation
    url: https://www.postgresql.org/docs/16/routine-vacuuming.html
  - title: "Introduction (Concurrency Control)"
    publisher: PostgreSQL 16 documentation
    url: https://www.postgresql.org/docs/16/mvcc-intro.html
  - title: "Database Page Layout"
    publisher: PostgreSQL 16 documentation
    url: https://www.postgresql.org/docs/16/storage-page-layout.html
  - title: "Heap-Only Tuples (HOT)"
    publisher: PostgreSQL 16 documentation
    url: https://www.postgresql.org/docs/16/storage-hot.html
  - title: "Automatic Vacuuming (runtime configuration)"
    publisher: PostgreSQL 16 documentation
    url: https://www.postgresql.org/docs/16/runtime-config-autovacuum.html
  - title: "VACUUM"
    publisher: PostgreSQL 16 documentation
    url: https://www.postgresql.org/docs/16/sql-vacuum.html
  - title: "Client Connection Defaults (idle_in_transaction_session_timeout)"
    publisher: PostgreSQL 16 documentation
    url: https://www.postgresql.org/docs/16/runtime-config-client.html
  - title: "Transaction ID Wraparound in Postgres"
    publisher: Sentry Engineering
    url: https://blog.sentry.io/transaction-id-wraparound-in-postgres
further:
  - title: "pageinspect"
    publisher: PostgreSQL 16 documentation
    url: https://www.postgresql.org/docs/16/pageinspect.html
  - title: "pgstattuple"
    publisher: PostgreSQL 16 documentation
    url: https://www.postgresql.org/docs/16/pgstattuple.html
  - title: "Progress Reporting (pg_stat_progress_vacuum)"
    publisher: PostgreSQL 16 documentation
    url: https://www.postgresql.org/docs/16/progress-reporting.html
  - title: "Log-Shipping Standby Servers (replication slots, hot_standby_feedback)"
    publisher: PostgreSQL 16 documentation
    url: https://www.postgresql.org/docs/16/warm-standby.html
---

A familiar Postgres ticket: a table holds 100,000 live rows, the disk graph climbs for weeks, queries slow down, and `VACUUM` runs on schedule yet changes nothing. The cause is almost always the same. Some session has been open for hours, and everything vacuum would normally clean up is still "possibly visible" to it. To debug this you need a model of how Postgres stores row versions and when it is allowed to throw them away. This post builds that model and then measures it on PostgreSQL 16.

## Updates write new rows

Postgres uses multiversion concurrency control (MVCC). Per the docs, each statement "sees a snapshot of data (a *database version*) as it was some time ago", and as a result "reading never blocks writing and writing never blocks reading." To make that work, nothing is overwritten. An `UPDATE` inserts a new row version and marks the old one as ended; a `DELETE` only marks the row as ended.

You can see this in the tuple header of every heap row (page layout docs). The fields that matter here:

| Field | Meaning |
|---|---|
| `t_xmin` | ID of the transaction that inserted this version |
| `t_xmax` | ID of the transaction that deleted or replaced it (0 if none) |
| `t_ctid` | Location of this version, or of a newer one |

A snapshot decides visibility from those IDs: a version is visible if its inserter committed before the snapshot and its deleter, if any, had not. The `pageinspect` extension (superuser only) lets you look. After `UPDATE t SET v = 1 WHERE id = 1` on a 100-row table, page 0 contained:

```text
 lp | t_xmin | t_xmax | t_ctid
----+--------+--------+--------
  1 |    732 |    733 | (0,101)    <- old version, ended by txn 733, points to the new one
101 |    733 |      0 | (0,101)    <- current version
```

Two versions of one logical row now occupy space. The old one is a *dead tuple* once no snapshot can see it. Nothing frees it at commit time. That is the entire bloat story: cleanup is a separate, asynchronous job, and it is only allowed to remove a version when it is dead to everyone.

## Who removes dead rows

There are two mechanisms.

**HOT pruning.** If an update changes no indexed column and the new version fits on the same page, Postgres makes a heap-only tuple: no new index entries are needed, and the docs note that old versions "can be removed during normal operation, including during `SELECT`s", without vacuum. Two conditions have to hold, and either can fail. We measured both on a 50,000-row table with a primary key and one secondary index, updating every row in a single statement:

| Fillfactor | Statement | Updates | HOT updates |
|---|---|---|---|
| 100 | `SET b = b + 1` (not indexed) | 50,000 | 0 |
| 100 | `SET a = a + 1` (indexed) | 50,000 | 0 |
| 70 | `SET b = b + 1` (not indexed) | 50,000 | 20,982 |

With fully packed pages there is nowhere to put the new version, so even a non-indexed update goes the slow way, writing new index entries too. With 30% free space per page, about 42% of the updates were HOT; the rest ran out of room, because one statement rewrote every row. Real workloads touch fewer rows per page at a time, so the ratio is usually better. The docs expose the signal: compare `n_tup_hot_upd` with `n_tup_upd` in `pg_stat_all_tables`.

**VACUUM.** Everything else needs vacuum. The docs list four jobs: recover or reuse space from dead rows, update planner statistics, update the visibility map (which makes index-only scans cheap), and protect against transaction ID wraparound. Plain `VACUUM` takes no exclusive lock, so reads and writes continue. It scans the heap, collects dead row locations, removes the matching index entries, then marks the heap space reusable.

Notice what it does not do. It generally does not shrink the file. The docs: it "generally does not return it to the OS", except when "one or more pages at the end of a table become entirely free." The space goes back to Postgres's free-space map for later inserts and updates. A table that peaked at 54 MB stays 54 MB on disk after a successful vacuum, and that is normal, not a failure.

## The horizon: why one session can stop everything

A dead version is removable only if no current or future snapshot can see it. Postgres tracks this as the *xmin horizon*: the oldest transaction ID any session still needs. `pg_stat_activity.backend_xmin` shows each backend's value. Vacuum can remove only versions that ended before the oldest of them. An open `REPEATABLE READ` transaction keeps its snapshot for its whole life. Even at `READ COMMITTED`, a transaction that did `BEGIN`, ran a query and then went idle holds its xmin while it sits there. The `idle_in_transaction_session_timeout` docs say this directly: an open transaction "prevents vacuuming away recently-dead tuples that may be visible only to this transaction", which "can contribute to table bloat."

The horizon is global to the database (and standbys with `hot_standby_feedback`, or replication slots, can extend it from outside; see below). The idle session does not need to touch your table.

### A measured example

Setup: a table `b(id int primary key, n int, pad text)` with 100,000 rows (13 MB), autovacuum off, and 30 rounds of "update 10% of the rows, then run `VACUUM b`", so each row is updated three times. Everything is on PostgreSQL 16.16.

| Run | Heap after 30 rounds | Index | After a final vacuum |
|---|---|---|---|
| No other session | 15 MB | 2.2 MB | 15 MB, 0 dead rows |
| Another session holding an open `REPEATABLE READ` snapshot | 54 MB | 6.6 MB | see below |

With the idle snapshot, every vacuum reported the same thing:

```text
tuples: 0 removed, 400000 remain, 300000 are dead but not yet removable
removable cutoff: 794, which was 30 XIDs old when operation ended
```

All 300,000 old versions were dead, none were removable, and each round added more. After the other session ended, one `VACUUM (VERBOSE)` reported `tuples: 300000 removed, 100000 remain, 0 are dead but not yet removable`. The table was still 54 MB, with the space now reusable but not returned. Bloat that has already happened stays in the file until you rewrite it.

A bounded fix is that rewrite. `VACUUM FULL b` took the table from 54 MB back to 13 MB and the index from 6.6 MB to 2.2 MB. It takes an `ACCESS EXCLUSIVE` lock, so the table is unreadable and unwritable while it runs, and it needs room for a second full copy. The docs say to "strive to use standard `VACUUM` and avoid `VACUUM FULL`". Use it, or an online rewrite tool, only after fixing the cause.

Other holders of the horizon, from the docs: a standby with `hot_standby_feedback = on`, which stops the primary vacuuming rows a standby query may still need, and replication slots, which extend that protection to times when the standby is disconnected. Prepared transactions that were never finished do the same.

## Autovacuum: when it runs and how to tune it

Autovacuum starts a vacuum on a table when dead rows exceed a threshold from the docs:

```text
threshold = autovacuum_vacuum_threshold + autovacuum_vacuum_scale_factor × reltuples
```

The defaults are 50 and 0.2. That is fine for a small table and wrong for a big one: on a 100-million-row table it waits for **20,000,050** dead rows, and those hold tens of gigabytes. There is also an insert-driven trigger (`autovacuum_vacuum_insert_threshold` 1000, scale factor 0.2), which also keeps the visibility map fresh for append-only tables. Other defaults worth knowing: `autovacuum_naptime` 1 min, `autovacuum_max_workers` 3, and `autovacuum_vacuum_cost_delay` 2 ms, which throttles each worker.

Override per table rather than globally:

```sql
ALTER TABLE orders SET (
  autovacuum_vacuum_scale_factor = 0.01,   -- 1% of rows instead of 20%
  autovacuum_vacuum_threshold    = 1000,
  autovacuum_vacuum_cost_delay   = 0       -- don't throttle this table's vacuum
);
```

If workers are the constraint (many big busy tables, three workers), raise `autovacuum_max_workers`, which needs a restart. If each run is slow, the cost limit and delay are the dials. Do not turn autovacuum off to save I/O; Sentry's wraparound postmortem (below) lists that as the main thing not to do.

## Transaction ID wraparound is the same machinery

Transaction IDs are 32-bit, compared modulo 2^32, so "for every normal XID, there are two billion XIDs that are 'older' and two billion that are 'newer'." Vacuum must therefore *freeze* old rows, marking them as older than everything, before their IDs would flip into the future. `autovacuum_freeze_max_age` (default 200 million) forces an anti-wraparound vacuum on tables that have not been frozen in that long, even with autovacuum otherwise idle. If vacuum is blocked, the same horizon problem shows up as age: Postgres warns when about 40 million IDs remain, and at fewer than 3 million "the system will refuse to assign new XIDs" and accepts only read-only transactions (version 16 docs). Sentry's July 2015 outage, which took their hosted service down for most of a working day, came from conservative autovacuum settings on large write-heavy tables; their fix included more workers and `autovacuum_vacuum_cost_delay = 0`. The docs' recovery advice is to end long transactions, resolve prepared transactions, drop stale replication slots and run `VACUUM`, and not to use `VACUUM FULL` or `VACUUM FREEZE` in that situation.

## Monitoring that catches it early

```sql
-- Sessions holding the horizon back (oldest first)
SELECT pid, state, xact_start, age(backend_xmin) AS xmin_age, left(query, 60) AS query
FROM pg_stat_activity
WHERE backend_xmin IS NOT NULL
ORDER BY age(backend_xmin) DESC;

-- Tables with the most dead rows (estimates)
SELECT relname, n_live_tup, n_dead_tup, last_autovacuum
FROM pg_stat_all_tables ORDER BY n_dead_tup DESC LIMIT 10;

-- Database-level wraparound distance
SELECT datname, age(datfrozenxid) FROM pg_database;
```

`n_dead_tup` is an estimate, and it keeps counting rows vacuum cannot yet remove, as the 410,000 reading in our blocked run showed. For exact figures on one table use `pgstattuple` (full scan) or `pgstattuple_approx` (skips all-visible pages). While a vacuum runs, `pg_stat_progress_vacuum` shows its phase and how many dead tuples fit in `maintenance_work_mem` before an index pass is needed.

## Checklist

1. Set `idle_in_transaction_session_timeout` (default 0, disabled) per role, for example `ALTER ROLE app SET idle_in_transaction_session_timeout = '5min'`. Fix the app code that opens transactions around slow work such as HTTP calls.
2. Alert on the age of the oldest `backend_xmin`, on replication slot lag, and on `age(datfrozenxid)`.
3. Lower `autovacuum_vacuum_scale_factor` on tables over a few million rows, and keep the `n_dead_tup` query on a dashboard.
4. For update-heavy tables, avoid indexing columns you update often, and consider `fillfactor` 70–90 so HOT has room. Check `n_tup_hot_upd / n_tup_upd`.
5. Review standbys with `hot_standby_feedback` and unused replication slots.
6. After bloat has happened, schedule a rewrite; routine `VACUUM` will not shrink the file.

## What we did not test

All numbers come from one local PostgreSQL 16.16 instance with autovacuum off, run through scripted rounds, to isolate the effect. Timings, I/O and autovacuum scheduling in a real system will differ. Other major versions may print different messages. The shape of the result, that an old snapshot blocks removal everywhere, does not.

## In short

- Postgres writes a new row version for each update and cleans up the old ones later; cleanup is allowed only for versions no snapshot can see.
- A single open or idle-in-transaction session holds back cleanup database-wide. In our run it left a table 3.6 times larger (54 MB against 15 MB) for identical work.
- Vacuum makes space reusable, not smaller; `VACUUM FULL` shrinks the file but locks the table.
- Cap idle transactions, tune autovacuum per large table, give HOT updates room, and alert on the oldest transaction age before it becomes a wraparound incident.
