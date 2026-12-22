---
title: "MCP transports explained: stdio, Streamable HTTP, sessions and resumable streams"
dek: "Every MCP server speaks JSON-RPC, but how those messages travel decides how you deploy, scale and secure it. This post walks through the two standard transports in the 2025-11-25 specification (stdio for local subprocesses and Streamable HTTP for remote servers), including sessions, SSE streams, resumption with Last-Event-ID, and the Origin check that stops DNS rebinding."
date: 2026-07-15
topic: agents
tags: [mcp, agents, http, sse, protocols]
takeaways:
  - "stdio runs the server as a subprocess exchanging newline-delimited JSON-RPC; stdout must carry only MCP messages, and logs go to stderr."
  - "Streamable HTTP uses one endpoint: each client message is a POST answered with JSON or an SSE stream; GET opens a stream for server-initiated messages; sessions use MCP-Session-Id, and every request carries MCP-Protocol-Version."
  - "Streams can be resumed with Last-Event-ID when servers attach per-stream event IDs; servers must validate Origin (403 if invalid), should bind to localhost when local, and should authenticate every connection."
sources:
  - title: "Transports (MCP specification 2025-11-25)"
    publisher: Model Context Protocol
    url: https://modelcontextprotocol.io/specification/2025-11-25/basic/transports
  - title: "Lifecycle (MCP specification 2025-11-25)"
    publisher: Model Context Protocol
    url: https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle
  - title: "Server-sent events"
    publisher: WHATWG HTML Standard
    url: https://html.spec.whatwg.org/multipage/server-sent-events.html
---

The Model Context Protocol defines *what* clients and servers say (tools, resources, prompts, sampling) as JSON-RPC messages. The **transport** defines *how* those messages travel. It looks like plumbing, but it decides how a server is deployed, how it scales behind a load balancer, how it survives dropped connections, and what an attacker on the same machine or network can do to it.

The 2025-11-25 specification defines two standard transports, and says clients **SHOULD** support stdio whenever possible.

## stdio: a local subprocess

With **stdio**, the client **launches the server as a subprocess** and talks to it over standard input and output:

- The server reads JSON-RPC messages from `stdin` and writes them to `stdout`.
- Messages are **newline-delimited** and **MUST NOT** contain embedded newlines.
- The server **MUST NOT** write anything to `stdout` that isn't a valid MCP message.
- It **MAY** write logs to `stderr`, and the client shouldn't assume `stderr` output means an error.

The most common stdio bug follows directly from these rules: a stray `print()` or a library that logs to stdout corrupts the stream, and the client sees garbage or disconnects. Route all logging to stderr.

stdio is ideal for **local tools** (filesystem access, a local database, a CLI wrapper). There's no network listener to secure, and the server runs with the user's permissions for exactly as long as the client needs it. Those permissions are also its risk: a stdio server can do anything the user can, so install them from sources you trust.

## Streamable HTTP: a remote, multi-client server

**Streamable HTTP** replaced the earlier HTTP+SSE transport from the 2024-11-05 protocol version. The server is an independent process handling many clients through **one MCP endpoint** (for example `https://example.com/mcp`) that supports both POST and GET.

### Client to server: POST

Every JSON-RPC message from the client is a **new HTTP POST** to the endpoint, with an `Accept` header listing both `application/json` and `text/event-stream`.

- For a **notification or response**, the server returns **202 Accepted** with no body if it accepts it.
- For a **request**, the server chooses: return a single **JSON** response (`Content-Type: application/json`), or open an **SSE stream** (`text/event-stream`). Clients must handle both.

The SSE option is what makes the transport "streamable": during a long tool call, the server can send progress notifications, or even requests back to the client (such as sampling or elicitation) related to the original request, before the final response. After the response, the server should end the stream.

### Server to client: GET

A client **MAY** open an SSE stream with **GET** to receive messages the server initiates on its own, unrelated to any in-flight request. A server that doesn't offer this returns **405**. The server must never send the same message on more than one stream.

### Sessions

A server **MAY** assign a session at initialization by returning an **`MCP-Session-Id`** header with the `InitializeResult`. Then:

- The client **MUST** send that header on every subsequent request.
- Session IDs should be globally unique and cryptographically secure, and clients must handle them carefully, since a leaked session ID can be hijacked.
- When the server ends a session, it answers requests carrying that ID with **404**, and the client must re-initialize.
- Clients **SHOULD** send an HTTP **DELETE** with the session ID when they're done.

Sessions matter for **scaling**: if a server keeps per-session state in memory, a load balancer must route each session to the same instance (sticky sessions), or the state must live in shared storage.

### Protocol version header

Over HTTP, clients **MUST** send **`MCP-Protocol-Version`** (for example `2025-11-25`) on every request after initialization, normally the version negotiated during initialization. Servers reject unsupported versions with **400**. If the header is missing and the server has no other way to tell, it should assume `2025-03-26`.

## Surviving disconnects: resumable streams

Networks drop connections, and mobile clients and proxies drop them often. The spec treats disconnection as normal:

- A disconnect **is not a cancellation**. To cancel, the client sends an explicit cancellation notification.
- Servers **MAY** attach an **`id`** to each SSE event, unique across all streams in the session, so it acts as a cursor for that stream.
- To resume, the client sends a **GET** with **`Last-Event-ID`**. The server may replay messages sent after that ID **on the stream that was disconnected**, never ones belonging to a different stream.
- Servers can deliberately close connections to avoid holding them open. They should send an SSE `retry` field first, and clients must wait that long before reconnecting.

This lets a long-running tool call survive a flaky connection without being restarted, as long as the server keeps enough recent events to replay.

## Security for HTTP servers

The spec carries an explicit warning for Streamable HTTP:

1. Servers **MUST validate the `Origin` header** on all incoming connections, and respond **403** if it's present and invalid. Without this, a malicious website can use **DNS rebinding** to make the user's browser talk to an MCP server running on their machine.
2. When running locally, servers **SHOULD bind only to `127.0.0.1`**, not `0.0.0.0`, so other machines on the network can't reach them.
3. Servers **SHOULD authenticate** every connection. For remote servers, that means the specification's OAuth-based authorization.

A local HTTP MCP server listening on all interfaces with no Origin check and no auth is an open door: anything on the network, or any web page via rebinding, can call its tools.

## Choosing a transport

| | stdio | Streamable HTTP |
|---|---|---|
| Where it runs | On the user's machine, launched by the client | Anywhere, as a service |
| Clients | One | Many |
| Auth | The OS user's permissions | Origin checks plus OAuth-based authorization |
| Scaling | n/a | Sessions need sticky routing or shared state |
| Best for | Local files, dev tools, CLIs | Shared, hosted and enterprise integrations |

The protocol is transport-agnostic, so custom transports are allowed, as long as they keep the JSON-RPC message format and lifecycle requirements.

## In short

stdio runs an MCP server as a subprocess over newline-delimited JSON-RPC, where stdout is sacred and logs go to stderr. Streamable HTTP uses one endpoint: POSTs answered with JSON or an SSE stream, GET for server-initiated messages, `MCP-Session-Id` for sessions and `MCP-Protocol-Version` on every request. Attach event IDs so clients can resume with `Last-Event-ID`, treat disconnects as normal rather than as cancellation, and secure HTTP servers with Origin validation, localhost binding and authentication.
