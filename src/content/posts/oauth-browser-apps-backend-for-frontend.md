---
title: "OAuth for single-page apps: why the Backend-for-Frontend pattern keeps tokens out of the browser"
dek: "Where should a React or Vue app keep its OAuth tokens? The IETF's best practice for browser-based apps, now RFC 10017, answers that no browser storage is safe from malicious JavaScript, and recommends a Backend-for-Frontend for anything sensitive. This post explains why, how a BFF works, and the cookie and CSRF rules it has to follow."
date: 2026-08-26
topic: security
tags: [oauth, security, spa, authentication, web]
takeaways:
  - "Code injected into your origin can use any token the browser can reach, and can even start a fresh authorization flow, so careful token storage alone doesn't protect an SPA."
  - "A Backend-for-Frontend is a confidential OAuth client on the server: it holds the tokens, gives the browser only a hardened session cookie, and proxies API calls. RFC 10017 strongly recommends it for business and sensitive apps."
  - "BFF cookies must be Secure and HttpOnly, should be SameSite=Strict with a __Host-Http- prefix, and the BFF must defend against CSRF; every flow uses the authorization code grant with PKCE."
sources:
  - title: "RFC 10017: OAuth 2.0 for Browser-Based Applications"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc10017.html
  - title: "RFC 9700: Best Current Practice for OAuth 2.0 Security"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc9700.html
  - title: "draft-ietf-oauth-browser-based-apps (document history)"
    publisher: IETF Datatracker
    url: https://datatracker.ietf.org/doc/draft-ietf-oauth-browser-based-apps/
---

For years, the standard advice for single-page apps was "use the authorization code flow with PKCE, then keep the access token in memory". It's better than the old implicit flow, but it leaves a question unanswered: what happens when attacker JavaScript runs in your page? The IETF's best current practice for browser apps, published as **RFC 10017** in August 2026 after many drafts, answers it directly, and the answer changes how you should design authentication for any SPA that handles sensitive data.

## The threat model: code in your origin

Cross-site scripting, a compromised npm dependency or a hijacked third-party script all give an attacker the same thing: **code running in your application's origin, with your application's privileges.** RFC 10017 works through what such code can do, and the uncomfortable conclusion is that **token storage choices don't save you**:

- Tokens in `localStorage` or `sessionStorage` can simply be read.
- Tokens held in memory, a closure or a Web Worker are harder to steal directly, but the attacker can **run a new authorization flow** (for example in a hidden iframe), using the user's live session at the authorization server, and get a **fresh set of tokens** of their own. As the document puts it, even storage that completely isolates the tokens "does not prevent the attacker from running a new flow".
- Sender-constrained tokens (DPoP) don't stop this either: the attacker binds the new tokens to *their* key.
- And whatever the storage, attacker code can make API calls *through* the user's browser while the page is open.

So the question isn't where to hide the token in the browser. It's **whether the browser should hold tokens at all.**

## Three architectures, in order of security

RFC 10017 describes three patterns:

1. **Backend-for-Frontend (BFF).** A server-side component is the OAuth client. It runs the flow, holds access and refresh tokens, and gives the browser only a session cookie. The SPA calls the BFF, which attaches the token and forwards the request to the API. **Tokens never reach the browser.**
2. **Token-mediating backend.** A backend runs the flow and keeps the refresh token, but hands the *access token* to the browser, which calls APIs directly. Simpler than a full proxy, but the access token is exposed.
3. **Browser-based OAuth client.** The SPA does everything itself as a public client. It is exposed to every attack in the document.

The recommendation is explicit: a BFF is "strongly recommended for business applications, sensitive applications, and applications that handle personal data." Consider the token-mediating pattern only after deciding a BFF isn't viable, and keep the pure browser client for low-risk cases.

A BFF doesn't make XSS harmless. Attacker code can still send requests through the user's session while the page is open. What it prevents is the attacker **taking tokens away** and using them later, from anywhere, for as long as they stay valid. That's the difference between a session hijack that ends when the tab closes and a long-lived account compromise.

## How a BFF works

```text
Browser (SPA)  ──cookie──▶  BFF (same site)  ──Bearer token──▶  APIs
                              │
                              └── OAuth confidential client: code flow + PKCE,
                                  stores access/refresh tokens server-side
```

1. The SPA sends the user to `/bff/login`. The BFF starts an authorization code flow with PKCE.
2. The authorization server redirects back to the BFF's callback. The BFF exchanges the code using its **client credentials**: it's a confidential client, unlike a browser app.
3. The BFF stores the tokens (in a server-side session, or encrypted in the cookie itself) and sets a session cookie.
4. The SPA calls `/bff/api/...`. The BFF looks up the session, refreshes the token if needed, and forwards the request with `Authorization: Bearer ...`.
5. Logout clears the BFF session and, ideally, revokes tokens.

## The cookie rules

Since the session cookie is now the credential, RFC 10017 specifies how to set it:

```http
Set-Cookie: __Host-Http-session=…; Secure; HttpOnly; SameSite=Strict; Path=/
```

- **`Secure`** and **`HttpOnly`**: MUST. HTTPS only, and unreadable from JavaScript.
- **`SameSite=Strict`**: SHOULD.
- **`Path=/`** and no **`Domain`** attribute: SHOULD, so the cookie stays on one host.
- **`__Host-Http-` prefix**: SHOULD. It marks the cookie as set over HTTP rather than by script, and, per the RFC, stops it being shared with subdomains, countering subdomain-based session hijacking and session fixation.
- **Encrypt** the cookie if tokens are stored inside it.

## CSRF: the price of cookies

Cookies are sent automatically, so a BFF **MUST** defend against cross-site request forgery. The document's options:

- **SameSite cookies**, enough only if no other application shares your site, since subdomain takeover can still be abused.
- **A required custom header** (for example `X-Requested-With: bff`) on every request. Cross-origin requests with a custom header trigger a CORS preflight, which the BFF won't approve for foreign origins. The BFF must reject requests without the header.
- **Same-origin deployment**, serving the SPA and BFF from the same origin, which also avoids preflights.
- **Anti-forgery tokens** or double-submit cookies, if your framework already provides them.

Use more than one: `SameSite=Strict` plus a required header is a common, robust combination.

## The flow rules that apply everywhere

Whatever architecture you choose, RFC 9700 (the general OAuth security BCP) and RFC 10017 agree:

- Use the **authorization code grant**. Clients "SHOULD NOT use the implicit grant".
- **PKCE** is required for public clients and recommended for confidential ones, including BFFs.
- Refresh tokens for public clients **MUST** be sender-constrained or rotated.
- The password grant **MUST NOT** be used.
- Redirect URIs are matched by **exact string**.

## When a BFF is overkill

A BFF adds a server, a session store and a proxy hop. For a low-risk app (public data, short-lived tokens with narrow scopes, no personal data), a well-built browser client with PKCE, in-memory tokens and a strict Content Security Policy may be acceptable. The document's ordering is the useful guide: the more sensitive the data, the further the tokens should stay from the browser.

## In short

Once attacker code runs in your origin, no browser storage keeps OAuth tokens safe, and it can mint fresh ones anyway. RFC 10017's answer is the Backend-for-Frontend: a confidential client on the server that holds the tokens and gives the browser only a `Secure`, `HttpOnly`, `SameSite=Strict`, `__Host-Http-` session cookie, backed by CSRF defenses. Use the code flow with PKCE everywhere, and keep tokens out of the browser for anything sensitive.
