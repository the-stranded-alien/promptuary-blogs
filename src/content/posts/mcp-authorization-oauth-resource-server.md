---
title: "Securing a remote MCP server with OAuth: discovery, audience-bound tokens and no passthrough"
dek: "A remote MCP server is an OAuth resource server, and most of the security comes down to a few checks on every request. Here is the discovery flow a client follows, the token validation a server must do (with runnable code), why passing the user's token through to upstream APIs is forbidden, and how scope step-up keeps tokens small."
date: 2026-09-07
topic: security
tags: [mcp, oauth, security, agents, api-design]
takeaways:
  - "An MCP server advertises its authorization server through Protected Resource Metadata and a WWW-Authenticate challenge; clients discover everything else from there."
  - "Validate every request's token: signature with a pinned algorithm, issuer, expiry, and above all audience; a token issued for another API must be rejected."
  - "Never forward the client's token upstream: get a separate token for each downstream API, and ask for more scope only when a tool needs it."
sources:
  - title: "Authorization (protocol revision 2025-11-25)"
    publisher: Model Context Protocol specification
    url: https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization
  - title: "Security Best Practices"
    publisher: Model Context Protocol specification
    url: https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices
  - title: "RFC 9728: OAuth 2.0 Protected Resource Metadata"
    publisher: IETF
    url: https://datatracker.ietf.org/doc/html/rfc9728
  - title: "RFC 8707: Resource Indicators for OAuth 2.0"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc8707.html
---

A local MCP server runs as a subprocess and takes its credentials from the environment. A **remote** MCP server sits on the internet behind HTTP and acts for many users, so it needs real authorization. The MCP specification uses OAuth 2.1 for this. The server is an OAuth **resource server**, the MCP client is an OAuth **client**, and a separate (or co-hosted) **authorization server** signs users in and issues tokens.

The spec has a lot of MUSTs. This post focuses on the ones that decide whether your server is actually secure, with code for the server side.

## How a client finds out what to do

A client doesn't need to be preconfigured for every server. The flow starts with a failed request:

1. The client calls the MCP endpoint without a token. The server replies `401` with a challenge:

   ```http
   HTTP/1.1 401 Unauthorized
   WWW-Authenticate: Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp",
                            scope="notes:read"
   ```

2. The client fetches that **Protected Resource Metadata** document (RFC 9728). It names the authorization server(s) in `authorization_servers`. If the header is missing, the client falls back to well-known URIs.
3. The client fetches the authorization server's metadata (RFC 8414 or OpenID Connect discovery) to find its endpoints and check that PKCE is supported. The 2025-11-25 revision says clients must refuse to proceed if `code_challenge_methods_supported` is absent.
4. The client identifies itself. The current revision prefers **Client ID Metadata Documents**, where the `client_id` is an HTTPS URL pointing to the client's metadata. Pre-registration and Dynamic Client Registration remain options.
5. It runs the authorization code flow with **PKCE (S256)** and the **`resource` parameter** (RFC 8707) set to the MCP server's canonical URI, such as `https://mcp.example.com/mcp`, in both the authorization and token requests.
6. It sends the token as `Authorization: Bearer …` on **every** request, never in a query string.

The `resource` parameter matters most. It asks the authorization server to issue a token **for this server only**, usually recorded in the token's `aud` (audience) claim.

## What the server must check on every request

The spec says MCP servers must validate tokens per OAuth 2.1, must check that each token "was issued specifically for them as the intended audience", and must return `401` for invalid or expired tokens. Here is a compact implementation with PyJWT, for an authorization server that issues JWT access tokens:

```python
import jwt

RESOURCE = "https://mcp.example.com/mcp"
ISSUER = "https://auth.example.com"
METADATA = "https://mcp.example.com/.well-known/oauth-protected-resource/mcp"
TOOL_SCOPES = {"search_notes": {"notes:read"}, "delete_note": {"notes:write"}}

def challenge(status, **params):
    attrs = ", ".join(f'{k}="{v}"' for k, v in {"resource_metadata": METADATA, **params}.items())
    return status, {"WWW-Authenticate": f"Bearer {attrs}"}

def authorize(headers, tool, public_key):
    auth = headers.get("Authorization", "")
    if not auth.startswith("Bearer "):
        return challenge(401, scope="notes:read")
    try:
        claims = jwt.decode(auth[7:], public_key, algorithms=["RS256"],
                            audience=RESOURCE, issuer=ISSUER,
                            options={"require": ["exp", "aud", "iss", "sub"]})
    except jwt.InvalidTokenError as e:
        return challenge(401, error="invalid_token", error_description=type(e).__name__)
    granted = set(claims.get("scope", "").split())
    if not TOOL_SCOPES[tool] <= granted:
        return challenge(403, error="insufficient_scope",
                         scope=" ".join(sorted(granted | TOOL_SCOPES[tool])))
    return 200, {"user": claims["sub"]}
```

