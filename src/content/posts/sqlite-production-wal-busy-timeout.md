---
title: "SQLite in production: WAL mode, busy_timeout and why BEGIN IMMEDIATE matters"
dek: "SQLite handles real traffic well, but its concurrency rules surprise people. In a test with eight writers, setting a 5-second busy timeout changed nothing until the transactions started with BEGIN IMMEDIATE, and then every write succeeded. Here is why, plus WAL, checkpoints and the settings to use."
date: 2026-01-26
topic: engineering
tags: [sqlite, databases, concurrency, python, reliability]
takeaways:
  - "Turn on WAL so readers and the single writer don't block each other, and set a busy timeout so writers queue instead of failing."
  - "A transaction that reads first and writes later can fail with SQLITE_BUSY immediately, without waiting, because the busy handler is skipped when waiting could deadlock; start write transactions with BEGIN IMMEDIATE."
  - "Watch the WAL file: long-running readers stop checkpoints from resetting it; keep transactions short and stay on a SQLite version with the 2026 WAL-reset fix."
sources:
  - title: "Write-Ahead Logging"
    publisher: SQLite
    url: https://www.sqlite.org/wal.html
  - title: "BEGIN TRANSACTION"
    publisher: SQLite
    url: https://www.sqlite.org/lang_transaction.html
  - title: "Register A Callback To Handle SQLITE_BUSY Errors"
    publisher: SQLite C API
    url: https://www.sqlite.org/c3ref/busy_handler.html
further:
  - title: "PRAGMA statements (synchronous, busy_timeout, foreign_keys)"
    publisher: SQLite
    url: https://www.sqlite.org/pragma.html
---

SQLite has become a serious choice for production web apps: one file, no server, microsecond reads, and tools for replication and backup. The common failure is not performance. It's `database is locked` errors under concurrent writes, which teams then "fix" by adding retries everywhere.

Those errors have a precise cause and a two-line fix. This post shows both with an experiment.

## The concurrency model in one paragraph

SQLite allows **many readers but only one writer at a time**. In the default rollback-journal mode, a writer also blocks readers while it commits. In **WAL** (write-ahead log) mode, a writer appends changes to a separate `-wal` file while readers keep reading a consistent snapshot of the database, so readers and the writer don't block each other. There's still only one writer: the SQLite docs are explicit that writers take turns appending to the single WAL file.

