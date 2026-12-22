---
title: "Raft, explained for the engineers who run it: elections, log replication and quorums"
dek: "etcd, and through it every Kubernetes cluster, plus many databases and coordination services, keep their state consistent with Raft. You don't need to implement it to benefit from understanding it: it explains why clusters have three or five nodes, why slow disks cause leader elections, and what 'linearizable read' costs. This post walks through Raft from the original paper and etcd's operational guidance."
date: 2026-07-29
topic: engineering
tags: [distributed-systems, consensus, raft, etcd, reliability]
takeaways:
  - "Raft keeps a replicated log consistent: one leader per term, elected by majority vote with randomized timeouts; an entry is committed once the leader has stored it on a majority of servers."
  - "Safety never depends on timing: a candidate only wins if its log is at least as up-to-date as a majority's, so committed entries survive leader changes. Timing affects only availability (broadcastTime ≪ electionTimeout ≪ MTBF)."
  - "Operationally: use odd cluster sizes (3 or 5; etcd advises at most 7), give members fast disks because fsync latency is leader liveness, and know that linearizable reads require the leader to confirm it still leads."
sources:
  - title: "In Search of an Understandable Consensus Algorithm (Extended Version)"
    publisher: Ongaro and Ousterhout, USENIX ATC 2014
    url: https://raft.github.io/raft.pdf
  - title: "The Raft Consensus Algorithm"
    publisher: raft.github.io
    url: https://raft.github.io/
  - title: "etcd FAQ"
    publisher: etcd documentation
    url: https://etcd.io/docs/v3.6/faq/
further:
  - title: "Kubernetes components"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/concepts/overview/components/
---

Many systems need a small amount of state that **must not diverge**: which node is the primary, what the cluster's configuration is, who holds a lock. Kubernetes keeps all of its API server data in etcd, which its docs describe as a consistent and highly available key-value store. Keeping that state on one machine makes it a single point of failure. Keeping it on several requires them to **agree**, even when machines crash and networks drop or delay messages. That's the consensus problem, and **Raft** is the algorithm most modern systems use to solve it.

Diego Ongaro and John Ousterhout designed Raft (USENIX ATC 2014) to be equivalent to Multi-Paxos in result and efficiency, but **understandable**. It splits consensus into leader election, log replication and safety.

## The model: a replicated log

Every server holds a **log** of commands and a **state machine** (for example a key-value store). If every server applies the same commands in the same order, every state machine ends in the same state. Raft's job is to keep the logs identical.

Servers are in one of three roles: **follower**, **candidate** or **leader**. Time is divided into **terms**, numbered consecutively, each starting with an election. Terms act as a logical clock: any message with a higher term makes the receiver update its term and step down to follower.

## Leader election

Followers expect regular **heartbeats** from the leader (AppendEntries RPCs, possibly empty). If a follower hears nothing for its **election timeout**, it assumes the leader is gone:

1. It increments its term, becomes a **candidate**, votes for itself and sends RequestVote to everyone.
2. Each server grants **at most one vote per term**, and only to a candidate whose log is **at least as up-to-date** as its own (compared by the last entry's term, then by index).
3. A candidate with votes from a **majority** becomes leader and starts sending heartbeats.

Two candidates splitting the vote could repeat forever. Raft prevents this with **randomized election timeouts**: the paper uses a range like 150–300 ms, so usually one server times out first, wins, and sends heartbeats before anyone else starts an election.

The first safety property follows from majority voting: **Election Safety**. At most one leader can be elected in a given term, because two majorities always overlap.

## Log replication

Clients send commands to the leader. The leader:

1. Appends the command to its own log.
2. Sends AppendEntries to followers with the new entries, plus the **index and term of the entry just before them**.
3. A follower rejects the append if its log doesn't contain that previous entry. The leader then backs up and resends earlier entries until the logs match, overwriting any conflicting uncommitted entries on the follower.
4. Once the entry is stored on a **majority** of servers, it's **committed**. The leader applies it to its state machine, replies to the client, and tells followers the new commit index in later messages.

That consistency check gives the **Log Matching** property: if two logs have an entry with the same index and term, they're identical up to that point.

## Why committed data survives leader changes

The subtle part is making sure a new leader never loses a committed entry. Raft's answer is the voting restriction: a candidate needs a majority of votes, each voter only votes for logs at least as up-to-date as its own, and every committed entry is on a majority. Those two majorities overlap, so **any electable candidate already has every committed entry**. That's **Leader Completeness**.

One more rule closes a corner case: a leader only commits entries **from its own term** by counting replicas. Older entries become committed indirectly, when a current-term entry after them commits. Many leaders therefore commit a **no-op entry** at the start of their term.

The paper summarizes the guarantees as five properties that are always true: Election Safety, Leader Append-Only, Log Matching, Leader Completeness and **State Machine Safety** (no two servers ever apply different commands at the same index).

## Timing affects availability, never safety

Raft's correctness doesn't depend on clocks or message delays. Slow networks or skewed clocks can at worst stop progress. To elect and keep a stable leader, the paper gives a timing requirement:

> broadcastTime ≪ electionTimeout ≪ MTBF

Sending a round of RPCs (including persisting to disk) must be much faster than the election timeout, which must be much shorter than the time between server failures.

## What this means when you run it

**Cluster size.** A cluster of *n* tolerates the failure of a minority: 3 nodes survive 1 failure, 5 survive 2. etcd's FAQ explains why sizes are **odd**: going from 3 to 4 raises the quorum from 2 to 3 without tolerating any more failures, and adds one more machine that can fail. etcd suggests a cluster **probably shouldn't exceed seven** members, and that five (tolerating two failures) is enough in most cases. More members also slow writes, since each commit waits for a majority.

**Disks are part of liveness.** Every entry must be **persisted** before it's acknowledged. etcd's FAQ describes leaders losing leadership during **disk latency spikes** as intentional: a leader that can't fsync can't commit, so it's effectively down even while it still sends heartbeats. Give etcd members fast, dedicated disks and watch fsync and commit latency.

**Reads have a cost.** Serving reads from the leader's memory risks stale data if a newer leader has been elected without it knowing. The paper's approach for **linearizable reads**: the leader must have committed an entry in its term, and must confirm it's still leader by exchanging heartbeats with a majority before answering. Leader leases are faster but rely on bounded clock skew. Systems often offer a cheaper "serializable" or stale-read mode as an explicit opt-in.

**Membership changes need care.** Raft changes membership in a way that never lets two disjoint majorities exist (the paper uses joint consensus). etcd also advises against adding a member to a cluster that can't tolerate another failure, since a misconfigured new member can permanently lose quorum.

**Losing quorum stops writes.** If a majority is unreachable, the minority side won't elect a leader or accept writes. That's the point: it chooses consistency over availability during partitions. Spread members across failure domains so a single zone outage leaves a majority.

**Logs need compaction.** Logs grow forever without **snapshots**. Raft snapshots the state machine, discards the log prefix, and sends snapshots to followers that fall too far behind. In etcd, compaction and defragmentation are routine maintenance.

## In short

Raft keeps a replicated log consistent with a single leader per term, elected by majority vote with randomized timeouts. Entries commit once a majority stores them, and the up-to-date-log voting rule guarantees every new leader has every committed entry. Safety never depends on timing: timing only decides whether progress happens. When you run Raft-based systems like etcd, use 3 or 5 members across failure domains, give them fast disks, understand what linearizable reads cost, and treat lost quorum as "writes stop", by design.
