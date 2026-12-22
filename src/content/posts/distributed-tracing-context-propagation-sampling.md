---
title: "Distributed tracing that doesn't break: context propagation, traceparent, and head versus tail sampling"
dek: "A trace is only as good as the context that travels with each request. Lose it at one queue or thread pool and the trace splits in two. This post explains the W3C traceparent header, how OpenTelemetry propagates context across HTTP, messaging and async code, and how to choose between head and tail sampling so you keep the traces you'll actually need."
date: 2026-04-29
topic: cloud
tags: [observability, opentelemetry, tracing, sampling, distributed-systems]
takeaways:
  - "A trace is stitched together by context: the traceparent header (version, 16-byte trace ID, 8-byte parent span ID, flags) must cross every hop, including queues and background tasks, or the trace breaks."
  - "OpenTelemetry's default propagator speaks W3C Trace Context; HTTP and gRPC instrumentation inject and extract it automatically, but messaging, custom protocols and thread hand-offs often need explicit propagation."
  - "Head sampling is cheap but decides before it knows whether a trace had an error; tail sampling sees the whole trace and can keep every error and slow request, at the cost of a stateful collector tier."
sources:
  - title: "Trace Context (W3C Recommendation)"
    publisher: W3C
    url: https://www.w3.org/TR/trace-context/
  - title: "Context propagation"
    publisher: OpenTelemetry documentation
    url: https://opentelemetry.io/docs/concepts/context-propagation/
  - title: "Sampling"
    publisher: OpenTelemetry documentation
    url: https://opentelemetry.io/docs/concepts/sampling/
---

You open a slow request's trace and see the API gateway span, the order service span, then nothing. The payment worker that took eight seconds appears as a separate trace with no parent, or not at all. Distributed tracing failures are rarely about the tracing backend. They're about **context**: the small piece of data that has to travel with every request so each service can attach its spans to the same trace.

## What travels: traceparent

The **W3C Trace Context** Recommendation standardizes the header. Its format:

```text
traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
             │  │                                │                └ trace-flags (01 = sampled)
             │  │                                └ parent-id: 8 bytes, 16 hex chars (the caller's span)
             │  └ trace-id: 16 bytes, 32 hex chars (the whole trace)
             └ version (00)
```

- The **trace ID** stays the same across the whole request.
- The **parent ID** changes at each hop: it's the span ID of the caller, so the receiver can attach its span as a child.
- The **sampled flag** tells downstream services whether the caller is recording, so a trace is kept or dropped consistently.

A companion header, **`tracestate`**, carries vendor-specific data alongside it.

OpenTelemetry also supports **baggage**, arbitrary key-value pairs propagated with the context (tenant, plan, experiment). The OpenTelemetry docs warn against putting credentials, API keys or personal data in baggage, because it can be logged or sent to services you don't control.

## How propagation works

OpenTelemetry splits the job into two parts:

- **Context**: in-process, the current span and baggage, attached to the current thread, coroutine or async task.
- **Propagation**: "the mechanism that moves context between services and processes". A **propagator** *injects* context into outgoing carriers (headers, message attributes) and *extracts* it from incoming ones.

The default propagator uses W3C Trace Context. With auto-instrumentation for HTTP and gRPC clients and servers, inject and extract happen for you. The breaks happen everywhere else.

## Where traces break

**1. Message queues and event streams.** The producer's span ends when it publishes. Unless the trace context goes into the **message headers or attributes**, the consumer starts a brand-new trace. Many Kafka, RabbitMQ and SQS instrumentations handle this, but custom wrappers often don't. When doing it yourself:

```python
from opentelemetry import propagate, trace

# Producer
headers = {}
propagate.inject(headers)                  # writes traceparent (and tracestate, baggage)
producer.send("orders", value=payload, headers=list(headers.items()))

# Consumer
ctx = propagate.extract(dict(message.headers))
with trace.get_tracer(__name__).start_as_current_span("process order", context=ctx):
    handle(message)
```

For batch consumers that process many messages at once, a single parent doesn't make sense. Use **span links** to connect the batch span to each message's context.

**2. Thread pools and background tasks.** Context is attached to the current execution unit. Hand work to a thread pool, a background job or a callback, and the context may not follow unless the framework or instrumentation copies it. Capture the current context when you schedule work and activate it inside the task.

**3. Proxies, gateways and service meshes** that don't forward `traceparent`, or that start their own traces without continuing yours. Check that every hop forwards the headers.

**4. Custom protocols.** If a protocol has no metadata field, you can embed the context in the payload, but the docs note the receiver must extract and remove it before processing.

**5. Inconsistent propagators.** One service speaking W3C and another speaking an older vendor format produces two traces. Standardize on W3C Trace Context, and configure composite propagators only during a migration.

A useful test: send a request through your most complex path (HTTP → queue → worker → downstream API) and check that every span shares one trace ID.

## Sampling: which traces to keep

Tracing every request at scale is expensive. The OpenTelemetry docs suggest sampling becomes worth it at around **1,000 traces per second or more**, when most traffic is healthy and you can say which data you need. The two approaches differ in *when* they decide.

### Head sampling

The decision is made **at the start** of the trace, usually as a probability (keep 10%), and propagated via the sampled flag so every service agrees.

- **Pros:** cheap, stateless and simple. Unsampled requests produce almost no overhead downstream.
- **Cons:** as the docs put it, "it is not possible to make a sampling decision based on data in the entire trace." You keep 10% of errors and 10% of slow requests, which are exactly the traces you most want.

### Tail sampling

The decision is made **after** the trace completes, "by considering all or most of the spans within the trace". That enables policies like:

- keep **every** trace with an error,
- keep **every** trace slower than 2 seconds,
- keep 1% of healthy traces as a baseline,
- keep all traces for a specific customer or endpoint during an investigation.

The cost is architectural. Tail samplers must be **stateful**, buffering spans until a trace is complete, which can take many compute nodes at volume. In the OpenTelemetry Collector, all spans of a trace must reach the same sampling instance, usually with a load-balancing tier that routes by trace ID in front of the tail-sampling tier. Policies also need maintenance as the system changes.

### Combine them

At high volume the docs suggest **both**: head sampling to cut raw volume to something manageable, then tail sampling to keep the interesting traces from what remains. Whatever you choose, **record the sampling rate** so metrics derived from traces can be scaled back up correctly, and use metrics (not sampled traces) for precise request counts and error rates.

## A checklist

- [ ] All services use W3C Trace Context propagation
- [ ] Queues and streams carry trace context in message headers, with span links for batches
- [ ] Thread pools, background jobs and async callbacks carry context into the task
- [ ] Gateways, proxies and meshes forward `traceparent` and `tracestate`
- [ ] No secrets or personal data in baggage
- [ ] A synthetic end-to-end request confirms one trace ID across every hop
- [ ] Sampling policy keeps errors and slow traces, and the rate is recorded

## In short

Traces are joined by context, so propagation is the part to get right. Use W3C `traceparent` everywhere, rely on auto-instrumentation for HTTP and gRPC, and explicitly carry context through queues, thread pools and custom protocols. Then sample deliberately: head sampling is cheap but blind to outcomes, while tail sampling can keep every error and slow request at the cost of a stateful collector tier. At scale, combine the two.
