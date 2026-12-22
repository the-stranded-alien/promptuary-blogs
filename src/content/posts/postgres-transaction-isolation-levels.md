---
title: "Transaction isolation in Postgres: what Read Committed, Repeatable Read and Serializable really prevent"
dek: "Most applications run on Postgres's default isolation level without knowing what it allows, and race-condition bugs follow: double bookings, overdrawn balances, invariants that hold in every test and break in production. This post explains each level as Postgres implements it, the anomalies each one permits, how Serializable Snapshot Isolation works, and how to write the retry loop it requires."
date: 2026-09-28
topic: engineering
tags: [postgres, transactions, concurrency, isolation, databases]
takeaways:
  - "Read Committed (the default) gives each statement a fresh snapshot, so two reads in one transaction can disagree; concurrent updates to the same row re-check the WHERE clause against the new version, which is fine for simple single-row updates and wrong for complex conditions."
  - "Repeatable Read gives the whole transaction one snapshot and fails conflicting updates with 'could not serialize access', but still permits anomalies like write skew; Postgres's Repeatable Read also prevents phantom reads."
  - "Serializable uses Serializable Snapshot Isolation: non-blocking predicate locks detect dangerous read/write dependencies and abort one transaction, so every commit matches some serial order; retry on SQLSTATE 40001 and don't trust results from transactions that abort."
sources:
  - title: "Transaction Isolation"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/transaction-iso.html
  - title: "Serialization Failure Handling"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/mvcc-serialization-failure-handling.html
  - title: "Serializable Snapshot Isolation in PostgreSQL"
    publisher: VLDB 2012 (Ports and Grittner)
    url: https://arxiv.org/abs/1208.4179
---

Here's a bug that passes every test: an on-call scheduling app requires at least one doctor on call. Two doctors, both on call, each click "go off call" at the same moment. Each transaction checks "is someone else still on call?", sees yes, and removes its own doctor. Both commit. Nobody is on call.

No row was written twice, and no lock was violated. The bug lives in the **isolation level**, which decides what each transaction can see of the others. Most applications run on Postgres's default without knowing what it allows.

## The anomalies

The SQL standard defines isolation levels by which **phenomena** they forbid. Postgres's docs list four:

- **Dirty read:** reading another transaction's **uncommitted** writes.
- **Nonrepeatable read:** re-reading a row and finding it changed by a transaction that committed in between.
- **Phantom read:** re-running a query and getting a different **set** of rows because another transaction inserted or deleted matching rows.
- **Serialization anomaly:** a set of committed transactions whose result matches **no** one-at-a-time ordering of them.

| Level | Dirty read | Nonrepeatable read | Phantom read | Serialization anomaly |
|---|---|---|---|---|
| Read Uncommitted | Not in Postgres | Possible | Possible | Possible |
| Read Committed | No | Possible | Possible | Possible |
| Repeatable Read | No | No | Not in Postgres | Possible |
| Serializable | No | No | No | No |

Postgres is stricter than the standard requires in two places: Read Uncommitted behaves like Read Committed, and Repeatable Read also prevents phantoms.

## Read Committed (the default)

Each **statement** sees a snapshot of data committed **before that statement started**. A transaction sees its own uncommitted changes, but two `SELECT`s in the same transaction can return different results if others commit in between.

Writes add a subtlety. When `UPDATE`, `DELETE` or `SELECT ... FOR UPDATE` finds a row that a concurrent transaction is changing, it **waits**. If that transaction commits, Postgres **re-evaluates the WHERE clause against the new version** of the row and proceeds if it still matches.

The docs' example shows when this is right: transferring $100 by updating two specific accounts. If someone else changed account 7534 concurrently, you want to apply your change to their updated balance, and you do.

It's wrong for **read-then-write logic**. The docs warn that an updating command can see an **inconsistent snapshot**: the concurrent updates to the rows it touches, but not their effects on other rows. That makes Read Committed unsuitable for complex search conditions. The on-call bug happens here, and it happens at Repeatable Read too.

**Use it when** each statement is self-contained: single-row updates (`SET balance = balance - 100 WHERE id = ...`), inserts protected by unique constraints, or invariants enforced by constraints or explicit row locks.

## Repeatable Read

The whole **transaction** sees one snapshot, taken at its first statement. Repeated queries return the same rows and values. Postgres's version prevents phantoms too.

