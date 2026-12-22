---
title: "Streaming LLM responses with Server-Sent Events: the format, buffering proxies, and resuming dropped streams"
dek: "Streaming is why chat UIs feel fast: the first token arrives in tens of milliseconds instead of after the whole answer. This post builds an SSE server and parser with the Python standard library, shows a buffering proxy turning 66 ms into 804 ms, and makes a dropped stream resume with Last-Event-ID."
date: 2026-02-23
topic: engineering
tags: [streaming, http, llm, web, reliability]
takeaways:
  - "SSE is plain HTTP: a text/event-stream response of 'field: value' lines, where a blank line dispatches an event; LLM APIs use it to send token deltas as they're generated."
  - "Anything that buffers the response (a proxy, compression, a framework) destroys time to first token; disable buffering end to end and send keep-alive comments."
  - "A dropped connection can look like a normal end of stream; send an explicit done event, give events ids, and let your own relay resume from Last-Event-ID."
sources:
  - title: "HTML Living Standard: Server-sent events"
    publisher: WHATWG
    url: https://html.spec.whatwg.org/multipage/server-sent-events.html
  - title: "Streaming messages"
    publisher: Claude API docs
    url: https://platform.claude.com/docs/en/build-with-claude/streaming
  - title: "Using server-sent events"
    publisher: MDN Web Docs
    url: https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events
further:
  - title: "proxy_buffering and X-Accel-Buffering"
    publisher: nginx documentation
    url: https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_buffering
---

A model generating a 500-token answer might take ten seconds. Shown all at once, that's ten seconds of spinner. Streamed, the first words appear almost immediately and the user reads while the model writes. Nearly every LLM API streams with **Server-Sent Events** (SSE). Anthropic's docs describe setting `"stream": true` to receive the response incrementally as server-sent events.

SSE is old and simple, and that's why it causes trouble: it runs through every proxy, load balancer and framework between the model and the browser, and any one of them can break it quietly.

## The format

An SSE response is an ordinary HTTP response with `Content-Type: text/event-stream`, kept open while the server writes lines. The WHATWG spec defines the rules:

```text
retry: 500
: lines starting with a colon are comments

id: 0
event: token
data: {"t": "Server-Sent"}

id: 1
event: token
data: {"t": "Events"}
```

- `data:` carries the payload. Several `data:` lines in one event are joined with newlines.
- `event:` names the event type (default `message`).
- `id:` sets the last event ID, which the client sends back as a `Last-Event-ID` header when it reconnects.
- `retry:` sets the reconnection delay.
- A **blank line** dispatches the event. An incomplete event at the end of the stream is thrown away.

The Claude API's stream follows a fixed shape: `message_start`, then for each content block a `content_block_start`, any number of `content_block_delta` events and a `content_block_stop`, then `message_delta` and a final `message_stop`. It also includes `ping` events and can send an `error` event mid-stream, for example `overloaded_error`, which would be an HTTP 529 without streaming. Tool-use arguments arrive as *partial JSON strings* that you can only parse once the block stops.

A parser fits in a dozen lines:

```python
ev = {}
for raw in response:                       # iterate the body line by line
    line = raw.decode().rstrip("\n")
    if line == "":                         # blank line: dispatch
        if "data" in ev: handle(ev)
        ev = {}
        continue
    if line.startswith(":"): continue      # comment / keep-alive
    field, _, value = line.partition(":")
    value = value[1:] if value.startswith(" ") else value
    ev[field] = ev[field] + "\n" + value if field == "data" and field in ev else value
```

In real code, use your SDK's stream helper. Writing it once shows what the SDK is protecting you from.

## Experiment 1: what buffering does

A standard-library server streams 40 tokens at 20 ms each, flushing after every event. A second endpoint simulates a buffering proxy: it waits for the whole body, then sends it with a `Content-Length`.

```text
streamed : first token     66 ms, all 41 events    970 ms
buffered : first token    804 ms, all 40 events    804 ms
```

The *total* time barely changed. What changed is **time to first token**, the number users actually feel, which went from 66 ms to 804 ms, over 12×. With a real model generating for ten seconds, a buffered stream is ten seconds of nothing, then everything at once.

Common culprits:

- **Reverse proxies** that buffer upstream responses by default. Turn buffering off for the streaming route. nginx, for example, honours an `X-Accel-Buffering: no` response header.
- **Compression middleware** that waits to fill a block before sending. Exclude `text/event-stream` from gzip, or make sure it flushes on every event.
- **Frameworks and serverless runtimes** that collect a handler's output before sending. Use the framework's streaming response type, and check that your platform supports streaming at all.
- **Idle timeouts.** A long tool call can leave the stream silent for a while. The spec notes that legacy proxies may drop HTTP connections after a short timeout and suggests a comment line about every 15 seconds. LLM APIs send `ping` events for the same reason.

## Experiment 2: a dropped stream

Next, the server cuts the TCP connection after 12 events:

```text
dropped  : got 12 events, last id 11, then {'id': '11', 'event': 'token', 'data': '{"t": "a"}'}
```

No exception. To the client, the stream simply ended, exactly like a finished answer. That's the most important lesson in this post: **end of stream doesn't mean done.** Always send an explicit terminal event (the Claude API uses `message_stop`) and treat a stream that ends without one as a failure.

### Resuming with Last-Event-ID

Because every event had an `id`, the client reconnects with `Last-Event-ID: 11`, and the server skips what was already sent:

```text
resumed  : 29 more events starting at id 12; ids contiguous = True
```

Browsers' `EventSource` does this automatically, waiting the `retry` delay and then sending the header. Your server has to support it, which means keeping what it has already generated, keyed by stream and event id, at least until the stream is finished.

## Putting it into an architecture

Most apps don't send the browser straight to the model provider. They run a relay: browser → your server → model API. That relay is the natural place to make streams robust:

1. **Give each generation an id** and store tokens as they arrive (memory or Redis for short-lived streams).
2. **Stream to the browser with event ids**, keep-alive comments and an explicit `done` event.
3. **On reconnect, replay from `Last-Event-ID`** and continue live if the generation is still running. The upstream model call carries on regardless of the browser's connection.
4. **Treat an upstream stream that ends without its terminal event as an error**, and retry or surface it. Don't silently show a truncated answer as complete.

## SSE or WebSockets?

For LLM output, SSE is usually the better fit. Data flows one way (server to client), it's plain HTTP, so auth, caching rules, logging and HTTP/2 multiplexing work as usual, and reconnection is built in. Reach for WebSockets when the client also needs to send a continuous stream, such as live audio or collaborative editing. One caveat from the spec: over HTTP/1.1, browsers limit connections per server, so many open `EventSource` tabs can exhaust them. HTTP/2 or sharing one stream per page avoids it.

## In short

SSE is a text format on a long HTTP response, and a blank line dispatches each event. Buffering anywhere along the path destroys time to first token, so disable it and send keep-alives. A dropped connection looks like a normal ending, so require an explicit terminal event, number your events and support `Last-Event-ID` in your relay so a reconnect continues instead of starting over.
