---
title: "Giving AI agents their own identity: delegation, scopes and audit with OAuth"
dek: "Agents now get email addresses and directory entries. Here is how to model an agent as a principal, let it act for a user without borrowing their credentials, and keep every action traceable, using OAuth token exchange and the MCP authorization rules."
date: 2026-12-11
topic: agents
tags: [agents, oauth, identity, mcp, security]
takeaways:
  - "Give each agent its own identity and an accountable human sponsor; never let it run on a person's credentials."
  - "Use OAuth 2.0 Token Exchange (RFC 8693) for delegation: the token keeps the user as subject and names the agent in the act claim."
  - "MCP servers must validate that tokens were issued for them and must not pass tokens through to other APIs."
sources:
  - title: "Authorization (Model Context Protocol specification, 2025-06-18)"
    publisher: Model Context Protocol
    url: https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization
  - title: "RFC 8693: OAuth 2.0 Token Exchange"
    publisher: IETF / RFC Editor
    url: https://www.rfc-editor.org/rfc/rfc8693
  - title: "RFC 8707: Resource Indicators for OAuth 2.0"
    publisher: IETF / RFC Editor
    url: https://www.rfc-editor.org/rfc/rfc8707.html
  - title: "Overview of agent identities in Microsoft Entra"
    publisher: Microsoft Learn
    url: https://learn.microsoft.com/en-us/entra/agent-id/agent-identities
  - title: "Google looks to close AI agent gap with Gemini 'minis' virtual co-workers"
    publisher: CNBC
    url: https://www.cnbc.com/2026/12/09/google-gemini-minis-ai-agents.html
further:
  - title: "Plan your agent identity architecture"
    publisher: Microsoft Learn
    url: https://learn.microsoft.com/en-us/entra/agent-id/how-to-plan-agent-identity-architecture
  - title: "RFC 9728: OAuth 2.0 Protected Resource Metadata"
    publisher: IETF
    url: https://datatracker.ietf.org/doc/html/rfc9728
---

This week Google gave its Workspace agents, called "minis", their own corporate email addresses and calendars. Microsoft already models agents as first-class identities in Entra, each created from a blueprint and assigned a human sponsor. The direction is clear: agents are becoming principals in the directory, not features hiding behind a user's login.

That is good news for security, but only if you design the identity model deliberately. This post covers the three questions every agent platform has to answer: **who is the agent, whose authority is it using, and how do we prove afterwards what it did?**

## Anti-pattern: the agent borrows your credentials

The easiest way to give an agent access is to hand it a user's API key or session token. It works on day one and fails every security review afterwards:

- The agent can do **everything** the user can, not just the task at hand.
- Logs show the **user** did it. You cannot tell agent actions from human ones.
- Revoking the agent means rotating the user's credentials.
- If the agent is tricked by prompt injection, the attacker inherits the user's full access.

## Model the agent as a principal

Give every agent (or every agent *type*, with instances under it) its own identity in your identity provider: a service principal, a workload identity, or a dedicated agent identity where your IdP supports one. Record:

- **A sponsor**: the human accountable for it. Microsoft's Entra Agent ID makes this an explicit field.
- **Its own credentials**, ideally short-lived and issued from a workload identity (federated credentials, managed identity) rather than a long-lived secret in an environment variable.
- **Its own permissions**, granted for the tasks it performs, reviewed like any service account.

## Two modes of acting

An agent either acts **as itself** (a nightly job that triages the support queue) or **on behalf of a user** (an assistant that books meetings in your calendar). These need different tokens.

**Acting as itself** is ordinary OAuth client credentials. The token's subject is the agent.

**Acting on behalf of a user** is delegation. The standard tool is **OAuth 2.0 Token Exchange (RFC 8693)**. The agent presents the user's token as the `subject_token` and its own token as the `actor_token`, and the authorization server issues a new token in which the user is the subject and the agent appears in the `act` claim:

```http
POST /oauth2/token HTTP/1.1
Host: auth.example.com
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:token-exchange
&subject_token=eyJ...user...
&subject_token_type=urn:ietf:params:oauth:token-type:access_token
&actor_token=eyJ...agent...
&actor_token_type=urn:ietf:params:oauth:token-type:access_token
&resource=https://calendar.internal.example.com
&scope=calendar.events.write
```

The resulting token carries both identities:

```json
{
  "iss": "https://auth.example.com",
  "aud": "https://calendar.internal.example.com",
  "sub": "priya@example.com",
  "scope": "calendar.events.write",
  "act": { "sub": "agent:meeting-scheduler" },
  "exp": 1766400000
}
```

RFC 8693 distinguishes this **delegation** from **impersonation**, where no actor token is sent and the issued token has no `act` claim. For agents, insist on delegation: downstream services and audit logs can then see that an agent acted, which agent, and for whom. The authorization server can also check a `may_act` claim to decide whether this agent is allowed to act for this user at all.

Notice the `scope` and `resource`. The exchanged token should be **narrower** than the user's: only the scopes the task needs, only for the one API, for minutes rather than hours.

## The MCP rules are worth copying

If your agents call tools through the Model Context Protocol, the MCP authorization specification already encodes several of these practices for HTTP transports:

- The MCP server is an **OAuth 2.1 resource server** and must publish **Protected Resource Metadata** (RFC 9728) so clients can discover its authorization server.
- Clients **must** send the `resource` parameter (RFC 8707) naming the MCP server in both authorization and token requests, so tokens are bound to one audience.
- Servers **must** validate that a token was issued specifically for them, and **must not** accept or pass through any other token. If the MCP server calls an upstream API, it gets a **separate** token for that API.
- PKCE is mandatory, and authorization servers should issue short-lived access tokens.

The token-passthrough ban is the important one for agents. An MCP server that forwards the token it received to some other API turns itself into a confused deputy: the downstream service trusts a token that was never meant for it.

## Audit: make every action attributable

With delegated tokens in place, logging becomes straightforward. Record, for every tool call or API action:

```json
{
  "time": "2026-12-11T09:14:03Z",
  "agent": "agent:meeting-scheduler",
  "agent_instance": "run-7f3a",
  "on_behalf_of": "priya@example.com",
  "tool": "calendar.create_event",
  "resource": "https://calendar.internal.example.com",
  "decision": "allowed",
  "approval": "user-tap",
  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736"
}
```

Include the trace ID from your agent runtime so you can connect an action back to the model call and prompt that caused it. When something goes wrong, this is the record that tells you whether a person or an agent did it, and why.

## A checklist

1. **One identity per agent type**, with instances distinguishable in logs, and a named human sponsor.
2. **No shared user credentials.** Agents get their own short-lived credentials.
3. **Delegation via token exchange**, with the user as subject and the agent in `act`.
4. **Least privilege per task**: narrow scopes, single audience, short expiry.
5. **Human approval for consequential actions** (sending, paying, deleting), recorded in the audit log.
6. **No token passthrough** between services, MCP or otherwise.
7. **Lifecycle management**: create, review and decommission agent identities like any other account. An unused agent with live credentials is an open door.

Agents with email addresses will make identity teams busier in 2027. The tools to do it properly already exist; the work is to use them before the shortcuts become habits.
