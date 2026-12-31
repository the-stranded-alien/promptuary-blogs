---
title: "Ordering events across machines: Lamport clocks, hybrid logical clocks and TrueTime"
dek: "Wall clocks disagree, and logical clocks drift away from real time. This post walks through the three designs that databases actually use to order events (Lamport, hybrid logical clocks, TrueTime with commit wait), with a runnable HLC and the operational limits that decide which one you can afford."
date: 2026-12-31
topic: engineering
tags: [distributed-systems, clocks, hybrid-logical-clocks, spanner, cockroachdb, time-sync]
takeaways:
  - "A Lamport clock orders causally related events but says nothing about wall time; a hybrid logical clock (HLC) keeps the same guarantee while staying within a bounded distance of the physical clock, in a single 64-bit-sized value."
  - "TrueTime and ClockBound-style APIs return an interval [earliest, latest] instead of a point. Spanner turns that interval into external consistency by waiting out the uncertainty before a commit becomes visible; HLC-based systems like CockroachDB instead pay with read restarts and a configured maximum clock offset."
  - "The choice is operational: the uncertainty you can bound (about 4 ms on average in Google's datacenters, 100-250 ms with plain NTP per Cockroach Labs) sets your commit latency or your restart rate, and exceeding the configured bound is a correctness event, not just a slowdown."
sources:
  - title: "Time, Clocks, and the Ordering of Events in a Distributed System"
    publisher: Leslie Lamport, Communications of the ACM, July 1978
    url: https://lamport.azurewebsites.net/pubs/time-clocks.pdf
  - title: "Logical Physical Clocks and Consistent Snapshots in Globally Distributed Databases"
    publisher: Kulkarni, Demirbas, Madeppa, Avva, Leone (Michigan State University, University at Buffalo)
    url: https://cse.buffalo.edu/tech-reports/2014-04.pdf
  - title: "Spanner: Google's Globally-Distributed Database"
    publisher: Corbett et al., OSDI 2012
    url: https://research.google.com/archive/spanner-osdi2012.pdf
  - title: "TrueTime and external consistency"
    publisher: Google Cloud documentation
    url: https://docs.cloud.google.com/spanner/docs/true-time-external-consistency
  - title: "Living without atomic clocks: Where CockroachDB and Spanner diverge"
    publisher: Cockroach Labs
    url: https://www.cockroachlabs.com/blog/living-without-atomic-clocks/
  - title: "Transaction Layer"
    publisher: CockroachDB documentation
    url: https://docs.cockroachlabs.com/docs/stable/architecture/transaction-layer
  - title: "cockroach start"
    publisher: CockroachDB documentation
    url: https://docs.cockroachlabs.com/docs/stable/cockroach-start
  - title: "Set the time reference on your EC2 instance to use the local Amazon Time Sync Service"
    publisher: Amazon EC2 User Guide
    url: https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configure-ec2-ntp.html
  - title: "aws/clock-bound"
    publisher: Amazon Web Services (GitHub)
    url: https://github.com/aws/clock-bound
further:
  - title: "Jepsen: CockroachDB beta-20160829"
    publisher: Jepsen
    url: https://jepsen.io/analyses/cockroachdb-beta-20160829
---

Two writes land on two machines a few milliseconds apart. Which one happened first? If you answer with each machine's wall clock, you are trusting two quartz oscillators that were last corrected by a network protocol with its own error. Every system that has to answer "what is the latest value" or "what did the database look like at 14:03:07" has to decide what it will believe about time. This post covers the three answers in common use, what each costs, and how to tell which one your database made.

## Why wall clocks are not enough

Last-write-wins by timestamp, MVCC versions, "read as of" queries and lease expiry all assume that timestamps from different machines compare meaningfully. They do only as far as clocks are synchronized. Cockroach Labs puts plain NTP at somewhere between 100 ms and 250 ms of error, against about 7 ms for Google's TrueTime ([Cockroach Labs](https://www.cockroachlabs.com/blog/living-without-atomic-clocks/)). The HLC paper makes the same point: NTP can occasionally be off by 100 ms or more. In 100 ms a lot of causally dependent operations can happen, and a node whose clock is behind will stamp a *later* event with an *earlier* time.

The alternative is to stop using time and track causality directly.

## Lamport clocks: causality without time

Lamport's 1978 paper defines the *happened-before* relation and a clock condition: if event a happened before b, then C(a) < C(b). Two implementation rules are enough:

- **IR1.** Each process increments its counter between any two successive events.
- **IR2.** Every message carries the sender's counter. On receipt, the receiver sets its counter to at least its current value and greater than the message's timestamp.

Ties between concurrent events can be broken by any fixed ordering of processes, which gives a total order that every node agrees on.

