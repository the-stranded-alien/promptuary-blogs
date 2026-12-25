---
title: "Hedged requests: cutting tail latency without melting your backend"
dek: "Fan-out turns a rare slow call into a common slow request. Hedging, sending a second copy of a slow request to another replica, masks that tail for about 5% extra load, but only if you pick the delay, the budget and the cancellation carefully."
date: 2026-12-25
topic: engineering
tags: [latency, distributed-systems, reliability, grpc, performance]
takeaways:
  - "With fan-out, per-call tail latency becomes typical request latency: if 1% of calls stall, a request that waits on 100 of them is slow about 63% of the time, so the p99 of a dependency is the median of your service."
  - "A hedged request waits for roughly the p95 latency before sending a second copy to a different replica and cancels the loser. That caps extra load near 5%, and it only helps when slowness belongs to the server or its queue, not to the request itself."
  - "Hedges are retries by another name: give them a budget (gRPC uses a token bucket that stops hedging below half full), cancel the losers for real, and only hedge idempotent calls, or an overloaded backend gets more load exactly when it can least afford it."
sources:
  - title: "The Tail at Scale"
    publisher: "Communications of the ACM 56(2), Jeffrey Dean and Luiz André Barroso (Google)"
    url: https://research.google/pubs/pub40801/
  - title: "Request Hedging"
    publisher: gRPC
    url: https://grpc.io/docs/guides/request-hedging/
  - title: "gRFC A6: gRPC Retry Design"
    publisher: gRPC (grpc/proposal on GitHub)
    url: https://github.com/grpc/proposal/blob/master/A6-client-retries.md
  - title: "HTTP routing: request hedging"
    publisher: Envoy documentation
    url: https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/http/http_routing
  - title: "Route components: HedgePolicy"
    publisher: Envoy API reference
    url: https://www.envoyproxy.io/docs/envoy/latest/api-v3/config/route/v3/route_components.proto
  - title: "C3: Cutting Tail Latency in Cloud Data Stores via Adaptive Replica Selection"
    publisher: USENIX NSDI '15, Suresh, Canini, Schmid, Feldmann
    url: https://usenix.org/conference/nsdi15/technical-sessions/presentation/suresh
  - title: "Timeouts, retries, and backoff with jitter"
    publisher: Amazon Builders' Library
    url: https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter
  - title: "Data Definition (DDL), table options: speculative_retry"
    publisher: Apache Cassandra documentation
    url: https://cassandra.apache.org/doc/latest/cassandra/developing/cql/ddl.html
further:
  - title: "Exponential Backoff and Jitter"
    publisher: AWS Architecture Blog
    url: https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/
---

Your search page calls 100 shards. Each shard answers in about 5 ms, except that 1 call in 100 stalls for a second: a garbage-collection pause, a compaction, a noisy neighbour. Per call, that is a 99% success story. Per page, it is a disaster, because the page waits for the slowest shard. Jeffrey Dean and Luiz André Barroso made the arithmetic famous in *The Tail at Scale*: if each of 100 servers has a 1% chance of a one-second response, **63% of user requests take more than a second**. Even at one in 10,000, a fan-out of 2,000 gives almost one slow request in five.

This post explains the main within-request defence, **hedged requests**: how they work, what they cost, how gRPC and Envoy implement them, and where they backfire. I also ran small simulations, labelled as such below, so you can see the effect and its limits with real numbers.

## Why the tail is the median at scale

Let *p* be the chance that one call is slow and *n* the number of calls a request waits on. The chance that at least one is slow is 1 − (1 − *p*)ⁿ. For *p* = 0.01 and *n* = 100 that is 63.4%.

The paper lists where single-call slowness comes from: shared resources, background daemons, queueing, maintenance such as log compaction, garbage collection, and network congestion. Most of these are *temporary and local to a server*. That detail is what makes hedging work: the same request, sent to a different replica a moment later, usually takes the fast path.

Their measurement from a real Google service shows the effect. A single leaf request had a 99th-percentile latency of 10 ms measured at the root. Waiting for all leaf requests gave 140 ms at the 99th percentile, and waiting for 95% of them gave 70 ms. So the slowest 5% of leaves accounted for half of the total p99.

## How a hedged request works

1. Send the request to one replica, chosen as normal.
2. Start a timer. If a response arrives first, you are done and nothing extra was sent.
3. If the timer fires, send the same request to a second, different replica.
4. Take whichever response arrives first and **cancel the other**.

The paper's recommendation for the timer is to wait until the request has been outstanding longer than the **95th-percentile expected latency for that class of request**. That limits the extra load to about 5% while still shortening the tail considerably. In their benchmark, reading 1,000 keys from a BigTable table spread over 100 servers, a hedge after 10 ms reduced the 99.9th-percentile latency of the whole 1,000-key read from 1,800 ms to 74 ms while sending only 2% more requests. They also suggest tagging hedges as lower priority than primary requests to reduce their cost further.