I tested it with a throwaway signing key standing in for the authorization server:

| Request | Result |
|---|---|
| No token | `401`, challenge with `resource_metadata` and `scope="notes:read"` |
| Valid token, read tool | `200` |
| Valid signature, but `aud` is another API | `401 invalid_token` (InvalidAudienceError) |
| Expired | `401 invalid_token` (ExpiredSignatureError) |
| Signed by a different key | `401 invalid_token` (InvalidSignatureError) |
| Read scope, calling the write tool | `403 insufficient_scope`, `scope="notes:read notes:write"` |

The details that matter:

- **Pin the algorithm list.** Never accept whatever `alg` the token header claims.
- **Require the claims.** If `aud` or `exp` is missing, the library has nothing to check.
- **Check the audience every time.** A token your users got for some other API, signed by the same identity provider, is otherwise perfectly valid. Without the audience check, any service that can obtain your users' tokens can use your MCP server as them.
- In production, fetch the public keys from the authorization server's JWKS endpoint and cache them. If tokens are opaque, use the authorization server's introspection endpoint and apply the same checks to its answer.

## Never pass the token through

Many MCP servers wrap another API, such as a ticket system, a code host or a database service. The tempting shortcut is to forward the user's bearer token to that API. The spec forbids it: an MCP server "MUST NOT pass through the token it received from the MCP client." The security best practices document gives the reasons:

- **It bypasses controls.** Rate limits, validation and monitoring tied to the token's audience no longer apply.
- **It breaks accountability.** Downstream logs show the wrong caller, and the MCP server can't tell clients apart.
- **It widens the blast radius.** A token accepted by several services lets an attacker who compromises one reach the others.

The correct pattern: the MCP server is a *client* of the upstream API, with its own OAuth registration, and holds a separate upstream token for each user, stored server-side and keyed to the authenticated user.

If your server proxies to a third-party authorization server using a single static client ID, read the spec's **confused deputy** section closely. With dynamic client registration and a consent cookie at the third party, an attacker can register a client with their own redirect URI and get a user's code without a consent screen. The fix is a per-client consent page on *your* server before forwarding, plus exact redirect URI matching and single-use `state`.

## Scopes: small first, step up when needed

Broad tokens are a gift to whoever steals one. The spec's guidance:

- Challenge with the **minimum** scope for the request (`scope="notes:read"`) rather than every scope you support.
- When a tool needs more, return `403` with `error="insufficient_scope"` and the needed scopes. The client then runs a **step-up** authorization for a new token, as in the last row of the table.
- Clients should cap retries so a denied scope doesn't loop.

Map scopes to tools deliberately. A read-only scope that can't call any write tool caps the damage a prompt-injected agent can do with that token.

## Sessions are not authentication

Streamable HTTP has an `Mcp-Session-Id` header. Don't let it stand in for the token. The best practices say servers that implement authorization must verify **all** inbound requests and must not use sessions for authentication. Session IDs must be unguessable, and should be bound to the user, for example by keying any queued data as `<user_id>:<session_id>` with the user ID taken from the validated token.

## A checklist for a remote MCP server

- Serve Protected Resource Metadata and return `401` with `WWW-Authenticate` and `resource_metadata`.
- Validate every token: signature with pinned algorithms, issuer, expiry and **audience equal to your canonical URI**.
- Return `403 insufficient_scope` with the scopes needed, and map scopes to tools.
- Never forward client tokens upstream; hold separate upstream tokens per user.
- Treat session IDs as routing, not identity.
- Keep tokens out of URLs and logs, and keep access tokens short-lived.

## In short

A remote MCP server is an OAuth resource server, and its security comes down to a few strict checks on every request: the right signer, unexpired, and issued for *this* server. Discovery through Protected Resource Metadata lets any client find your authorization server. Separate upstream tokens and step-up scopes keep each token's power small.