The limit is in the paper itself: the condition holds in one direction only. If C(a) < C(b) you cannot conclude that a caused b, and the counter has no relation to real time. You cannot ask a Lamport-timestamped store for "everything before 14:03", and an event on a node that has never talked to another is not ordered against it in any meaningful way. For databases that want snapshot reads at a wall-clock instant, that is disqualifying.

## Hybrid logical clocks: causality plus a leash on real time

The HLC paper (Kulkarni et al.) asks for a timestamp that satisfies Lamport's condition, is bounded in size, and always stays close to physical time. It builds the idea in two steps.

The naive version is a Lamport clock whose update also takes the maximum with physical time: `l = max(l + 1, pt)` on send or local events and `l = max(l + 1, l_m + 1, pt)` on receive. This breaks the fourth requirement. The paper shows a message loop among nodes in which `l - pt` grows without bound, because `l` is doing two jobs (tracking the largest physical time seen and counting events) and there is nowhere to reset it.

The fix splits the value into a pair `(l, c)`:

- `l` is the largest physical time this node has seen, from its own clock or from any message.
- `c` is a small counter that only breaks ties between events sharing the same `l`.

The update rules (Figure 5 of the paper) are:

```text
send or local event:
  l' = l
  l  = max(l', pt)
  c  = (l == l') ? c + 1 : 0

receive message (l_m, c_m):
  l' = l
  l  = max(l', l_m, pt)
  if      l == l' == l_m:  c = max(c, c_m) + 1
  else if l == l':         c = c + 1
  else if l == l_m:        c = c_m + 1
  else:                    c = 0
```

Whenever the physical clock moves ahead of everything seen, `l` jumps to it and `c` resets to zero. That reset is what keeps the pair bounded. The paper proves that `l` never exceeds the physical time of some event that happened before it, so `l - pt` stays within the clock synchronization error, and `c` is bounded by the number of events sharing the same `l`. In their experiments on AWS (4 and 16 nodes all sending to each other, with the NTP offset at the nodes between 1.5 and 16 ms), `c` stayed in single digits: the largest value in their tables is 7, and 67 to 84 percent of events had `c = 0`.

Two practical properties follow. The pair compares lexicographically, so it sorts like a timestamp, and the paper notes it fits the 64-bit NTP timestamp format, so it can replace a physical timestamp column. And HLC only *reads* the physical clock; it never adjusts it, so it runs on top of NTP without interfering.

### A runnable implementation

This is a direct transcription of Figure 5, plus the guard the paper recommends: refuse a message whose `l` is further ahead of the local clock than a configured bound, instead of letting one broken node drag every clock forward. I ran it in a scratch directory with Python 3.

```python
import time, threading

class HLC:
    def __init__(self, now_ms=lambda: int(time.time() * 1000), max_drift_ms=500):
        self.pt, self.l, self.c = now_ms, 0, 0
        self.max_drift = max_drift_ms
        self.lock = threading.Lock()

    def send(self):  # also used for local events
        with self.lock:
            l0 = self.l
            self.l = max(l0, self.pt())
            self.c = self.c + 1 if self.l == l0 else 0
            return (self.l, self.c)

    def recv(self, lm, cm):
        with self.lock:
            now = self.pt()
            if lm - now > self.max_drift:
                raise ValueError(f"remote clock {lm - now} ms ahead; rejecting")
            l0 = self.l
            self.l = max(l0, lm, now)
            if self.l == l0 == lm: self.c = max(self.c, cm) + 1
            elif self.l == l0:     self.c += 1
            elif self.l == lm:     self.c = cm + 1
            else:                  self.c = 0
            return (self.l, self.c)
```

With node A's clock 40 ms ahead of node B's (B frozen to show the counter), the exchange A→B→A gives:

```text
A send   (1000040, 0)
B recv   (1000040, 1)   # B's wall clock says 1000000, but its HLC moved to A's time
B send   (1000040, 2)
A recv   (1000040, 3)
B later  (1000100, 0)   # B's physical clock passes l: c resets
```

Every timestamp is larger than the one before it in causal order, even though B's wall clock was 40 ms behind. To store it in one integer you can pack the pair, for example 48 bits of milliseconds and 16 bits of counter; that layout is my choice for the example, not something the paper prescribes. A message stamped more than 500 ms ahead of the local clock (the `max_drift_ms` default) raises instead of being absorbed.

## TrueTime: put an interval on the clock

HLC keeps the *order* right under any skew but does not tell you how far apart two timestamps really are. Spanner takes the other route: make the uncertainty explicit and small.

TrueTime's `TT.now()` returns an interval `[earliest, latest]` that is guaranteed to contain the absolute time of the call. `TT.after(t)` is true if t has definitely passed. Time comes from GPS receivers and atomic clocks in each datacenter; each machine's daemon polls several masters and advertises a slowly growing uncertainty between polls. In Google's production environment the paper reports that ε sawtooths from about 1 to 7 ms over each 30-second poll interval, so ε is about 4 ms most of the time, with a conservative applied drift rate of 200 µs/s.

