---
title: "The transactional outbox: publishing events reliably without dual writes"
dek: "Saving an order and publishing an OrderPlaced event looks like two lines of code, and it's one of the most common sources of lost or phantom events in distributed systems. The outbox pattern makes both happen in one database transaction and relays the event afterwards. This post explains the dual-write problem, the outbox, polling versus log tailing with Debezium, and the idempotent consumers it requires."
date: 2026-05-25
topic: engineering
tags: [distributed-systems, events, kafka, databases, microservices]
takeaways:
  - "Writing to a database and publishing to a broker are two operations that can't commit atomically; either can fail after the other, producing lost or phantom events."
  - "The outbox inserts the event into a table in the same transaction as the business change; a relay (a polling publisher or change data capture like Debezium) publishes it after commit, so events are sent if and only if the transaction commits."
  - "Relays deliver at least once, so consumers must be idempotent (track processed event IDs); key messages by aggregate ID to keep per-entity order."
sources:
  - title: "Pattern: Transactional outbox"
    publisher: microservices.io (Chris Richardson)
    url: https://microservices.io/patterns/data/transactional-outbox.html
  - title: "Outbox Event Router"
    publisher: Debezium documentation
    url: https://debezium.io/documentation/reference/stable/transformations/outbox-event-router.html
  - title: "Logical Decoding"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/logicaldecoding.html
further:
  - title: "Reliable Microservices Data Exchange With the Outbox Pattern"
    publisher: Debezium blog
    url: https://debezium.io/blog/2019/02/19/reliable-microservices-data-exchange-with-the-outbox-pattern/
---

Here's code from countless services:

```python
def place_order(cart):
    with db.transaction():
        order = orders.insert(cart)
    broker.publish("orders", OrderPlaced(order.id, order.total))
    return order
```

It works almost always. Then one day the process is killed between the commit and the publish, and the order exists but nobody hears about it: no confirmation email, no inventory reservation, no invoice. Move the publish *inside* the transaction and you get the opposite failure: the event is published, then the transaction rolls back, and downstream services act on an order that doesn't exist.

This is the **dual-write problem**: two systems, a database and a message broker, can't be updated atomically without a distributed transaction. And two-phase commit across a database and a broker is usually unavailable or undesirable, since it couples the service to both and blocks when either is unhealthy.

## The outbox pattern

The fix is to turn two writes into one. Put the event **in the database**, in the same transaction as the business change, and publish it from there afterwards:

```sql
BEGIN;
INSERT INTO orders (id, customer_id, total) VALUES ($1, $2, $3);
INSERT INTO outbox (id, aggregatetype, aggregateid, type, payload)
VALUES (gen_random_uuid(), 'order', $1, 'OrderPlaced', $4::jsonb);
COMMIT;
```

A separate **message relay** reads the outbox and publishes each event to the broker. As microservices.io puts it, messages are then "guaranteed to be sent if and only if the database transaction commits." If the transaction rolls back, the event never existed. If the relay crashes, the event is still in the table and will be published when it recovers.

## Two ways to build the relay

### Polling publisher

A background worker repeatedly selects unpublished rows, publishes them and marks them sent:

```sql
SELECT id, aggregatetype, aggregateid, type, payload
FROM outbox
WHERE published_at IS NULL
ORDER BY created_at
LIMIT 100
FOR UPDATE SKIP LOCKED;
```

It's simple and works on any database. The downsides: polling adds latency (up to the poll interval) and load, ordering across concurrent workers needs care, and the table needs cleanup.

### Transaction log tailing (change data capture)

Instead of polling, read the database's **change log**. In Postgres, **logical decoding** streams committed changes from the write-ahead log. **Debezium** is the widely used CDC platform built on it (and on equivalents for MySQL, SQL Server and others). It reads inserts into the outbox table and publishes them to Kafka.

Debezium's **Outbox Event Router** transformation expects an outbox table with:

- **`id`**: a unique event ID, passed along as a header, useful for deduplication,
- **`aggregatetype`**: decides the topic (by default `outbox.event.<aggregatetype>`, so `order` events go to `outbox.event.order`),
- **`aggregateid`**: becomes the **Kafka message key**, keeping events for one entity in order within a partition,
- **`type`** and **`payload`**: the event type and body, where the payload becomes the message value.

Outbox rows are meant to be **inserted, not updated**: by default an `UPDATE` produces a warning, and `DELETE`s are filtered out. That allows a neat trick: insert the event and delete it again later (even in the same transaction), and the change log still carries the insert while the table stays small.

CDC gives low latency and no polling load, and publishes in commit order. The cost is running a CDC pipeline (connectors, offsets, a replication slot whose retained WAL you must monitor), which is a real operational commitment.

## The consumer side: idempotency is required

Both relays deliver **at least once**. If the relay publishes and then crashes before recording its progress, the event is published again after restart. microservices.io is explicit that consumers must be idempotent, for example by tracking the IDs of messages they've processed.

```sql
-- In the consumer's database, in the same transaction as the side effect
INSERT INTO processed_events (event_id) VALUES ($1)
ON CONFLICT (event_id) DO NOTHING
RETURNING event_id;
-- If no row is returned, this event was already handled: skip it.
```

Doing the dedupe insert and the business change in **one transaction** is the consumer-side mirror of the outbox, sometimes called an **inbox**. Together they give effectively-once processing on top of at-least-once delivery.

## Ordering

- Events for **one aggregate** (one order) should be processed in order. Key messages by `aggregateid`, so they land in one partition.
- Events **across** aggregates generally can't be totally ordered at scale, so design consumers not to need that.
- Consumers should tolerate an occasional **out-of-order or duplicate** event anyway, for example by ignoring an event older than the version they've already applied.

## Practical details

- **Schema the payload** (JSON Schema, Avro or Protobuf) and version it. The outbox is a public contract.
- **Keep payloads self-contained** enough that consumers don't need to call back to the producer.
- **Clean up.** With polling, delete or archive published rows regularly. With CDC, delete after insert or partition the table by time.
- **Monitor lag**: the age of the oldest unpublished event (polling) or replication slot lag (CDC). An unmonitored slot can retain WAL until the disk fills.
- **Don't publish directly** "just this once". Every event should go through the outbox, or you're back to dual writes.

## In short

You can't atomically write to a database and a broker, so don't try. Write the event to an outbox table in the same transaction as the business change, and let a relay (a polling publisher or CDC with Debezium) publish it after commit. Events are then sent if and only if the transaction commits, but at least once, so consumers must deduplicate by event ID in the same transaction as their side effects, and per-entity order comes from keying messages by aggregate ID.
