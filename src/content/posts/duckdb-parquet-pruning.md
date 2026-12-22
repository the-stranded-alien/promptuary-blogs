---
title: "Fast queries on Parquet with DuckDB: row groups, statistics and why file layout decides speed"
dek: "The same 30 million rows answered a query in 8 ms or 117 ms depending only on how the Parquet file was written. Here is how Parquet stores data, how DuckDB skips what it doesn't need, how to read that in EXPLAIN ANALYZE, and how to lay out files on S3 so engines can skip most of them."
date: 2026-03-09
topic: cloud
tags: [duckdb, parquet, data-engineering, s3, performance]
takeaways:
  - "Parquet splits a table into row groups and stores each column separately with min/max statistics, so engines read only needed columns and skip row groups whose ranges can't match."
  - "Skipping only works if the data is clustered on the filter column: sorting by time cut data read from 230 MB to 3.2 MB for a one-day query."
  - "On object storage the same rules apply with higher latency per request: partition by the common filter, sort within files, and check row groups scanned in EXPLAIN ANALYZE."
sources:
  - title: "Reading and Writing Parquet Files"
    publisher: DuckDB documentation
    url: https://duckdb.org/docs/2.0/data/parquet/overview.html
  - title: "S3 API Support (httpfs)"
    publisher: DuckDB documentation
    url: https://duckdb.org/docs/2.0/core_extensions/httpfs/s3api.html
  - title: "File Format"
    publisher: Apache Parquet
    url: https://parquet.apache.org/docs/file-format/
---

A lot of analytics now runs as "SQL straight on files": Parquet in a bucket, an engine such as DuckDB on a laptop or in a Lambda, and no warehouse in between. It works remarkably well, until a query that should take milliseconds reads the whole dataset. Usually the engine isn't at fault. The files are laid out so that nothing can be skipped.

This post explains what makes a Parquet query fast, using one experiment where only the file layout changes.

## How Parquet stores a table

A Parquet file splits the table into **row groups** (horizontal slices, typically about 100,000 to 1,000,000 rows). Inside each row group, every column is stored separately as a **column chunk**. A footer at the end of the file records where every column chunk starts, along with per-chunk statistics such as the minimum and maximum value.

That layout gives a reader two ways to avoid work:

- **Projection pushdown.** Read only the columns the query uses. DuckDB's docs say "only the columns required for the query are read."
- **Filter pushdown with statistics.** If a filter is `ts >= '2026-01-20'` and a row group's `ts` column has a max of `2026-01-05`, the whole row group can be skipped without reading it. DuckDB's docs describe using the filter to "skip parts of the file using the built-in zonemaps."

You can look at those statistics directly:

```sql
SELECT row_group_id, stats_min, stats_max
FROM parquet_metadata('sorted.parquet')
WHERE path_in_schema = 'ts';
-- 0 | 2026-01-01 00:00:00 | 2026-01-01 08:31:59.75
-- 1 | 2026-01-01 08:32:00 | 2026-01-01 17:03:59.75
```

## The experiment

I generated 30 million synthetic events (timestamp, user, kind, amount and a 40-byte payload) with DuckDB 2.0.1 on a laptop and wrote them three ways:

```sql
COPY (SELECT * FROM ev ORDER BY ts)
  TO 'sorted.parquet'   (FORMAT parquet, ROW_GROUP_SIZE 122880);
COPY (SELECT * FROM ev ORDER BY hash(user_id))
  TO 'shuffled.parquet' (FORMAT parquet, ROW_GROUP_SIZE 122880);
COPY (SELECT *, strftime(ts, '%Y-%m-%d') AS day FROM ev)
  TO 'events'           (FORMAT parquet, PARTITION_BY (day));
```

Then I asked each for one day's totals:

```sql
SELECT count(*), sum(amount)
FROM read_parquet('sorted.parquet')
WHERE ts >= '2026-01-20' AND ts < '2026-01-21';
```

| Layout | Time | Row groups scanned | Data read |
|---|---|---|---|
| Sorted by `ts` | 8.3 ms | 4 of 245 | 3.2 MB |
| Sorted by user (time scattered) | 116.8 ms | 245 of 245 | 230.3 MB |
| Partitioned by day (87 files) | 4.0 ms | one directory | |

Same rows, same answer (345,600 events), same engine. The only difference is whether the min/max ranges of each row group are narrow on the filter column. In the shuffled file, every row group contains timestamps from the whole period, so every range overlaps the filter and nothing can be skipped.

Projection matters too. `sum(amount)` over the whole sorted file took 53 ms. A query touching the wide `payload` and `user_id` columns took 668 ms, because it had to read and decode far more bytes.

## Reading the evidence

Don't guess; `EXPLAIN ANALYZE` tells you:

```text
Function: PARQUET_SCAN
Filters: (ts >= '2026-01-20 00:00:00'::TIMESTAMP) AND (ts < '2026-01-21 00:00:00'::TIMESTAMP)
Total Files Read: 1
Row Groups Scanned: 4 / 245
```

Three things to check:

- **Is the filter listed on the scan?** If it isn't, it wasn't pushed down. A filter wrapped in a function, such as `WHERE date_trunc('day', ts) = ...`, can stop the engine from using the statistics. Write range filters on the raw column instead.
- **Row groups scanned.** That's your pruning ratio.
- **Data read and files read.** On S3, every file and row group is at least one request.

## Doing it on S3

DuckDB reads `s3://` paths through the `httpfs` extension, using credentials from the usual AWS chain:

```sql
CREATE OR REPLACE SECRET s3 (TYPE s3, PROVIDER credential_chain);

SELECT count(*), sum(amount)
FROM read_parquet('s3://my-bucket/events/*/*.parquet', hive_partitioning = true)
WHERE day = '2026-01-20';
```

The docs note that `httpfs` supports **partial reads** from S3 (HTTP range requests), so the engine fetches the footer, then only the column chunks it needs, the same as locally. Globs are expanded with S3's `ListObjectsV2`. What changes is cost per operation: each request adds latency, often tens of milliseconds, so the layout rules matter more:

1. **Partition by the most common filter**, usually date, so whole files are skipped before any are opened. `hive_partitioning` turns `day=2026-01-20/` in the path into a column you can filter on.
2. **Sort within files by the next most common filter** so row-group statistics are narrow.
3. **Avoid tiny files.** Thousands of 1 MB files mean thousands of requests and footers. Aim for files in the hundreds of megabytes, each with several row groups.
4. **Don't over-partition.** Partitioning by a high-cardinality column, such as user ID, creates the tiny-file problem. Sort by it within files instead.

## When layout can't help

Statistics prune ranges, not arbitrary values. A filter on a column that is spread evenly through every row group, such as `kind = 'refund'` across all days, still reads that column in every row group, since every min/max range includes it. For that you need a different sort order, a separate copy of the data organised for that access pattern, or a table format (Iceberg, Delta) that adds richer metadata and maintains it for you.

## In short

Parquet lets an engine skip columns it doesn't need and row groups whose statistics rule them out. Whether it can skip anything depends on how you wrote the files: partition by your main filter, sort within files, keep files reasonably large, and confirm with `EXPLAIN ANALYZE` that row groups are actually being pruned.
