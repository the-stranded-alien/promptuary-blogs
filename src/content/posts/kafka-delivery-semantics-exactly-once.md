---
title: "Kafka delivery semantics in practice: acks, idempotent producers, transactions and what 'exactly once' really covers"
dek: "At-most-once, at-least-once and exactly-once aren't properties of a broker alone. They come from producer settings, replication settings and, above all, when consumers save their position relative to their side effects. This post walks through Kafka's own design documentation: when a message is committed, how idempotent producers and transactions work, and how to get effectively-once results when writing to systems outside Kafka."
date: 2026-08-03
topic: engineering
tags: [kafka, streaming, distributed-systems, reliability, messaging]
takeaways:
  - "Durability comes from acks=all plus a topic min.insync.replicas above 1 and unclean leader election off; a committed message survives as long as one in-sync replica does."
  - "Idempotent producers (default when settings allow) deduplicate retries using producer IDs and sequence numbers; transactions write to several partitions plus the consumer's offsets atomically, read by consumers with isolation.level=read_committed."
  - "Consumer semantics depend on ordering: save the position before processing and you get at-most-once; process first and you get at-least-once. Exactly-once into external systems needs idempotent writes or storing offsets with the output."
sources:
  - title: "Kafka design: message delivery semantics, replication and transactions"
    publisher: Apache Kafka 4.0 documentation
    url: https://kafka.apache.org/40/design/design/
  - title: "Producer configs (enable.idempotence, acks)"
    publisher: Apache Kafka 4.0 documentation
    url: https://kafka.apache.org/40/configuration/producer-configs/
  - title: "Exactly-once semantics are possible: here's how Apache Kafka does it"
    publisher: Confluent blog (Narkhede and Wang)
    url: https://www.confluent.io/blog/exactly-once-semantics-are-possible-heres-how-apache-kafka-does-it/
---

"Does Kafka give us exactly-once?" is one of the most common questions in event-driven design, and Kafka's own documentation answers it carefully. It warns that many systems claim exactly-once delivery, but that it's important to read the fine print: such claims often don't hold when producers or consumers fail, when there are multiple consumers, or when data written to disk can be lost.

Delivery guarantees split into two separate problems: **durability when publishing** and **guarantees when consuming**. Here's how each works, using the Kafka 4.0 design docs.

## The three semantics

- **At most once:** messages may be lost but are never redelivered.
- **At least once:** messages are never lost but may be redelivered.
- **Exactly once:** each message is processed once and only once.

Kafka gives you **at-least-once by default**, lets you choose at-most-once, and provides primitives for exactly-once, with clear limits.

## Publishing: when is a message safe?

A message is **committed** once it's replicated to the partition's **in-sync replicas (ISR)**. Kafka's guarantee: a committed message won't be lost as long as at least one in-sync replica remains alive.

The producer's **`acks`** setting decides when it hears "success":

- `acks=0`: don't wait at all. Fastest, and messages can be lost.
- `acks=1`: wait for the partition leader only. Lost if the leader dies before followers copy the message.
- `acks=all`: wait for **all current in-sync replicas**.

There's a subtlety the docs spell out: `acks=all` means all **current** ISR members, not all assigned replicas. With two replicas and one down, the ISR is a single broker, and `acks=all` writes succeed with one copy, which is lost if that broker then fails. Two topic settings trade availability for durability:

- **`min.insync.replicas`**: the partition only accepts `acks=all` writes while the ISR has at least this many members. A common setup is replication factor 3 with min ISR 2.
- **Unclean leader election disabled** (`unclean.leader.election.enable=false`, the default since 0.11): if every in-sync replica is gone, the partition stays **unavailable** rather than electing an out-of-date replica and silently losing committed messages.

## Retries without duplicates: the idempotent producer

A producer that times out and retries can write the same message twice: at-least-once. Since 0.11, Kafka supports an **idempotent producer**: the broker assigns each producer an ID, and the producer sends a **sequence number** with every message, so the broker can drop duplicates from retries.

