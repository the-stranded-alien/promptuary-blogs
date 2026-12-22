---
title: "CRDTs for local-first apps: how concurrent edits merge without a central server"
dek: "Offline editing, multi-device sync and real-time collaboration all hit the same problem: two copies of the data change independently and must be merged. Conflict-free replicated data types solve it with data structures whose merges always converge. This post explains state-based and operation-based CRDTs, how sets, counters and text merge, and the practical costs of building on them."
date: 2026-06-29
topic: engineering
tags: [crdt, local-first, sync, distributed-systems, collaboration]
takeaways:
  - "A CRDT can be updated on any replica without coordination, and replicas that have seen the same updates deterministically reach the same state; no server needs to arbitrate."
  - "State-based CRDTs merge whole states with a join (least upper bound) over a semilattice; operation-based CRDTs broadcast operations, often requiring causal delivery. Semantics such as add-wins or last-writer-wins are design choices."
  - "Libraries like Automerge merge most concurrent edits automatically and pick a deterministic winner when two users set the same property, keeping the losing value available; budget for history growth and schema evolution."
sources:
  - title: "Local-first software: You own your data, in spite of the cloud"
    publisher: Ink & Switch (Kleppmann et al., 2019)
    url: https://www.inkandswitch.com/essay/local-first/
  - title: "Conflict-free Replicated Data Types (CRDTs)"
    publisher: arXiv (Preguiça, Baquero, Shapiro, 2018)
    url: https://arxiv.org/abs/1805.06358
  - title: "Conflicts"
    publisher: Automerge documentation
    url: https://automerge.org/docs/reference/documents/conflicts/
further:
  - title: "About CRDTs"
    publisher: crdt.tech
    url: https://crdt.tech/
---

A note-taking app that works on a plane, a task list shared between a phone and a laptop, a document two people edit at once: all of them keep **multiple copies** of the same data that change independently and must later agree. The usual answer is a central server that owns the truth and rejects or overwrites conflicting writes. That breaks offline, adds latency to every keystroke, and makes the server the single point of failure for the user's own data.

**Conflict-free replicated data types (CRDTs)** take a different approach: design the data structure so that **any two replicas can always be merged**, in any order, and end up identical.

## What makes a data type a CRDT

Preguiça, Baquero and Shapiro's overview defines a CRDT as a replicated abstract data type with two properties:

1. **Any replica can be updated without coordinating** with the others. No locks, no round-trip to a server.
2. Replicas that have **received the same set of updates** reach the **same state, deterministically**, by mathematically sound merge rules.

That's what lets local-first apps edit locally, instantly, and sync whenever a connection exists, through a server, peer to peer, or even by file transfer.

## Two families: state-based and operation-based

**State-based CRDTs** sync by sending their **entire state** (or a delta) to a peer, which **merges** it with its own. Convergence is guaranteed if, as the overview summarizes from Shapiro et al.:

- states are partially ordered, forming a **join semilattice**,
- every update only moves the state **upward** (an "inflation"),
- merge computes the **join**, the least upper bound of the two states.

Because a join doesn't care about order or repetition, states can be exchanged any number of times, in any order, over any connected sync graph, and everyone converges.

**Operation-based CRDTs** sync by broadcasting **operations** (add this item, insert this character). Each replica applies operations as they arrive. They send less data, but rely on the delivery layer: every operation must reach every replica, and many designs need **causal delivery**, so an operation isn't applied before the operations it depends on.

## How common types merge

- **Counters:** increments and decrements commute, so the value is simply the number of increments minus the number of decrements, wherever and in whatever order they happened.
- **Sets** need a rule for concurrent add and remove of the same element. In the **add-wins** set (also called an observed-remove set or OR-set), the add wins, so the element stays. Other designs choose remove-wins. The choice is semantics, not correctness.
- **Registers** (a single value) commonly use **last-writer-wins**: concurrent writes are ordered by timestamp (often hybrid logical clocks) and the latest wins. Simple, but the "losing" write is silently discarded.
- **Sequences and text** give each inserted element a unique identity and position, so concurrent inserts at the same spot are ordered the same way everywhere, and deletes don't shift other people's positions.

## What a library gives you: Automerge as an example

Most applications use a library rather than hand-built CRDTs. **Automerge** provides JSON-like documents made of maps, lists, text and counters. Its documentation describes how merges behave:

- Concurrent insertions and deletions in lists and text are **all preserved**. If two users insert at the same position, the inserted items are placed in the **same order on every node**.
- The one case with no well-defined automatic answer is when two users **concurrently set the same property** (or the same list index). Automerge picks a winner that's "arbitrary, but deterministic and equal" across replicas, and **keeps the other values** in a conflicts object (`Automerge.getConflicts(doc, "x")`), so your app can show or resolve them.

That's the general shape of CRDT behaviour: merges never fail, structure-level conflicts resolve automatically, and genuine semantic conflicts become visible data rather than lost writes.

## Why local-first builds on CRDTs

The Ink & Switch essay *Local-first software* (Kleppmann and colleagues, 2019) set out seven ideals: no spinners, multi-device, offline, collaboration, longevity, privacy and security, and user control. It argued CRDTs are the foundation that makes them achievable together: the local copy is primary, and servers become optional relays and backups rather than the authority. Sync can happen over "any communication channel".

## The costs

The same essay is candid about the hard parts, and they're still the ones to plan for:

- **History growth.** CRDTs keep metadata (and often full history) so they can merge with any replica, including one that reconnects after months offline. Documents grow, and truncating history safely is hard. Budget for storage, compaction and load time.
- **Networking isn't solved by the CRDT.** It defines how to merge, not how data travels. You still need sync servers or peer discovery, authentication and access control.
- **Schema evolution.** Without a central server enforcing one schema, different app versions must read and write the same documents safely. Version your document shapes and write migrations that are themselves mergeable.
- **Semantics still need product decisions.** Should a deleted task reappear if someone edited it concurrently? Add-wins says yes. CRDTs make the rule consistent, not automatically right for your users.
- **Authorization.** If every replica can apply any change, "who may change what" has to be enforced at sync points or with cryptographic signatures.

## When to use them

- **Good fit:** collaborative documents, notes, task lists, design tools, offline-capable mobile apps, multi-device personal data.
- **Poor fit:** data with hard global invariants (unique usernames, inventory that can't be oversold), which usually need coordination. Some invariants can be partly handled without it: the overview describes a **bounded counter** that never goes negative by giving each replica a share of the allowed decrements, so coordination is only needed once a replica's share runs out.

## In short

CRDTs let every replica accept updates locally and still converge deterministically when they sync. State-based designs merge states with a semilattice join, and operation-based designs broadcast operations, usually with causal delivery. Counters, sets, registers and text each come with merge semantics such as add-wins or last-writer-wins. Libraries like Automerge make this practical, merging structure automatically and surfacing same-property conflicts. They're the backbone of local-first software, at the cost of growing history, your own networking and auth, and careful schema evolution.
