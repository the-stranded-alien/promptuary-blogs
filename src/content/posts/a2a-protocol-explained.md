---
title: "How A2A works: agent cards, tasks and streaming in the Agent2Agent protocol 1.0"
dek: "A2A reached its first stable version in March 2026. Here is what an agent card advertises, how a message becomes a task, which states a client has to handle, how it differs from MCP, and a dependency-free client you can adapt."
date: 2026-03-23
topic: agents
tags: [agents, multi-agent, a2a, mcp, typescript]
takeaways:
  - "An agent publishes a card at /.well-known/agent-card.json listing its skills, interfaces, protocol versions and auth schemes."
  - "Sending a message returns either a direct message or a task; tasks move through states, and input-required and auth-required pause them until the client acts."
  - "Use MCP to give one agent tools and data, and A2A when the other side is an agent you don't control that does work on its own."
sources:
  - title: "Agent2Agent (A2A) Protocol Specification"
    publisher: A2A Project (Linux Foundation)
    url: https://a2a-protocol.org/latest/specification/
  - title: "Announcing the Agent2Agent Protocol (A2A)"
    publisher: Google for Developers Blog
    url: https://developers.googleblog.com/en/a2a-a-new-era-of-agent-interoperability/
  - title: "A year of open collaboration: Celebrating the anniversary of A2A"
    publisher: Google Open Source Blog
    url: https://opensource.googleblog.com/2026/04/a-year-of-open-collaboration-celebrating-the-anniversary-of-a2a.html
  - title: "A2A Protocol Surpasses 150 Organizations, Lands in Major Cloud Platforms, and Sees Enterprise Production Use in First Year"
    publisher: The Linux Foundation
    url: https://www.linuxfoundation.org/press/a2a-protocol-surpasses-150-organizations-lands-in-major-cloud-platforms-and-sees-enterprise-production-use-in-first-year
  - title: "Linux Foundation Launches the Agent2Agent Protocol Project to Enable Secure, Intelligent Communication Between AI Agents"
    publisher: The Linux Foundation
    url: https://linuxfoundation.org/press/linux-foundation-launches-the-agent2agent-protocol-project-to-enable-secure-intelligent-communication-between-ai-agents
further:
  - title: "A2A project on GitHub"
    publisher: GitHub (a2aproject)
    url: https://github.com/a2aproject/A2A
---

The Agent2Agent protocol (A2A) began as a Google announcement in April 2025 and moved to the Linux Foundation in June 2025. In March 2026 it reached **1.0, its first stable specification**. If you build agents that call other teams' agents, or you're asked to expose one, this is the version to target.

This post walks through the protocol as the 1.0 spec defines it: discovery, messages and tasks, the state machine a client has to handle, streaming and push, and where it sits next to MCP. Early tutorials used method names such as `message/send` and `tasks/get`. 1.0 renamed the operations, so check which version a library implements.

## The shape of the protocol

A2A is a client-server protocol between two agents. The **client** is the agent (or app) that wants work done. The **remote agent** does it, using whatever model, tools and memory it likes. Nothing about its internals is exposed. The original announcement framed this as letting agents collaborate "in their natural, unstructured forms" rather than reducing them to tools.

The same operations are defined once and mapped to three bindings:

| Operation | JSON-RPC method | HTTP+JSON |
|---|---|---|
| Send message | `SendMessage` | `POST /message:send` |
| Send streaming message | `SendStreamingMessage` | `POST /message:stream` |
| Get task | `GetTask` | `GET /tasks/{id}` |
| List tasks | `ListTasks` | `GET /tasks` |
| Cancel task | `CancelTask` | `POST /tasks/{id}:cancel` |
| Subscribe to task | `SubscribeToTask` | `POST /tasks/{id}:subscribe` |

There's also a gRPC binding with the same names, plus operations to manage push notification configs and fetch an extended agent card after authentication.

## Discovery: the agent card

Every A2A server publishes a JSON **agent card** at `https://{domain}/.well-known/agent-card.json`. The required fields are:

- `name`, `description` and `version`.
- `supportedInterfaces`: an ordered list, preferred first. Each entry has a `url`, a `protocolBinding` (`JSONRPC`, `GRPC` or `HTTP+JSON`) and a `protocolVersion`.
- `capabilities`: whether it supports `streaming` and `pushNotifications`.
- `skills`: each with `id`, `name`, `description`, `tags`, and optional `examples` and input or output modes.
- `defaultInputModes` and `defaultOutputModes`: media types such as `text/plain`.

`securitySchemes` describes how to authenticate, using the same scheme types as OpenAPI. The 1.0 release also brought **signed agent cards**, so a client can check a card's identity cryptographically before trusting what it claims.

Because interfaces carry their own `protocolVersion`, one agent can advertise 0.3 and 1.0 endpoints side by side while clients migrate. Clients send an `A2A-Version` header on every request, and an agent that doesn't support that version must answer with a `VersionNotSupportedError`.

## Messages, tasks and artifacts

The unit of communication is a **message** with a `role` (`ROLE_USER` from the client, `ROLE_AGENT` from the agent), a `messageId` and one or more **parts**. A part holds exactly one of `text`, `raw` bytes, a `url` or structured `data`, with an optional `mediaType`.

Sending a message returns **exactly one** of two things:

- a **message**, for a quick, direct answer, or
- a **task**, when the work has a lifecycle the client needs to follow.

