---
title: "UUIDv7 primary keys in Postgres 18: why random UUIDs hurt B-trees, measured"
dek: "Postgres 18 adds a built-in uuidv7(). Loading 5 million rows took 50.8 seconds with random v4 keys and 17.0 seconds with v7, and the v4 index ended up 27% larger and half fragmented. Here is what a time-ordered key changes inside a B-tree, and what it leaks."
date: 2025-11-17
topic: cloud
tags: [postgres, databases, uuid, indexing, performance]
takeaways:
  - "Random UUIDv4 keys insert at random places in the primary-key B-tree, so every insert touches a random leaf page; once the index outgrows memory, that becomes cache misses, page splits and extra WAL."
  - "UUIDv7 puts a 48-bit millisecond timestamp first, so new keys land at the right edge of the index like a sequence, while staying globally unique without coordination."
  - "The timestamp is readable by anyone holding the ID (uuid_extract_timestamp); keep v4 for identifiers where creation time must stay private."
sources:
  - title: "UUID Functions (uuidv4, uuidv7, uuid_extract_timestamp)"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/functions-uuid.html
  - title: "RFC 9562: Universally Unique IDentifiers (UUIDs)"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc9562.html
  - title: "UUID Type"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/datatype-uuid.html
further:
  - title: "pgstattuple (pgstatindex)"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/pgstattuple.html
---

UUIDs are a popular primary key: clients and services can generate them without asking the database, they don't reveal row counts, and they merge cleanly across shards. The usual choice, version 4, is 122 bits of randomness. RFC 9562, the 2024 UUID standard, says plainly that v4 "has poor database-index locality". New values land at random positions in the index.

Postgres 18 (September 2025) added a built-in `uuidv7()` alongside `uuidv4()`, plus `uuid_extract_timestamp()` and `uuid_extract_version()`. This post measures what the change does to a real B-tree.

## What's inside a UUIDv7

RFC 9562 section 5.7 lays out the 128 bits:

```text
| unix_ts_ms (48 bits) | ver=7 (4) | rand_a (12) | var (2) | rand_b (62) |
```

The first 48 bits are the Unix time in milliseconds, big-endian, so UUIDs sort by creation time. The Postgres docs describe its version as millisecond timestamp plus a sub-millisecond fraction plus random bits. In Postgres:

```sql
select uuidv7();                                  -- 01a29e5c-2fca-7ea1-ba27-ec7169f242e3
select uuid_extract_timestamp(uuidv7());          -- 2026-12-22 15:26:11.402+00
select uuid_extract_version(uuidv7());            -- 7
```

In my test, 100,000 values generated in one statement came out strictly increasing.

## The experiment

Postgres 18 in Docker with a deliberately small `shared_buffers = 128MB`, so the index soon outgrows the cache, as it would on a large production table:

```sql
create table k4 (id uuid primary key default gen_random_uuid(), v int);
create table k7 (id uuid primary key default uuidv7(),          v int);

insert into k4 (v) select g from generate_series(1, 5000000) g;
insert into k7 (v) select g from generate_series(1, 5000000) g;
```

WAL volume came from `pg_stat_wal` (reset before each load), and index shape from `pgstatindex()` in the `pgstattuple` extension.

| | UUIDv4 (random) | UUIDv7 (time-ordered) |
|---|---|---|
| Insert 5M rows | 50.8 s | **17.0 s** |
| WAL written | 786 MB | 716 MB |
| Primary-key index size | 191 MB | **150 MB** |
| Average leaf density | 70.9% | 90.0% |
| Leaf fragmentation | 49.8% | 0% |
| Table (heap) size | 249 MB | 249 MB |

The table is the same size: rows go to the end of the heap either way. All the difference is in the index.

## Why random keys hurt

A B-tree keeps keys sorted. With UUIDv4, each new key belongs at a random position, so:

- **Every insert touches a random leaf page.** While the index fits in memory, that's just pointer chasing. Once it doesn't (here the index passed 128 MB), most inserts need a page that has been evicted, so they read it back in and later write it out.
- **Pages split in the middle.** When a random leaf fills, it splits roughly in half, leaving two half-empty pages that fill slowly as later random keys arrive. That's the 70.9% density: the v4 index stores the same keys in 27% more pages.
- **More pages get dirtied per checkpoint.** After each checkpoint, the first change to a page writes the whole page to WAL (full-page writes). Random inserts spread changes across many pages, adding WAL volume.
- **Ordered leaves don't match physical order.** The 49.8% fragmentation means half the leaf pages aren't followed by their logical next page on disk, which hurts range scans over the key.

With UUIDv7, new keys always belong at the right edge of the index, the same pattern as a `bigserial` sequence. Postgres's B-tree handles that case well: the rightmost page fills, a new one starts, and older pages are left full and untouched. Hence 90% density, zero fragmentation and 3× faster loading.

The gap depends on how far the index outgrows memory. On a small table with generous `shared_buffers`, v4 and v7 perform similarly. The cost of v4 shows up exactly when the table gets big, which is when it's hardest to change.

## What v7 gives up

**Creation time is public.** Anyone with the ID can read when it was made: `uuid_extract_timestamp()` does it in one call. RFC 9562 section 8 calls this "a very small attack surface" and recommends v4 for security-sensitive uses. Think about IDs in URLs that reveal when a user signed up, or that let someone estimate your sign-up rate from sequential samples. Common pattern: use a v7 primary key internally, and a separate random v4 (or a random token) where the identifier is public and timing matters.

**Ordering is only as good as the clocks.** Values from different machines are ordered by their clocks, and the RFC doesn't promise more than that. Don't use UUIDv7 order as the source of truth for "what happened first" across services. Use a real timestamp column for business logic.

**Hot right edge under heavy concurrency.** Like any increasing key, all inserts compete for the last leaf page. For most workloads this is far cheaper than random I/O, but at very high insert concurrency it's the same contention a sequence would have.

## Migrating

- New tables: `id uuid primary key default uuidv7()`.
- Existing v4 tables: you don't have to rewrite old keys. Switching the default makes *new* rows append at the right edge, and v4 and v7 values can coexist in one `uuid` column. The old part of the index stays fragmented until a `REINDEX`.
- Generating in the application works too: any RFC 9562 v7 library produces values Postgres stores and compares the same way. The `uuid` type holds any version.
- Before Postgres 18, the same benefit was available by generating v7 in the application or with an extension. Postgres 18 makes it built in.

## In short

Random UUIDv4 keys scatter inserts across the primary-key index. Once the index outgrows memory, that means cache misses, half-empty pages and extra WAL. UUIDv7 keeps UUID's coordination-free uniqueness but adds a timestamp prefix, so inserts append like a sequence. In this test that meant 3× faster loading and a 21% smaller, unfragmented index. Use `uuidv7()` for primary keys, and keep random identifiers wherever creation time is sensitive.
