---
title: "Surviving overload: goodput, load shedding, deadlines and client-side throttling"
dek: "A service pushed past its capacity often doesn't degrade gracefully; it collapses, serving almost nothing useful while running at 100% CPU. This post explains why (latency outruns timeouts and retries pile on), and the techniques AWS and Google use to keep serving: shedding excess load early, prioritizing what matters, propagating deadlines, discarding doomed work, and throttling at the client."
date: 2026-09-21
topic: engineering
tags: [reliability, load-shedding, overload, distributed-systems, sre]
takeaways:
  - "Goodput, the requests answered successfully and fast enough to be useful, can collapse under overload even while throughput looks high, because latency passes client timeouts and retries add more load."
  - "Shed load early and cheaply, by priority (health checks and critical traffic first), with limits based on resource usage rather than fixed requests per second; and track the latency of successful requests separately, since fast rejections flatter averages."
  - "Propagate absolute deadlines through every hop, drop requests that can't finish in time, cap queue wait (LIFO or CoDel help), and have clients throttle themselves once rejections climb, as with Google's adaptive throttling at K=2."
sources:
  - title: "Using load shedding to avoid overload"
    publisher: Amazon Builders' Library
    url: https://builder.aws.com/content/3Eun1EEyX6p2e3VYNyRLSJzLuMV/using-load-shedding-to-avoid-overload
  - title: "Handling Overload (Site Reliability Engineering, chapter 21)"
    publisher: Google SRE book
    url: https://sre.google/sre-book/handling-overload/
  - title: "Addressing Cascading Failures (Site Reliability Engineering, chapter 22)"
    publisher: Google SRE book
    url: https://sre.google/sre-book/addressing-cascading-failures/
---

Every service has a capacity limit. The question is what happens when traffic exceeds it, because eventually it will: a launch, a retry storm, a dependency slowing down, a lost availability zone. Badly designed services don't just get slower. They **collapse**, burning all their CPU on requests nobody will wait for. Well-designed ones keep serving as much as they can and reject the rest cleanly.

## Throughput versus goodput

Amazon's Builders' Library article on load shedding draws a key distinction:

- **Throughput:** all the requests per second sent to the server.
- **Goodput:** the subset handled **without errors** and with **latency low enough for the client to use the response**.

Under overload these come apart. As load rises, queues grow and latency climbs. Once latency passes the **client's timeout**, the client gives up, but the server keeps working on the request and produces a response nobody reads. The server is 100% busy, throughput looks high, and goodput falls towards zero. Latency has turned into an availability problem.

Then the feedback loop starts: timed-out clients **retry**, adding more load to a server that's already drowning.

## Load shedding: reject early, serve the rest well

The fix is counterintuitive: **deliberately reject** some requests so the ones you accept succeed quickly. In the Builders' Library's words, the goal of load shedding is to keep latency low for the requests the server decides to accept.

Principles:

- **Reject as early and cheaply as possible**, before parsing bodies, hitting databases or allocating much. Rejection still costs something, so even a shedding server's goodput eventually drops at extreme load, but far later and more gently.
- **Measure capacity in resources, not requests per second.** Google's SRE book calls QPS a poor capacity metric because request costs change over time. Shed based on what's actually saturating, usually CPU or concurrency, measured locally by the server.
- **Don't rely on fixed connection limits alone.** AWS notes that max-connection settings are imprecise: too low rejects healthy traffic, too high lets servers slow down. Set proxy limits generously and let the server decide with local information.
- **Watch your metrics honestly.** Fast rejections make average latency look **better** during an incident. Track the latency of **successful** requests separately, and measure availability as clients experience it.

## Prioritize: shed the least important work first

Not all requests are equal. Useful orderings from AWS:

- **Load balancer health checks first.** If those fail, the balancer pulls the server and its share of traffic lands on everyone else, making things worse.
- **Human traffic over crawlers.**
- **Finishing work over starting new work**: let in-progress multi-step operations complete.
- **Within-quota traffic over bursts.**

Google's SRE book formalizes this with **criticality** on every request (CRITICAL_PLUS, CRITICAL, SHEDDABLE_PLUS, SHEDDABLE) that **propagates** to downstream calls. Under load, backends reject the lowest criticality first, and per-customer quotas mean that in a global overload only customers exceeding their quotas get errors.

## Deadlines: don't do work nobody is waiting for

A large share of wasted work under overload is processing requests whose callers have already given up. Two techniques remove it:

**Deadline propagation.** Set one absolute deadline at the top of the stack and pass the **remaining** time down every hop. The SRE book's example: a 30-second deadline at server A, which spends 7 seconds and calls B with 23 seconds left. B spends 4 and calls C with the rest. Each server checks there's enough time left before starting a stage, and abandons work once the deadline passes.

**Bounded, stale-aware queues.** Cap how long a request may wait in a queue and **drop it if it's too old**. Better still:

- **LIFO** queueing (when the protocol allows; HTTP/2 generally does, while HTTP/1.1 pipelining doesn't) serves the newest requests, which are the likeliest to still have a waiting client.
- **CoDel** (controlled delay) and similar algorithms drop requests whose queueing delay shows the queue is persistently backed up.

The SRE book's example makes the point: if a search RPC sat in a queue for 10 seconds, the user has probably refreshed already, so answering the original request helps nobody.

## Client-side throttling: stop sending what will be rejected

Even rejecting cheaply costs CPU. At extreme overload, a backend can spend most of its time just saying no. Google's answer is **adaptive throttling** in the client:

- Each client tracks, over the last two minutes, **requests** (attempted) and **accepts** (accepted by the backend).
- While `requests < K × accepts`, everything is sent.
- Beyond that, the client rejects new requests **locally** with probability `max(0, (requests − K·accepts) / (requests + 1))`.

Google generally uses **K = 2**: the backend still sees some excess traffic, enough to notice quickly when capacity returns, but most doomed requests never leave the client.

Pair it with **retry discipline**: at most three attempts per request, a per-client retry budget of about 10% of requests, retries only at the layer directly above the failure (not at every layer, which multiplies load), and an explicit "overloaded, don't retry" signal from backends.

## Autoscaling isn't a substitute

Autoscaling adds capacity over minutes. Overload arrives in seconds. AWS also points out an interaction: effective load shedding can hold CPU **low enough that reactive scaling never triggers**, and a fleet may be much closer to rejecting traffic than CPU suggests. Use both, and scale on signals that reflect shedding (rejection rates, concurrency), not CPU alone.

## Test past the breaking point

You only know how a service behaves under overload by overloading it:

- Load test **well beyond** expected peak.
- The goal curve: goodput rises with load, then **plateaus** near full utilization and stays flat as offered load keeps increasing, instead of falling off a cliff.
- Measure from the client side, and verify there's enough headroom to lose an availability zone.

## A checklist

- [ ] Server sheds early, based on CPU or concurrency, before expensive work
- [ ] Priorities: health checks > critical > normal > sheddable
- [ ] Deadlines propagated across all hops, and work abandoned when expired
- [ ] Queues bounded by wait time, with LIFO or CoDel where possible
- [ ] Clients use adaptive throttling, retry budgets and single-layer retries
- [ ] Dashboards show successful-request latency and goodput, not just averages
- [ ] Overload tests show a goodput plateau, not a collapse

## In short

Under overload, latency passes client timeouts, retries pile on, and goodput collapses while servers run flat out. Keep serving by shedding excess early and cheaply based on real resource usage, prioritizing health checks and critical traffic, propagating deadlines and dropping work nobody's waiting for, bounding queue time, and throttling at the client so doomed requests never leave. Then prove it with load tests that push past the breaking point.
