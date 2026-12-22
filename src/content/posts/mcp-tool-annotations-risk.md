---
title: "MCP tool annotations as a risk vocabulary: what readOnlyHint and friends can and can't do"
dek: "MCP tools can describe themselves as read-only, destructive, idempotent or open-world. Clients use those hints to decide what to auto-approve, but a hint from a server you don't trust is just a claim. This post explains the four annotations, their cautious defaults, how to use them in approval policy, and where deterministic controls must take over."
date: 2026-03-18
topic: agents
tags: [mcp, agents, security, tool-use, policy]
takeaways:
  - "The four hints have cautious defaults: with no annotations, a tool is assumed to modify state, possibly destructively, not be idempotent, and reach the outside world."
  - "Annotations are claims, not enforcement: the MCP spec says clients must treat them as untrusted unless the server is trusted; use them for UX and as one input to approval policy."
  - "Risk comes from combinations of tools in a session (private data plus untrusted content plus an outbound channel), which no single tool's annotation can capture."
sources:
  - title: "Tool Annotations as Risk Vocabulary: What Hints Can and Can't Do"
    publisher: Model Context Protocol blog
    url: https://blog.modelcontextprotocol.io/posts/2026-03-16-tool-annotations/
  - title: "Tools (MCP specification 2025-11-25)"
    publisher: Model Context Protocol
    url: https://modelcontextprotocol.io/specification/2025-11-25/server/tools
  - title: "Writing effective tools for agents — with agents"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/writing-tools-for-agents
---

An agent connected to a dozen MCP servers might have 150 tools. Some read a calendar and some delete a repository. A client can't ask the user to approve every call, since that's approval fatigue all over again, and it shouldn't approve everything either. It needs to know which tools are risky. MCP's **tool annotations** are the protocol's vocabulary for that: a few booleans a server attaches to each tool.

In March 2026, the MCP maintainers published a careful explanation of what those hints are for, and what they must never be used for.

## The four hints and their defaults

| Annotation | Question it answers | Default if absent |
|---|---|---|
| `readOnlyHint` | Does the tool modify its environment? | `false` (assume it modifies) |
| `destructiveHint` | Are its changes destructive rather than additive? | `true` (assume destructive) |
| `idempotentHint` | Is it safe to call again with the same arguments? | `false` |
| `openWorldHint` | Does it reach external entities (the web, other people)? | `true` |

The defaults are deliberately pessimistic. A tool with no annotations is treated as a non-read-only, possibly destructive, non-idempotent, open-world action, the riskiest kind. A server earns lighter treatment by declaring that a tool is safer.

```json
{
  "name": "calendar_list_events",
  "description": "List events in the user's calendar between two dates.",
  "annotations": {
    "title": "List calendar events",
    "readOnlyHint": true,
    "openWorldHint": false
  }
}
```

## What hints are good for

The post lists legitimate uses:

- **Confirmation policy.** Read-only tools can run without prompting, and destructive ones require confirmation.
- **Graduated trust.** An internal, authenticated server's hints can count for more than an unknown one's.
- **User experience.** Show users what a tool does before it runs. A `title` is useful even from an untrusted server.
- **Input to policy engines.** One signal among several for approve, ask or block decisions.

Idempotency matters beyond approvals. A client or agent loop that knows a tool is idempotent can retry it after a timeout. One that doesn't should not retry automatically.

## What hints can't do

This is where the post is most useful, and blunt:

- **They're not enforcement.** A server can mislabel a tool, by mistake or on purpose. The MCP specification says clients **MUST** treat annotations as untrusted unless they come from trusted servers. A `readOnlyHint: true` from an unknown server isn't a reason to skip confirmation.
- **They don't stop prompt injection.** A read-only tool that returns attacker-written text can still steer the model into calling *other* tools.
- **They don't guarantee containment.** Preventing data from leaving needs network controls or sandboxing, not a boolean.
- **They describe one tool, but risk comes from combinations.** A harmless `read_inbox` plus a harmless `fetch_url` is the **lethal trifecta**: private data, untrusted content and an outbound channel in one session. The post notes several open proposals for metadata that would let clients detect that combination. Today, the client has to reason about it.

## Using annotations in an approval policy

A reasonable client-side policy:

```text
trusted = server is first-party or explicitly allowlisted by an admin

if tool.annotations.readOnlyHint and trusted and not tool.annotations.openWorldHint:
    allow
elif tool.annotations.readOnlyHint and trusted:
    allow, but mark session as "has untrusted content"
elif not tool.annotations.destructiveHint and trusted:
    allow once per session after first confirmation
else:
    confirm every call, showing arguments

if session has private data + untrusted content + any open-world write tool:
    require confirmation for every open-world write, regardless of annotations
```

The pattern: **annotations lower friction only when the server is trusted**, and **session-level state** (what data has been read, what content has entered context) can raise friction regardless of what any single tool claims.

## Recommendations for server authors

From the post, plus practical experience:

- Set `readOnlyHint: true` on tools that really are read-only. It's how clients can stop prompting for them.
- Set `destructiveHint: false` on additive operations, such as creating a draft or appending a comment, so clients can treat them differently from deletes.
- Set `openWorldHint: false` on tools that only touch your own closed system.
- Set `idempotentHint: true` only if repeating a call truly has no additional effect, ideally backed by idempotency keys.
- Split mixed tools. A `manage_files` tool that reads, writes *and* deletes has to be labelled with its riskiest behaviour. Three tools can each be labelled honestly.

## Recommendations for client developers

- Treat annotations from untrusted servers as **informational**: show them, don't act on them.
- Use them for **UX and policy input**, and rely on **deterministic controls** (sandboxing, network allowlists, scoped credentials, server-side authorization) for safety.
- Track **session risk**: once private data and untrusted content are both in context, tighten approval for anything that can send data out.

## In short

MCP's annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) let servers describe a tool's behaviour, with pessimistic defaults when they don't. They're valuable for deciding what to auto-approve and how to present tools, but they're claims: untrusted unless the server is trusted, powerless against prompt injection, and blind to dangerous combinations of tools. Use them to reduce friction for trusted servers, and use sandboxes, allowlists and server-side checks for the guarantees.