A task has a server-generated `id`, a `contextId` that groups related tasks and messages into one conversation, a `status` and, when done, **artifacts**. Artifacts are the outputs, made of parts like messages.

### The states a client must handle

| Kind | States |
|---|---|
| In progress | `TASK_STATE_SUBMITTED`, `TASK_STATE_WORKING` |
| Interrupted | `TASK_STATE_INPUT_REQUIRED`, `TASK_STATE_AUTH_REQUIRED` |
| Terminal | `TASK_STATE_COMPLETED`, `TASK_STATE_FAILED`, `TASK_STATE_CANCELED`, `TASK_STATE_REJECTED` |

The interrupted states are what make A2A more than an RPC call. The remote agent can stop and ask a question (input required), or ask for credentials it doesn't have (auth required). The client answers by sending another message with the same `taskId`.

## A minimal client

This client uses the HTTP+JSON binding and Node's built-in `fetch`. It finds the interface, sends a message, and polls until the task finishes or needs the caller.

```js
const TERMINAL = new Set(['TASK_STATE_COMPLETED', 'TASK_STATE_FAILED', 'TASK_STATE_CANCELED', 'TASK_STATE_REJECTED'])
const INTERRUPTED = new Set(['TASK_STATE_INPUT_REQUIRED', 'TASK_STATE_AUTH_REQUIRED'])

export async function discover(origin) {
  const card = await (await fetch(new URL('/.well-known/agent-card.json', origin))).json()
  const iface = card.supportedInterfaces.find((i) => i.protocolBinding === 'HTTP+JSON')
  if (!iface) throw new Error(`${card.name} has no HTTP+JSON interface`)
  return { card, base: iface.url.replace(/\/$/, ''), version: iface.protocolVersion }
}

export async function ask(agent, text, { token, contextId } = {}) {
  const headers = { 'Content-Type': 'application/a2a+json', 'A2A-Version': agent.version }
  if (token) headers.Authorization = `Bearer ${token}`
  const call = async (path, init = {}) => {
    const res = await fetch(agent.base + path, { ...init, headers })
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`)
    return res.json()
  }

  const reply = await call('/message:send', {
    method: 'POST',
    body: JSON.stringify({
      message: { role: 'ROLE_USER', messageId: crypto.randomUUID(), contextId, parts: [{ text }] },
      configuration: { acceptedOutputModes: ['text/plain', 'application/json'], returnImmediately: true },
    }),
  })
  if (reply.message) return { done: true, message: reply.message }

  let task = reply.task
  for (let wait = 500; !TERMINAL.has(task.status.state); wait = Math.min(wait * 2, 8000)) {
    if (INTERRUPTED.has(task.status.state)) return { done: false, task }
    await new Promise((r) => setTimeout(r, wait))
    task = await call(`/tasks/${encodeURIComponent(task.id)}`)
  }
  return { done: true, task }
}
```

`returnImmediately: true` asks the server to return as soon as the task exists, instead of holding the request open until it finishes. I tested this client against a small mock server written to the spec's shapes, not against a production agent, so treat it as a starting point. For real use, prefer one of the official SDKs.

## Streaming and push

Polling is the simplest option, and it's wasteful for long tasks. A2A offers two better ones, which an agent advertises in its card:

- **Streaming** (`SendStreamingMessage`, over Server-Sent Events). The stream starts with the task, then sends `TaskStatusUpdateEvent`s and `TaskArtifactUpdateEvent`s. Artifact updates can arrive in chunks, using `append` and `lastChunk`. The stream closes when the task reaches a terminal state. If the answer is a direct message, the stream carries that one message and closes. `SubscribeToTask` reattaches to a running task after a dropped connection.
- **Push notifications**, for work that takes hours. The client registers a webhook, and the agent POSTs updates to it. Your webhook is now an endpoint the agent calls, so authenticate those calls the way the agent's card and the spec describe, and treat their contents as untrusted input.

## A2A or MCP?

Both are now Linux Foundation projects, and the A2A project calls them complementary. The practical rule:

- **MCP** connects *one* agent to tools and data. The model decides when to call a tool, the call is usually quick, and the tool has no goals of its own.
- **A2A** connects an agent to *another agent*, often another team's or company's. That agent plans its own steps, may run for a long time, may ask questions back, and owns its own tools and credentials.

If the "other side" is a deterministic function, wrapping it as an A2A agent adds a task lifecycle you don't need. If the other side is a system that has to keep running and negotiate, squeezing it into an MCP tool call loses the states that make the exchange safe.

## Pitfalls

- **Version drift.** Libraries and blog posts written for 0.2 or 0.3 use old method names and field shapes. Pin a spec version and read the `protocolVersion` in the card.
- **Trusting the card.** A card is a claim. Fetch it over HTTPS, verify signatures where offered, and allow-list the agents you call.
- **Treating artifacts as instructions.** Output from a remote agent is untrusted text. Don't pass it straight into your own agent's tool calls without the same guards you'd use for web content.
- **Forgetting the interrupted states.** A client that only waits for "completed" will hang on input-required forever. Surface those states to a human or to the calling agent.

## In short

A2A gives agents a shared way to find each other (agent cards), hand off work (messages that become tasks), and follow it (states, streaming and push). Use MCP when an agent needs a tool. Use A2A when it needs a colleague.