### A simulation of the effect

I simulated this: a call takes a log-normal time with a median near 5 ms, except that 1% of calls take 800–1,200 ms, independently per attempt. A request fans out to 100 calls and waits for all. The hedge delay is the single-call p95 (9.1 ms). Results from one run of 20,000 requests:

| | Plain | Hedged at p95 |
|---|---|---|
| Requests slower than 500 ms | 63.3% | 1.0% |
| Request p50 | 924 ms | 14 ms |
| Request p99 | 1,196 ms | 26 ms |
| Extra calls sent | – | 5.1% |

The 63% matches the paper's formula. The remaining 1% is the chance that a call and its hedge both stall (1 in 10,000 per call, times 100 calls). The p99.9 was still about 1.1 s, because those double stalls land in the far tail. Hedging shrinks the tail; it does not remove it.

### The assumption that matters: independence

The simulation gave the hedge an independent draw. Rerun it so that 1% of *requests* are intrinsically slow, for example an expensive query that is slow on every replica, and hedging does nothing for p99 (806 ms either way) while still costing 5.1% more calls. The paper makes the same point: hedging works because latency is "often not inherent in the particular request" but caused by interference elsewhere. If your slowness is in the request, fix the request (time-slice or split long queries, as the paper suggests), don't duplicate it.

## Tied requests: hedging with cancellation on the server

Waiting for p95 means that for the 95% of cases where the timer never fires, you gain nothing, and for the tail you have already waited. The paper's second technique, **tied requests**, enqueues the request on two servers at once, each told about the other. When one starts executing the request it tells the other to cancel. The paper suggests a small delay of twice the average network message delay (1 ms or less in modern data-centre networks) between the two sends, so both servers rarely start at once.

In Google's cluster-level file system benchmark, a tied request sent 1 ms after the first cut median latency by 16% and the 99.9th percentile by nearly 40%, while the disk overhead was below 1% in that setting. The key is that duplicates are cancelled *while still queued*, so the cost is a queue entry, not duplicate work. This needs server cooperation, which is why most off-the-shelf stacks implement the simpler client-side hedge.

## Hedging in gRPC

gRPC's per-method service config has a `hedgingPolicy` (a method can have a retry policy or a hedging policy, not both). Fields, from the gRPC guide and gRFC A6:

- `maxAttempts`: total in-flight requests, original plus hedges. Must be greater than 1, and values above 5 are treated as 5.
- `hedgingDelay`: how long to wait before each further hedge. The original is sent immediately. If you omit it, all attempts are sent at once, and `"0s"` has the same effect.
- `nonFatalStatusCodes`: statuses that trigger the next hedge immediately instead of failing the call. Any other error cancels outstanding attempts and returns to the caller.

```json
{
  "methodConfig": [{
    "name": [{ "service": "search.Shard", "method": "Query" }],
    "hedgingPolicy": {
      "maxAttempts": 2,
      "hedgingDelay": "0.012s",
      "nonFatalStatusCodes": ["UNAVAILABLE"]
    }
  }],
  "retryThrottling": { "maxTokens": 10, "tokenRatio": 0.1 }
}
```

The call deadline covers the whole chain. On the first success, the others are cancelled.

### Throttling is part of the design

The gRFC defines a per-server-name token bucket. Count starts at `maxTokens`. Each failed RPC subtracts 1, each success adds `tokenRatio`. The first RPC is always sent, but **hedges are sent only while the count is above `maxTokens / 2`**. Only failures that are retryable or non-fatal count, so `INVALID_ARGUMENT` doesn't drain it. This is the mechanism that stops hedging from amplifying an outage: when the backend starts failing, the client automatically stops duplicating requests.

