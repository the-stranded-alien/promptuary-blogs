---
title: "Zero-downtime schema migrations in Postgres: lock levels, expand/contract, and the statements that are safe"
dek: "Most migration outages aren't slow queries. They're a schema change taking a lock that blocks every read and write, or rewriting a large table. This guide covers which ALTER statements are safe, the multi-step patterns for the ones that aren't, and the lock_timeout guard every migration should run with."
date: 2026-02-25
topic: engineering
tags: [postgres, databases, migrations, devops, reliability]
takeaways:
  - "Most ALTER TABLE forms take ACCESS EXCLUSIVE, the one lock that blocks plain SELECTs; keep those statements instant, and never let them wait indefinitely: SET lock_timeout."
  - "Use the safe forms: ADD COLUMN with a constant default (no rewrite), CREATE INDEX CONCURRENTLY, constraints added NOT VALID then validated, and SET NOT NULL backed by a validated CHECK."
  - "For renames and type changes, expand and contract: add the new shape, dual-write and backfill in batches, switch reads, then remove the old shape in a later deploy."
sources:
  - title: "ALTER TABLE"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/sql-altertable.html
  - title: "CREATE INDEX (Building Indexes Concurrently)"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/sql-createindex.html
  - title: "Explicit Locking"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/explicit-locking.html
further:
  - title: "Client Connection Defaults (lock_timeout, statement_timeout)"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/runtime-config-client.html
---

A familiar incident: someone deploys a one-line migration, `ALTER TABLE orders ...`, and the site stops responding. CPU is idle. Nothing is slow. Every request is simply *waiting*. The cause is almost always one of two things: a statement that takes Postgres's strongest table lock and holds or waits for it, or a statement that quietly rewrites a large table.

## The lock that matters

The ALTER TABLE docs are explicit: an **`ACCESS EXCLUSIVE`** lock is taken "unless explicitly noted". The explicit-locking chapter explains what that means. It conflicts with every other mode, guarantees the holder is the only transaction accessing the table at all, and is the **only lock that blocks a plain `SELECT`**.

So an `ACCESS EXCLUSIVE` statement is safe only if it's **instant**: it gets the lock, changes the catalog and releases it. Two things make it unsafe:

1. **It does real work while holding the lock**, such as rewriting the table or scanning it to check a constraint.
2. **It has to wait for the lock.** If a long-running transaction holds even a weak lock on the table, the migration waits. The docs say a transaction seeking a lock "will wait indefinitely for conflicting locks to be released" unless there's a deadlock. A migration stuck waiting behind a long transaction while traffic piles up is the classic outage.

## Rule 1: every migration runs with a lock timeout

```sql
SET lock_timeout = '3s';        -- give up if the lock isn't available quickly
SET statement_timeout = '15min'; -- upper bound for the statement itself
ALTER TABLE orders ADD COLUMN note text;
```

`lock_timeout` aborts a statement that waits longer than the limit to acquire a lock, and it applies to each lock attempt. A migration that can't get its lock fails fast instead of stalling the application, and your tool retries a moment later. The docs advise against setting it globally in `postgresql.conf`. Set it in the migration session.

Also look for long transactions *before* migrating. `pg_stat_activity` with an old `xact_start` is the usual culprit.

## Rule 2: know which statements rewrite or scan

| Change | Safe form | Why |
|---|---|---|
| Add a column | `ADD COLUMN c type DEFAULT <constant>` | A non-volatile default is stored in metadata: "a rewrite of the table" isn't required |
| Add a column with `DEFAULT now()`-style volatile value, an identity or a stored generated column | Avoid on big tables; add nullable, backfill in batches | These rewrite the whole table and its indexes |
| Add an index | `CREATE INDEX CONCURRENTLY` | Doesn't block inserts, updates or deletes |
| Add a foreign key or CHECK | `ADD CONSTRAINT ... NOT VALID`, then `VALIDATE CONSTRAINT` | Validation takes only `SHARE UPDATE EXCLUSIVE` |
| Make a column NOT NULL | Validated `CHECK (c IS NOT NULL)` first, then `SET NOT NULL` | With a valid proving CHECK, "the table scan is skipped" |
| Change a column type | Expand/contract (below) | "Normally" rewrites the table and its indexes |

### Indexes, concurrently

```sql
CREATE INDEX CONCURRENTLY orders_customer_idx ON orders (customer_id);
```

A normal `CREATE INDEX` blocks writes, though not reads, until it finishes. `CONCURRENTLY` doesn't, but there are trade-offs: it scans the table twice, waits for existing transactions, takes significantly longer, can't run inside a transaction block (so your migration tool must run it outside one), and if it fails it leaves an **`INVALID`** index that still slows writes. Check for one and drop it or `REINDEX INDEX CONCURRENTLY`.

### Constraints in two steps

```sql
ALTER TABLE orders ADD CONSTRAINT orders_customer_fk
  FOREIGN KEY (customer_id) REFERENCES customers (id) NOT VALID;   -- instant; enforced for new rows
ALTER TABLE orders VALIDATE CONSTRAINT orders_customer_fk;         -- scans, but allows reads and writes
```

The same works for CHECK constraints. For NOT NULL on a big table, add `CHECK (col IS NOT NULL) NOT VALID`, validate it, then `SET NOT NULL`, which uses the validated check instead of scanning. Drop the redundant CHECK afterwards if you like.

## Rule 3: expand and contract for everything else

Renaming a column or changing its type can't be done in one safe step, because the running application depends on the old shape. Split it across deploys:

1. **Expand:** add the new column (`customer_ref bigint`, nullable, no rewrite).
2. **Dual-write:** deploy code that writes both old and new columns.
3. **Backfill in batches:** copy old values into the new column a few thousand rows at a time, with short transactions and pauses, so you don't hold locks or flood replication:

```sql
UPDATE orders SET customer_ref = customer_id::bigint
WHERE id IN (SELECT id FROM orders WHERE customer_ref IS NULL LIMIT 5000);
```

4. **Add constraints and indexes** on the new column with the safe forms above.
5. **Switch reads** to the new column, deploy, and watch.
6. **Contract:** stop writing the old column, then drop it in a later deploy.

Each step is safe with old and new application versions running side by side, which is exactly the situation during a rolling deploy.

## Rule 4: keep migrations small and separate from code

- **One risky change per migration.** A migration with five statements takes the strictest lock any of them needs, and if it fails halfway, recovery is harder.
- **Don't wrap slow work in the same transaction as a lock.** A transaction that takes `ACCESS EXCLUSIVE` and then backfills holds that lock until commit.
- **Ship schema before code that needs it, and remove schema after code stops using it.**
- **Test against production-sized data.** A rewrite that takes 50 ms on a dev database takes an hour on a 200 GB table.

## A pre-flight checklist

- [ ] `lock_timeout` set for the migration session, with retry on failure
- [ ] No long-running transactions on the target tables
- [ ] No table rewrites (volatile defaults, type changes) on large tables
- [ ] Indexes built `CONCURRENTLY`, outside a transaction, and checked for `INVALID`
- [ ] Constraints added `NOT VALID`, then validated
- [ ] Renames and type changes done as expand/contract across deploys
- [ ] Backfills batched, throttled and resumable

## In short

Migration outages come from `ACCESS EXCLUSIVE` locks that are held too long or waited on too long, and from accidental table rewrites. Run every migration with a `lock_timeout`, use the forms Postgres makes cheap (constant defaults, concurrent indexes, `NOT VALID` then `VALIDATE`, CHECK-backed `SET NOT NULL`), and turn renames and type changes into expand, migrate and contract steps that work with old and new code at once.