When a connection wants to write while another is writing, it gets `SQLITE_BUSY` (Python reports it as `database is locked`), unless a **busy handler** makes it wait and retry. `PRAGMA busy_timeout` (Python's `timeout=` argument) installs one.

## The experiment

Eight threads, each with its own connection, each doing 200 read-then-write transactions on one counter row. That's 1,600 attempted increments, using Python's built-in `sqlite3` with SQLite 3.50.4:

```python
c = sqlite3.connect(path, isolation_level=None, timeout=busy_ms / 1000)
for _ in range(iters):
    try:
        c.execute(begin)                                                  # "begin" or "begin immediate"
        n = c.execute("select n from counters where id=1").fetchone()[0]  # read first...
        time.sleep(0.0005)                                                # (some app logic)
        c.execute("update counters set n=? where id=1", (n + 1,))         # ...then write
        c.execute("commit")
    except sqlite3.OperationalError:                                      # database is locked
        c.execute("rollback")
```

| Mode | Transaction start | busy_timeout | Committed | SQLITE_BUSY |
|---|---|---|---|---|
| Rollback journal | `BEGIN` | 0 | 29 | 1,571 |
| WAL | `BEGIN` | 0 | 180 | 1,420 |
| WAL | `BEGIN` | **5,000 ms** | 179 | 1,421 |
| WAL | `BEGIN IMMEDIATE` | 0 | 40 | 1,560 |
| WAL | `BEGIN IMMEDIATE` | **5,000 ms** | **1,600** | **0** |

WAL helps, but the striking rows are the middle and last ones. A 5-second busy timeout with a plain `BEGIN` changed **nothing**: 89% of transactions still failed instantly. The same timeout with `BEGIN IMMEDIATE` let every transaction succeed, and the counter ended at exactly 1,600.

## Why the busy timeout didn't help

A plain `BEGIN` is `DEFERRED`: the transaction starts as a *read* transaction at the first `SELECT`, and tries to upgrade to a *write* transaction at the `UPDATE`. The SQLite docs say that upgrade fails with `SQLITE_BUSY` if another connection has already modified the database or is in the middle of doing so.

The key detail is in the busy-handler docs: *the presence of a busy handler does not guarantee that it will be invoked*. If waiting could deadlock, SQLite returns `SQLITE_BUSY` straight away. A reader trying to become a writer while another connection is writing is exactly that case. The writer can't finish while your read lock is pinned to an older snapshot, and your snapshot can't safely become a write once someone else has committed. Waiting can't fix it, so SQLite doesn't wait.

`BEGIN IMMEDIATE` takes the write lock **at the start**, before any reads. If another writer holds it, that's an ordinary wait, which the busy handler handles. Transactions queue up and run one after another.

## The settings to use

```sql
PRAGMA journal_mode = WAL;        -- persistent: set once per database file
PRAGMA busy_timeout = 5000;       -- per connection: wait up to 5 s for the write lock
PRAGMA synchronous = NORMAL;      -- per connection: a common pairing with WAL
PRAGMA foreign_keys = ON;         -- per connection: off by default
```

And in application code:

- **Start every transaction that will write with `BEGIN IMMEDIATE`.** Most ORMs and drivers let you configure this. In Python's `sqlite3`, use `isolation_level=None` and issue `BEGIN IMMEDIATE` yourself.
- **Keep write transactions short.** Do network calls, template rendering and anything slow *outside* the transaction. With one writer, a slow transaction is everyone's latency.
- **Use read-only transactions (plain `BEGIN`, or none) for reads.** In WAL mode they never block the writer.

`synchronous = NORMAL` in WAL mode trades a little durability (the last transactions before a power loss may be lost, but the database stays consistent) for far fewer fsyncs. If you can't lose a committed write, keep `FULL`.

## Checkpoints and a growing WAL

WAL changes are copied back into the main database by **checkpoints**. By default one runs automatically after a commit once the WAL reaches 1,000 pages (about 4 MB). The docs warn about **checkpoint starvation**: if there's always at least one active reader, checkpoints can't reset the WAL, and it grows without bound.

- Don't hold read transactions open, such as an idle connection inside `BEGIN`, a long-running analytics query, or a cursor you never finish.
- If your workload has continuous overlapping reads, run `PRAGMA wal_checkpoint(TRUNCATE)` from a maintenance job at a quiet moment, and monitor the `-wal` file size.
- Never delete the `-wal` or `-shm` file on its own. It can hold committed transactions.

## Two more constraints

- **One host only.** WAL needs shared memory between processes, and the docs say it doesn't work over a network filesystem. Put the database on local disk or a block volume, never NFS or SMB.
- **Check your SQLite version.** The SQLite site warns of a WAL-reset bug in versions 3.7.0 through 3.51.2 that can corrupt the database when two connections write or checkpoint at the same instant. It's fixed in 3.51.3, with backports to 3.50.7 and 3.44.6. Many language runtimes bundle their own SQLite: the Python used for the experiment above shipped 3.50.4, which is affected. Check `sqlite3.sqlite_version` and upgrade.

## When SQLite isn't the answer

If you need writes from more than one machine, or sustained write rates where one writer at a time is the bottleneck, use a client-server database. For a single-node app, even a busy one, SQLite with WAL, a busy timeout and `BEGIN IMMEDIATE` is simple, fast and predictable.

## In short

Enable WAL, set a busy timeout, and start write transactions with `BEGIN IMMEDIATE`. Without that last step, the busy timeout can't help: a read transaction that tries to upgrade while another connection is writing fails immediately by design. Keep transactions short, keep readers from starving checkpoints, and run a SQLite version with the WAL-reset fix.