In current versions, `enable.idempotence` **defaults to true** unless conflicting settings are present. It requires `acks=all`, `retries > 0`, and `max.in.flight.requests.per.connection ≤ 5`, with ordering preserved. If you set something conflicting without explicitly enabling idempotence, it's **silently disabled**. If you explicitly enable it alongside conflicting settings, the producer throws a configuration error. Enable it explicitly, so a stray `acks=1` fails loudly instead of quietly turning idempotence off.

Idempotence protects **one producer session writing to a partition**. It doesn't deduplicate when your application sends the same business event twice, for example after a crash and restart. That needs transactions, or business-level idempotency keys.

## Consuming: where you save the position decides the semantics

Each partition is consumed by **exactly one consumer in a group** at a time, so the consumer's progress is just an **offset**. The guarantee you get depends on when you save it relative to processing:

- **Save the offset, then process.** A crash after saving but before processing skips those messages: **at-most-once**.
- **Process, then save the offset.** A crash after processing but before saving reprocesses them: **at-least-once**.

Auto-commit commits offsets on a timer, independent of your processing, so you don't control which of these you get. For anything that matters, disable it and commit **after** processing.

The docs point out that at-least-once is often good enough when updates are **idempotent**: if messages carry a primary key, processing one twice just overwrites a record with the same value.

## Exactly-once within Kafka: transactions

For **consume → process → produce** pipelines that read from and write to Kafka (the Kafka Streams model), Kafka offers **transactions**:

- The producer writes output records to multiple partitions **and** the consumer's offsets (stored in an internal topic) **atomically**: all or nothing.
- If the transaction aborts, the outputs are invisible to `read_committed` consumers and the offsets roll back. The consumer has to refetch its committed offset, since it doesn't rewind automatically.
- Downstream consumers must use **`isolation.level=read_committed`**. With the default `read_uncommitted`, they see records from aborted and still-open transactions.

The docs list the setup for doing this with plain clients:

- Consumer: `isolation.level=read_committed`, `enable.auto.commit=false`.
- Producer: a stable **`transactional.id`**, so a restarted instance fences off its zombie predecessor.
- One producer per consumer instance, to handle rebalances cleanly.

Or use **Kafka Streams** with exactly-once processing enabled, which the docs describe as the simplest route.

## Exactly-once into external systems

Transactions cover Kafka-to-Kafka. When the side effect is a database write, an email or an API call, Kafka can't make it atomic with the offset commit. The docs suggest avoiding two-phase commit with one of these:

1. **Store offsets with the output.** Write the processed result and the consumed offset in the **same database transaction**, and on startup seek to the offset stored there. Either both happened or neither did.
2. **Make the side effect idempotent.** Use upserts keyed by a business ID, a processed-events table with a unique constraint, or idempotency keys on downstream API calls. Then at-least-once delivery gives exactly-once *effects*.

For external effects that can't be made idempotent, such as sending an email, the honest answer is **at-least-once with deduplication**, plus accepting a small window of risk.

## A checklist

**Producers**
- [ ] `acks=all` and idempotence explicitly enabled
- [ ] Keys chosen so events that must stay ordered share a partition

**Topics**
- [ ] Replication factor 3, `min.insync.replicas=2`, unclean leader election off

**Consumers**
- [ ] Auto-commit off, and commit after processing
- [ ] Idempotent handlers, or offsets stored transactionally with the output
- [ ] `read_committed` when consuming transactional topics

**Pipelines**
- [ ] Kafka-to-Kafka: transactions or Kafka Streams exactly-once
- [ ] External sinks: idempotent writes or co-stored offsets

## In short

Kafka's guarantees are built from parts. Durability comes from `acks=all`, `min.insync.replicas` and no unclean elections. Idempotent producers stop retry duplicates. Transactions atomically write outputs and consumer offsets across partitions, read with `read_committed`. Consumer semantics depend on whether you save offsets before or after processing. And exactly-once into the outside world comes from idempotent side effects or storing offsets with your output, not from the broker alone.
