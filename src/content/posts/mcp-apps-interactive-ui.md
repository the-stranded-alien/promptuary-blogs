---
title: "MCP Apps explained: how tools return interactive UI, and the security model that makes it safe"
dek: "MCP Apps is the first official MCP extension: a tool can point to an HTML interface that the host renders inside the conversation. This post explains the moving parts (ui:// resources, tool metadata, a sandboxed iframe, JSON-RPC over postMessage), how to design a UI-backed tool, and what hosts and servers must do to keep it safe."
date: 2026-01-28
topic: agents
tags: [mcp, agents, ui, security, web]
takeaways:
  - "A tool declares a UI with _meta.ui.resourceUri pointing at a ui:// resource; the host fetches that HTML and renders it in a sandboxed iframe next to the tool result."
  - "The UI talks to the host with ordinary MCP JSON-RPC over postMessage, so it can call server tools and update the model's context through a channel the host can log and gate."
  - "Pre-declared templates, iframe sandboxing, auditable messages and user approval for UI-initiated tool calls are the security layers; servers must still return a text fallback."
sources:
  - title: "MCP Apps - Bringing UI Capabilities To MCP Clients"
    publisher: Model Context Protocol blog
    url: https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/
  - title: "MCP Apps: Extending servers with interactive user interfaces"
    publisher: Model Context Protocol blog
    url: https://blog.modelcontextprotocol.io/posts/2025-11-21-mcp-apps/
  - title: "ext-apps: MCP Apps SDK and specification"
    publisher: modelcontextprotocol on GitHub
    url: https://github.com/modelcontextprotocol/ext-apps
---

Until recently, an MCP tool could only return text and structured data. That's fine for "what's the weather" and awkward for everything else: a chart rendered as JSON, a form described in prose, a 200-row table the model has to summarize because the user can't scroll it. The proposal that led to MCP Apps put it plainly: servers were "limited to exchanging text and structured data with hosts", which left each host to invent its own rendering.

**MCP Apps**, announced as the first official MCP extension in January 2026, lets a tool return an interactive interface that "render[s] directly in the conversation". It builds on community work (MCP-UI) and on OpenAI's Apps SDK, which already used MCP underneath. At launch, the MCP blog listed support in Claude (web and desktop), Goose, VS Code Insiders, and ChatGPT (rolling out).

## The moving parts

```text
tool definition ──_meta.ui.resourceUri──▶ ui://charts/interactive   (an HTML resource on the server)
        │                                          │
  tools/call result                         host fetches + renders
        │                                          ▼
        └──────── data ─────────▶  sandboxed iframe in the conversation
                                    ▲          │
                                    └─ JSON-RPC over postMessage ─┘  (host relays to the server)
```

1. **UI resources.** The server exposes HTML/JavaScript as ordinary MCP resources under the `ui://` scheme.
2. **Tool metadata.** A tool links to its interface with `_meta.ui.resourceUri`, for example `ui://charts/interactive`. The original proposal wrote this as a `"ui/resourceUri"` key; check the current spec in the `ext-apps` repository for the exact form your SDK version uses.
3. **Rendering.** When the tool runs, the host fetches the resource and shows it in a **sandboxed iframe** inside the conversation, passing it the tool's result.
4. **Communication.** The UI and host exchange **MCP JSON-RPC messages over `postMessage`**. No new protocol: the same message format as the rest of MCP.
5. **Calling back.** Through the SDK's `App` class (`@modelcontextprotocol/ext-apps`), the UI can call server tools (`callServerTool`), receive results (`ontoolresult`) and update the model's context (`updateModelContext`), so what the user does in the UI can inform the model's next turn.

## Why pre-declared templates matter

The proposal made a deliberate choice: UI templates are **declared up front** as resources and referenced from tool metadata, not generated inside each tool result. That gives hosts three things:

- **Review before render.** The host can fetch and inspect the HTML before any tool runs, and block what it doesn't trust.
- **Caching.** Static templates are separate from dynamic data, so the template loads once and each call only sends data.
- **A stable surface.** A server can't swap in a different interface per call to surprise the user or the host's checks.

## Designing a UI-backed tool

Pick UI where the interaction is the point, not where text would do:

- **Exploring data:** charts with hover and zoom, sortable tables, maps.
- **Structured input:** a form with validation for a multi-field request, a date and seat picker, a diff the user approves line by line.
- **Confirmation of consequential actions:** show exactly what will be booked, sent or charged, with an explicit button.

And keep the model in the loop:

- **Return a meaningful text result too.** The proposal asks servers to keep a text-only fallback for hosts without UI support, and the model needs that text to reason about what happened anyway.
- **Report user actions back.** When the user filters a table or picks an option, update the model's context with a concise summary ("user selected the 09:40 flight, seat 14C"), not the whole UI state.
- **Keep the tool's real work in tools.** Buttons in the UI should call your server's tools, so the same authorization, validation and idempotency apply whether the model or the user triggered the action.

A sketch of the UI side, using the SDK names from the announcement (check the SDK docs for exact signatures):

```js
import { App } from "@modelcontextprotocol/ext-apps";

const app = new App();
app.ontoolresult = (result) => renderFlights(result.structuredContent.flights);

async function choose(flight) {
  const res = await app.callServerTool("book_flight", { flight_id: flight.id });  // host may ask the user first
  app.updateModelContext(`User booked ${flight.number} at ${flight.departs}.`);
  showConfirmation(res);
}
```

## The security model

A tool that ships HTML into your chat client is a new attack surface, and the extension stacks several layers against it, which the announcement describes as defence in depth against malicious servers:

| Layer | What it prevents |
|---|---|
| **Sandboxed iframe** with restricted permissions | UI code touching the host page, its cookies or other conversations |
| **Pre-declared templates** the host can review | Arbitrary, per-call HTML the host never saw |
| **JSON-RPC over `postMessage`**, loggable by the host | Hidden side channels between UI and server |
| **User approval** for UI-initiated tool calls | A UI quietly triggering actions on the user's behalf |

What remains the server's and host's job:

- **Servers:** treat every UI-initiated call as untrusted input. Validate, authorize and rate-limit exactly as you would a model-initiated call. Don't embed secrets in templates, since everything in the HTML is visible to the host and the user.
- **Hosts:** keep the iframe sandbox strict, decide which servers may render UI at all, and make UI-originated actions visible in the conversation.
- **Everyone:** remember prompt injection. Content rendered in the UI, such as an email body or a web page, is still untrusted, and anything the UI pushes into model context through `updateModelContext` is model input.

## In short

MCP Apps lets a tool point at a `ui://` HTML resource that hosts render in a sandboxed iframe. The UI talks to the host with standard MCP JSON-RPC over `postMessage`, so it can call tools and update the model's context. Use it where interaction is the point, always return a text fallback, route every action through your normal tools, and rely on the layered model of pre-declared templates, sandboxing, auditable messages and user approval, plus your own server-side checks.
