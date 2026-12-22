---
title: "Upgrading Postgres major versions with seconds of downtime: a logical replication runbook"
dek: "pg_upgrade is fast, but it still takes the database offline, and rolling back is hard. Logical replication lets you build the new major version next to the old one, sync it live and switch over in seconds. This runbook covers the setup, the restrictions that catch teams out (schema, sequences, large objects), and the cutover."
date: 2026-02-04
topic: cloud
tags: [postgres, databases, upgrades, replication, operations]
takeaways:
  - "Postgres supports three upgrade paths: dump and restore, pg_upgrade in place, and logical replication to a new-version server, which the docs say can mean only several seconds of downtime."
  - "Logical replication doesn't copy schema, DDL, sequence values or large objects: copy the schema first, freeze DDL during the migration, and advance sequences before switchover."
  - "Every replicated table needs a primary key or replica identity; check that before you start, and rehearse the cutover, including the rollback."
sources:
  - title: "Upgrading a PostgreSQL Cluster"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/upgrading.html
  - title: "Logical Replication: Restrictions"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/logical-replication-restrictions.html
  - title: "Logical Replication: Upgrade"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/logical-replication-upgrade.html
---

Postgres ships a new major version every year, and each is supported for about five years. Sooner or later every team has to move a large production database to a new major version, and the default tool, `pg_upgrade`, means downtime. With `--link` mode the docs say upgrades "can be performed in minutes", but minutes of downtime with an awkward rollback is still a hard sell for a busy system.

The Postgres docs list a third option:

> It is also possible to use logical replication methods to create a standby server with the updated version of PostgreSQL… Such a switch-over results in only several seconds of downtime for an upgrade.

It works because logical replication sends *row changes*, not physical pages, so it can stream between different major versions. Here's how to do it without surprises.

## The shape of the migration

```text
 old primary (PG 16)  ── logical replication ──▶  new server (PG 18)
       ▲ app traffic                                   │ initial copy, then live changes
       │                                               ▼
   cutover: stop writes → wait for catch-up → fix sequences → repoint app → new is primary
```

## Before you start: the restrictions

The docs' restrictions page is the most important reading for this project. Logical replication **does not** replicate:

1. **Schema and DDL.** "The database schema and DDL commands are not replicated." Copy the schema with `pg_dump --schema-only` and keep it in sync by hand. In practice: **freeze schema changes** for the migration window.
2. **Sequence values.** Identity and serial *columns* replicate as data, but "the sequence itself would still show the start value on the subscriber." If you don't fix this before switchover, the first insert on the new primary fails with a duplicate key.
3. **Large objects** (`pg_largeobject`). There's no workaround other than storing that data in normal tables.
4. **Non-table relations.** Only tables, including partitioned tables. Views and materialized views come with the schema. Refresh materialized views on the new side.

Also check:

- **Replica identity.** `UPDATE` and `DELETE` need a way to find the row on the subscriber, normally the primary key. Tables without one need `REPLICA IDENTITY FULL`, which is slow on large tables and has datatype limits. Find them first:

```sql
SELECT c.oid::regclass
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema')
  AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary);
```

- **`TRUNCATE` and foreign keys.** Truncates replicate, but tables linked by foreign keys should be in the same subscription, or the truncate fails on the subscriber.
- **Partitions.** Partitions on the publisher must exist on the subscriber, or publish through the root with `publish_via_partition_root`.

## Step by step

**1. Prepare the old primary.** Set `wal_level = logical` (needs a restart), and make sure `max_replication_slots` and `max_wal_senders` have room.

**2. Build the new server** on the target version, with the same extensions installed (at compatible versions) and the same roles.

**3. Copy the schema.**

```bash
pg_dump --schema-only --no-publications --no-subscriptions -d app -h old | psql -d app -h new
```

**4. Publish and subscribe.**

```sql
-- on the old primary
CREATE PUBLICATION upgrade_pub FOR ALL TABLES;

-- on the new server
CREATE SUBSCRIPTION upgrade_sub
  CONNECTION 'host=old dbname=app user=replicator'
  PUBLICATION upgrade_pub;
```

The subscription first copies each table, then streams changes. For very large databases, the initial copy is the long part. Watch progress in `pg_subscription_rel` and replication lag in `pg_stat_replication`, and remember the old primary keeps WAL for the slot until the new server confirms it.

**5. Verify while live.** Compare row counts and checksums on a sample of tables, run your read-only test suite against the new server, and check query plans for important queries. A new major version can plan differently, so run `ANALYZE` on the new side after the copy.

## The cutover

This is the few-seconds part, and it should be scripted and rehearsed:

1. **Stop writes** to the old primary: put the app in maintenance mode or revoke write permissions.
2. **Wait for catch-up**: the subscription's received position must reach the publisher's current WAL position.
3. **Advance sequences** on the new server, for example `SELECT setval(...)` for each sequence to its value on the old primary, plus a safety margin.
4. **Repoint the application** (DNS, connection-pooler config or service endpoint) to the new server.
5. **Drop the subscription** on the new server, then resume writes.

## Rollback

The advantage of this method is that the old primary is untouched. Before resuming writes on the new server, decide what rollback means:

- **Simple:** if something breaks in the first minutes, point back to the old server and accept losing writes made on the new one.
- **Safer:** set up *reverse* logical replication from new to old right after cutover, so the old server stays a usable fallback for a while. It has the same restrictions, mirrored.

## When pg_upgrade is the better choice

Logical replication takes more work, and a long initial copy for a multi-terabyte database. If a few minutes of downtime is acceptable, `pg_upgrade --link` is simpler and well proven. A note for later upgrades: since Postgres 17, `pg_upgrade` also migrates logical replication slots and subscriptions, so clusters that already *use* logical replication can be upgraded in place without rebuilding it. That only applies when the old cluster is 17.0 or later.

## Checklist

- [ ] Every replicated table has a primary key or a deliberate replica identity
- [ ] No large objects, or a plan to move them
- [ ] Schema frozen; schema copied and diffed
- [ ] Extensions and roles present on the new server
- [ ] Lag monitored; WAL retention on the old primary has disk headroom
- [ ] Sequences advanced in the cutover script
- [ ] `ANALYZE` run and important queries checked on the new version
- [ ] Cutover and rollback rehearsed on a staging copy

## In short

Logical replication lets you build the new Postgres major version next to the old one and switch over with seconds of downtime. It replicates data but not schema, sequences or large objects, so copy the schema, freeze DDL, give every table a replica identity and fix sequences at cutover. Rehearse it, keep the old server as a fallback, and use pg_upgrade instead when a short outage is fine.
