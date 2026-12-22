---
title: "Postgres connection pooling with PgBouncer: pool modes, sizing, and what breaks in transaction mode"
dek: "Serverless functions, autoscaled pods and per-request connections can open thousands of connections to a database that was sized for a hundred. A pooler multiplexes them onto a few real connections, but transaction pooling quietly changes what SQL is safe. This guide covers the pool modes, how to size pools, and the session features you lose."
date: 2026-04-22
topic: engineering
tags: [postgres, pgbouncer, databases, performance, scaling]
takeaways:
  - "Every Postgres connection is a server process with its own memory, and max_connections (default 100) sizes shared resources, so 'just raise it' doesn't scale; pool instead."
  - "Transaction pooling gives a server connection to a client only for one transaction, which multiplexes thousands of clients onto a small pool but breaks SET, LISTEN, session advisory locks, WITH HOLD cursors and SQL-level PREPARE."
  - "Set PgBouncer's max_prepared_statements (default 200 in current versions) for protocol-level prepared statements, use SET LOCAL instead of SET, and size the server pool for the database's cores, not for the number of clients."
sources:
  - title: "PgBouncer features (pool modes and SQL compatibility)"
    publisher: PgBouncer
    url: https://www.pgbouncer.org/features.html
  - title: "PgBouncer configuration"
    publisher: PgBouncer
    url: https://www.pgbouncer.org/config.html
  - title: "Connections and Authentication (max_connections)"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/runtime-config-connection.html
---

A common scaling incident: traffic grows, the platform adds pods, each pod opens a pool of 20 connections, and one day Postgres answers `FATAL: sorry, too many clients already`. Or worse, it accepts them, and performance collapses as hundreds of backends compete for a handful of CPU cores.

## Why Postgres needs a pooler

Postgres runs **one server process per connection**. Each one has its own memory, and the docs note that Postgres "sizes certain resources based directly on the value of `max_connections`", including shared memory. The default is typically **100**.

Raising `max_connections` to 5,000 doesn't fix the problem. Thousands of mostly idle connections still cost memory and scheduling overhead, and if many become active at once, the database thrashes instead of queueing. What applications need is many *client* connections. What the database needs is a few *busy* ones. A **connection pooler** in between maps one to the other.

## PgBouncer's three pool modes

| Mode | Server connection is held for | Compatibility |
|---|---|---|
| **Session** (default) | The whole client connection | "Supports all PostgreSQL features"; little multiplexing |
| **Transaction** | One transaction | Big multiplexing; breaks session features |
| **Statement** | One statement | Multi-statement transactions disallowed; niche |

**Session pooling** mainly saves connection set-up cost. If 1,000 clients stay connected, you still need 1,000 server connections.

**Transaction pooling** is where the leverage is. A client gets a server connection at `BEGIN` (or at an autocommit statement) and gives it back at `COMMIT`. Most application connections spend most of their time idle between transactions, so a pool of 20–50 server connections can serve thousands of clients.

## What breaks in transaction mode

Consecutive transactions from one client may run on **different server connections**. Anything that relies on state living on the connection between transactions breaks. From PgBouncer's compatibility table, these **never work** in transaction pooling:

- **`SET` / `RESET`**: a session setting lands on whichever server connection ran it, and leaks to the next client that gets that connection.
- **`LISTEN`**: notifications go to a connection you no longer hold.
- **Session-level advisory locks** (`pg_advisory_lock`): the lock stays with the server connection, not your client.
- **`WITH HOLD` cursors**, **`PREPARE` / `DEALLOCATE`** in SQL, `LOAD`, and temp tables with `PRESERVE`/`DELETE ROWS`.

These **work**: `NOTIFY`, `WITHOUT HOLD` cursors, `ON COMMIT DROP` temp tables, and **protocol-level prepared statements**, the kind drivers use, *if* `max_prepared_statements` is non-zero. PgBouncer's config docs give its default as **200**: PgBouncer tracks each client's named prepared statements and prepares them on whichever server connection the client lands on. SQL-level `PREPARE` is not tracked.

PgBouncer also skips `server_reset_query` in transaction mode, so nothing cleans up session state between clients. The rule is simple: **don't rely on session state.**

### Practical replacements

- `SET search_path` / `SET statement_timeout` → **`SET LOCAL`** inside the transaction, or set defaults per role with `ALTER ROLE ... SET`.
- Per-request context (tenant ID, user ID for row-level security) → **`set_config(name, value, true)`**, which is transaction-local.
- Session advisory locks → **transaction-level** locks (`pg_advisory_xact_lock`), released at commit.
- `LISTEN` → a **dedicated direct connection** (or a session-mode pool) for the listener.
- Migrations → run them **directly against Postgres**, not through the transaction pooler, since they often use session features and long transactions.

## Sizing the pool

Two numbers matter, and they're easy to confuse:

- **`max_client_conn`** (default 100): how many client connections PgBouncer accepts. Set it to cover all your app instances' pools, which is cheap for PgBouncer. You may also need to raise OS file-descriptor limits.
- **`default_pool_size`** (default 20): server connections **per user/database pair**. This is the number that actually hits Postgres.

Size the server pool for **the database's capacity, not the number of clients**. A rule of thumb is a small multiple of the database's CPU cores. Beyond that, extra active connections add contention, not throughput. Then load test: watch PgBouncer's `SHOW POOLS` for clients waiting (`cl_waiting`) and Postgres for CPU and lock waits. Waiting clients with an idle database means a pool that's too small. Waiting clients with a saturated database means you need a bigger database or faster queries, not more connections.

Keep **application-side pools small** too. Twenty pods each holding 50 connections to PgBouncer is fine, but the same pods connecting straight to Postgres is 1,000 backends.

## Transaction hygiene matters more

With transaction pooling, a transaction holds a scarce server connection for its whole life. So:

- **Don't do slow work inside a transaction**: no HTTP calls, no LLM calls, no waiting on users.
- **Watch `idle in transaction`** sessions, and set `idle_in_transaction_session_timeout` so a leaked transaction can't hold a connection forever.
- **Set `statement_timeout`** per role or with `SET LOCAL`, so runaway queries free their connection.

## Where poolers live

- **Sidecar or per-node PgBouncer**: low latency, but many pools, so total server connections multiply.
- **Central PgBouncer tier** in front of the database: one place to size and observe. Run at least two instances for availability.
- **Managed poolers**: many cloud Postgres services offer one built in. Check which mode it uses and whether it supports prepared statements.

## In short

Postgres connections are processes, so scale clients with a pooler, not with `max_connections`. Transaction pooling multiplexes thousands of clients onto a small pool, as long as your app doesn't rely on session state: use `SET LOCAL` and `set_config(..., true)`, transaction-level advisory locks, a separate connection for `LISTEN` and migrations, and enable `max_prepared_statements`. Size the server pool for the database's cores, and keep transactions short.