Servers can also steer clients with the `grpc-retry-pushback-ms` metadata: a non-negative value delays the next hedge by that many milliseconds, and a negative or unparseable value means "don't retry". As of the docs I read, hedging was available in Java but not yet in Go or C-core (gRPC's C library); check your language before designing around it.

## Hedging in Envoy

Envoy's hedge policy is built on its retry machinery. The documentation says hedging "can only be performed in response to a request timeout". With `hedge_on_per_try_timeout: true`, hitting the per-try timeout issues another request *without cancelling the first*, and the first acceptable response goes downstream. The field has an effect only when the retry policy retries at least one error code and sets a maximum number of retries. Envoy's docs recommend retry budgets (or a cap on active retries via circuit breaker) against retry storms. I did not test this configuration; read the HedgePolicy reference for your Envoy version.

Databases ship it too. Cassandra's `speculative_retry` table option decides when a coordinator queries additional replicas; its default is `99PERCENTILE`, and it accepts values like `90.5PERCENTILE`, `25ms`, and hybrids such as `MIN(...)`/`MAX(...)` of the two.

## A minimal client-side hedge

If your RPC layer doesn't do it, the logic is short. This asyncio version has a hedge budget (hedges limited to about 5% of primaries, with a burst of 10) and cancels the loser. I ran it against a fake call that takes 5 ms, or 1 s with 1% probability, at ~500 requests/s with a 12 ms hedge delay: p99 was about 7 ms, against about 1,000 ms with hedging disabled (single run; timings are indicative, not a benchmark).

```python
import asyncio, random

class HedgeBudget:
    def __init__(self, ratio=0.05, burst=10):
        self.ratio, self.burst, self.tokens = ratio, burst, burst
    def on_primary(self):
        self.tokens = min(self.burst, self.tokens + self.ratio)
    def try_hedge(self):
        if self.tokens >= 1:
            self.tokens -= 1
            return True
        return False

async def hedged(call, replicas, delay_s, budget):
    budget.on_primary()
    order = random.sample(replicas, len(replicas))
    tasks = [asyncio.create_task(call(order[0]))]
    try:
        done, _ = await asyncio.wait(tasks, timeout=delay_s)
        if not done and len(order) > 1 and budget.try_hedge():
            tasks.append(asyncio.create_task(call(order[1])))
        while tasks:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for t in done:
                tasks.remove(t)
                if t.exception() is None:
                    return t.result()
        raise RuntimeError("all attempts failed")
    finally:
        for t in tasks:
            t.cancel()   # losers must actually stop
```

Choose `delay_s` from a *live* percentile of the same request class (a rolling p95), not a constant. If you set it from a stale number, a slow deploy turns every request into a double request.

## Pair hedging with better replica selection

Hedging reacts after the damage. A complementary technique is picking better replicas up front. The C3 paper (NSDI '15) shows why naive "least loaded" choice fails: clients act on stale feedback and herd onto the same server. C3's clients rank replicas with a score Ψ = R − 1/µ̄ + (q̂)³/µ̄, where q̂ is the queue estimate corrected for the client's own outstanding requests and the number of clients, and the cube penalises long queues. In their Cassandra experiments on EC2 it improved latency by up to a factor of 3 at the 99.9th percentile and read throughput by up to 50%. Good selection lowers how often a hedge fires, so the two compose.

## Failure modes

- **Hedging into overload.** A hedge is extra load. The Amazon Builders' Library notes that retries multiply across layers: with five layers and three retries each, a database can see 243× the load. Hedges at several layers compound the same way. Hedge at one layer, and use a budget.
- **Non-idempotent calls.** Two copies may both execute. Hedge reads and calls protected by idempotency keys, not "charge the card".
- **Cancellation that doesn't cancel.** If cancelled requests keep running on the server, you pay the full duplicate cost. Propagate cancellation, and prefer tied requests where supported.
- **Hedging to the same replica or a correlated one.** Pick a different replica, ideally in a different failure domain.
- **Stale delay.** A delay below the real p95 doubles traffic. Re-derive it from current latency.
- **Timeouts that hide the tail.** The same article suggests picking timeouts from a target false-timeout rate (e.g. 0.1% at p99.9). A hedge delay and a timeout are different tools; set both.

## When to use it, and when not to

Hedge when: reads are idempotent, replicas are interchangeable, latency variance is server-side, fan-out is high, and you have headroom (the paper's 5% figure assumes you do). Don't hedge when: the service is already near capacity, work is expensive and not cancellable, slowness is inherent to the query, or there is a single replica.

Checklist:

1. Measure per-call p50/p95/p99 and the fan-out amplification, per request class.
2. Confirm slowness is not request-intrinsic (replay the slow requests against another replica).
3. Set the hedge delay near the live p95; cap attempts at 2.
4. Add a budget or token bucket; stop hedging when error rates climb.
5. Verify cancellation reaches the server and frees its work.
6. Restrict to idempotent operations.
7. Watch the extra-request rate and the hedge win rate; if hedges rarely win, raise the delay or remove them.

## In short

Fan-out makes rare per-call slowness common per request, so tail latency is the thing to design for. A hedged request sends a second copy after about the p95 latency and takes the first answer, buying a much shorter tail for roughly 5% more calls when the slowness is server-side and independent. It backfires when slowness is in the request, when losers aren't cancelled, or when hedges pile onto an overloaded backend; budgets, token buckets and pushback exist for that reason. Start with good replica selection, add a budgeted hedge on idempotent reads, and measure the hedge win rate.