If a Repeatable Read transaction tries to update or lock a row that another transaction changed **after** its snapshot, it fails:

```text
ERROR: could not serialize access due to concurrent update
```

The docs say what to do: abort and **retry the whole transaction**. On the second attempt, the new snapshot includes the other change, so there's no conflict. Read-only transactions never get these errors.

What Repeatable Read **doesn't** prevent is **write skew**, the on-call bug: two transactions read overlapping data, each writes a *different* row based on what it read, and together they break an invariant neither could break alone. The docs also note that a read-only transaction at this level can see an inconsistent picture, such as a batch marked complete without one of its detail rows, and conclude that enforcing business rules at this level isn't likely to work correctly without care.

## Serializable

Serializable guarantees that any set of concurrent serializable transactions has **the same effect as running them one at a time, in some order**.

The docs' example: a table with class 1 rows summing to 30 and class 2 rows summing to 300. Transaction A sums class 1 and inserts the total (30) as a class 2 row. Transaction B concurrently sums class 2 and inserts the total (300) as a class 1 row. Run serially in either order, one of them would have seen the other's insert and computed 330. At Repeatable Read, both commit, an outcome no serial order produces. At Serializable, one commits and the other gets:

```text
ERROR: could not serialize access due to read/write dependencies among transactions
```

### How Postgres does it: Serializable Snapshot Isolation

Postgres implements Serializable with **SSI**, described by Dan Ports and Kevin Grittner (VLDB 2012), the first production database release to ship it. Transactions still run on snapshots, without blocking each other. In addition, Postgres takes **predicate locks** that record what each transaction **read**. These locks **never block** and can't cause deadlocks. They're used to detect dependency patterns between concurrent transactions that could produce an anomaly, and when one appears, a transaction is aborted.

The paper reports performance only slightly below plain snapshot isolation, and better than two-phase locking on read-heavy workloads.

### Rules for using Serializable

- **Retry on serialization failure.** Every such error has SQLSTATE **`40001`**. Retrying deadlocks (`40P01`) is often sensible too, and sometimes unique violations (`23505`) when they come from a read-then-insert race.
- **Don't trust what you read until commit.** Results from a transaction that later aborts may be inconsistent and must be discarded. The exception is `READ ONLY DEFERRABLE` transactions, which wait for a safe snapshot and can trust their reads immediately.
- **Help it avoid false positives:** declare transactions `READ ONLY` when possible, keep transactions short, avoid sessions left "idle in transaction", use a connection pool, and drop explicit `FOR UPDATE` locks that Serializable now makes unnecessary. If the predicate lock table runs short, raise `max_pred_locks_per_transaction` and related settings.

```python
def run_serializable(conn, work, attempts=5):
    for i in range(attempts):
        try:
            with conn.transaction(isolation_level="serializable"):
                return work(conn)
        except SerializationFailure:      # SQLSTATE 40001
            sleep(backoff_with_jitter(i))
    raise TooMuchContention()
```

The whole transaction, including the reads that informed the decision, must be inside the retried function.

## Choosing a level

- **Read Committed** for most single-statement work and simple updates, with **constraints** (unique, check, exclusion, foreign keys) enforcing invariants wherever possible. They work at every level.
- **Explicit locks** (`SELECT ... FOR UPDATE` on the rows that define the invariant) when a specific read-then-write needs protection and you'd rather block than retry. For write skew you must lock what you **read**, which isn't always a fixed set of rows.
- **Repeatable Read** for consistent multi-query reads: reports, exports, and consistent backups of related data.
- **Serializable** when correctness depends on reads, and invariants span rows or can't be expressed as constraints, such as on-call rules, booking overlaps computed in code, or balances across accounts. Pay for it with a retry loop.

## In short

Isolation levels decide which concurrency anomalies your code can hit. Postgres's default, Read Committed, gives each statement its own snapshot and re-checks concurrent row updates, which is safe for simple updates and unsafe for read-then-write logic. Repeatable Read gives the transaction one snapshot and rejects conflicting updates, but still allows write skew. Serializable, implemented as non-blocking SSI, aborts transactions that would produce non-serial results. Retry on SQLSTATE 40001, don't trust reads from aborted transactions, and lean on database constraints wherever they can express the rule.