Spanner uses the interval in two rules for a read-write transaction:

1. **Start.** The coordinator assigns a commit timestamp `s` no less than `TT.now().latest`.
2. **Commit wait.** Clients cannot see the data until `TT.after(s)` is true.

Commit wait guarantees `s` is earlier than the true time at which the transaction committed, so any transaction that *starts* after this one finished receives a larger timestamp. The paper proves this chain step by step. That is external consistency: timestamp order matches real-time order. The cost is that every write waits roughly one uncertainty interval, which Google's documentation says typically takes a few milliseconds and usually overlaps replica communication. Read-only transactions pick `s_read = TT.now().latest` for the simplest case and read a snapshot without locks.

The tight bound is bought with hardware (GPS and atomic clocks) and daemon engineering. You can get part of this on a public cloud. Amazon's Time Sync Service is reachable on every EC2 instance at `169.254.169.123`; supported instances in a placement group with the `precision-time` strategy get a higher-accuracy source, and Linux instances can read a PTP hardware clock device via the ENA driver. AWS's own sample output shows chrony reporting about ±401 µs on the default NTP source and about ±91 µs on the enhanced one. ClockBound, AWS's open-source client, exposes the TrueTime idea: its daemon reports a window `[earliest, latest]` computed from a clock error bound, `|local offset| + root dispersion + root delay / 2`. The repository's examples only print the window; commit wait on top of it is yours to build.

## What CockroachDB does instead

CockroachDB runs on commodity clocks, so it uses HLC timestamps for MVCC versions and gives up on waiting. Its transaction layer picks a provisional commit timestamp from the gateway node's HLC and passes HLC values in requests so receivers advance their own. Instead of commit wait it defines an **uncertainty interval** of `[commit timestamp, commit timestamp + max clock offset]`. If a read finds a value in that interval, it cannot tell whether the value committed before or after the transaction began, so the transaction restarts with its timestamp pushed just above that value. Per Cockroach Labs, the interval's upper bound stays fixed across restarts, so it shrinks each time and a transaction never restarts for clock reasons more than once per node. The docs add that `SERIALIZABLE` transactions do a *read refresh* before committing at a pushed timestamp: they re-check that nothing was written to values already read.

The configured bound is a hard rule. `cockroach start --max-offset` defaults to 500 ms in the current docs; the docs say raising it increases both recovery time after failures and the frequency of uncertainty-based read restarts, and that servers crash if observed offsets exceed it. The transaction-layer page specifies the trigger: a node out of sync with at least half the other nodes by 80% of the maximum offset shuts itself down. Cockroach Labs summarizes the trade as Spanner always waiting after writes while CockroachDB sometimes retries reads.

The guarantee is different too. CockroachDB claims serializability, not linearizability across keys. Without synchronized clocks, two causally ordered transactions on disjoint keys can commit with timestamps in reverse order, which Cockroach Labs calls a causal reverse; the mitigation is a causality token, the maximum timestamp seen in a chain, passed along as a minimum for successors. Jepsen's 2016 analysis of an early CockroachDB build observed this anomaly and noted it can occur even when offsets stay within bounds; it also found other bugs in that build that were later fixed. Treat that report as a historical test of an early version, not a description of today's product.

## Choosing and operating

| Question | Lamport | HLC | TrueTime + commit wait |
|---|---|---|---|
| Orders causally related events | Yes | Yes | Yes |
| Related to wall time | No | Within clock-sync error | Within a stated interval |
| Real-time (external) order across independent clients | No | No (only with extra mechanisms) | Yes, by waiting |
| Needs special hardware | No | No | GPS/atomic or equivalent |
| Cost | Counter per message | Counter per message + sync | Wait of ~ε per write |

Use plain Lamport clocks for logs, debugging and CRDT-style causal delivery. Use HLC when you want timestamps that sort causally *and* read like time (MVCC, last-write-wins, "as of" queries) on ordinary servers. Use an interval clock with commit wait only if you can bound uncertainty to milliseconds and need real-time ordering across independent clients.

A checklist for the HLC path:

- Run a time daemon (chrony) on every node, pointed at the same class of source; on EC2 use the link-local endpoint rather than public pools.
- Alert on clock offset well below your configured maximum offset, since crossing it is a correctness event.
- Reject or quarantine messages whose `l` is too far ahead of local time, so one bad clock cannot drag the cluster.
- Know your cluster's restart or wait behaviour: with a larger max offset, expect more uncertainty restarts.
- Do not assume linearizability across keys from an HLC database unless its documentation promises it.

## In short

Lamport clocks give you causal order and nothing about real time. HLCs add a bounded link to the physical clock using a `(l, c)` pair of about 64 bits, and they need no special hardware. TrueTime goes further by making the error explicit and waiting it out, which buys real-time ordering at the price of tight clock hardware. Whichever your database chose, the bound on clock error is part of its correctness, so monitor it like one.
