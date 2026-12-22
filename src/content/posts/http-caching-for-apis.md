---
title: "HTTP caching for APIs: Cache-Control, ETags and stale-while-revalidate, done right"
dek: "Caching is the cheapest performance and cost win most APIs never take, usually because the headers are confusing or someone once leaked a private response through a CDN. This guide explains what each Cache-Control directive actually means per RFC 9111, how validation with ETags saves bandwidth, and safe defaults for public, private and personalised endpoints."
date: 2026-03-02
topic: engineering
tags: [http, caching, apis, cdn, performance]
takeaways:
  - "max-age is how long a response stays fresh; s-maxage overrides it for shared caches like CDNs; private keeps a response out of shared caches; no-store forbids storing it at all."
  - "no-cache doesn't mean 'don't cache': it means 'revalidate before every reuse', which with ETags turns repeat downloads into cheap 304 Not Modified responses."
  - "stale-while-revalidate lets caches serve a slightly stale response while refreshing in the background, hiding origin latency; key personalised responses carefully with Vary or keep them private."
sources:
  - title: "RFC 9111: HTTP Caching"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc9111.html
  - title: "RFC 9110: HTTP Semantics (ETag and conditional requests)"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc9110.html
  - title: "RFC 5861: HTTP Cache-Control Extensions for Stale Content"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc5861.html
---

APIs often send `Cache-Control: no-store` on everything, or nothing at all, and pay for it in origin load, bandwidth and latency. HTTP caching is well specified (RFC 9111 for caching, RFC 9110 for validators and conditional requests), and a handful of directives covers almost every API. The trouble is that their names are misleading.

## Two kinds of cache

- **Private caches** belong to one user: the browser's HTTP cache, or a mobile app's HTTP client cache.
- **Shared caches** serve many users: CDNs, reverse proxies and corporate proxies.

Most caching mistakes are about which kind may store a response. A personalised response in a shared cache is a data leak.

## What the directives actually mean

From RFC 9111:

| Directive | Meaning |
|---|---|
| `max-age=N` | The response becomes stale once it's older than N seconds |
| `s-maxage=N` | For **shared** caches, overrides `max-age`; shared caches must revalidate once it's stale |
| `private` | A shared cache "MUST NOT store the response"; a private cache may |
| `public` | Any cache may store it, even responses that normally wouldn't be cacheable |
| `no-cache` | The response "MUST NOT be used to satisfy any other request without forwarding it for validation and receiving a successful response" |
| `no-store` | Caches "MUST NOT store any part of either the immediate request or the response" |
| `stale-while-revalidate=N` (RFC 5861) | After it goes stale, caches may serve it for up to N more seconds while revalidating in the background |

The one people get wrong most is **`no-cache`**. It doesn't forbid caching. It forbids *reusing without checking*. Combined with a validator, that's often exactly what you want: always fresh, rarely a full download. When you mean "never store this", the directive is **`no-store`**. Even then, the RFC notes it is "not a reliable or sufficient mechanism" for privacy on its own: it's a request to caches, not a security control.

## Validation: ETags and 304s

Freshness avoids requests altogether. **Validation** makes the requests that do happen cheap. Send a validator with the response:

```http
HTTP/1.1 200 OK
Cache-Control: no-cache
ETag: "v42-9f86d081"
Content-Type: application/json

{ ...large body... }
```

RFC 9110 describes an ETag as an opaque validator for one representation of a resource. On the next request, the client or cache sends it back:

```http
GET /api/catalog HTTP/1.1
If-None-Match: "v42-9f86d081"
```

If nothing changed, the server answers with headers only:

```http
HTTP/1.1 304 Not Modified
ETag: "v42-9f86d081"
Cache-Control: no-cache
```

To make this cheap on the server too, compute the ETag **without building the full response**: a version number, an `updated_at` timestamp combined with an ID, or a content hash you store when data changes. An ETag that requires rendering the whole body and hashing it saves bandwidth but no server work.

ETags also make **writes safe**: `If-Match: "v42-9f86d081"` on a `PUT` or `PATCH` asks the server to apply the change only if the resource hasn't changed since the client read it, and to answer `412 Precondition Failed` otherwise. That's optimistic concurrency control in standard HTTP.

## stale-while-revalidate: hide origin latency

```http
Cache-Control: max-age=60, stale-while-revalidate=300
```

For the first 60 seconds, the cache serves the response as fresh. For the next 300, it may serve the stale copy *immediately* while it revalidates in the background. RFC 5861 says it "SHOULD attempt to revalidate it while still serving stale responses (i.e., without blocking)". Users almost never wait on the origin, and the data is at most a few minutes old. Its companion, `stale-if-error`, lets caches serve stale content when the origin is failing.

## Vary: when one URL has several representations

If the response depends on a request header (language, encoding, sometimes auth), the cache key must include it. RFC 9111 says a cache must not reuse a stored response unless the request headers named in `Vary` match the original request's.

```http
Vary: Accept-Encoding, Accept-Language
```

Be careful with `Vary: Authorization` or `Vary: Cookie`. They're technically correct for per-user responses, but in practice they fragment a shared cache into one entry per user. For personalised data, `private` is usually the clearer choice.

## Safe defaults by endpoint type

**Public, shared data** (product catalogue, public docs, config):

```http
Cache-Control: public, max-age=60, s-maxage=300, stale-while-revalidate=600
ETag: "<version>"
```

Short browser freshness, longer CDN freshness, background refresh, and cheap revalidation.

**Immutable, versioned assets** (`/assets/app.3f9a1c.js`, model files with a hash in the name):

```http
Cache-Control: public, max-age=31536000, immutable
```

The URL changes when the content does, so it can be cached for a year.

**Per-user data** (`/me`, a dashboard, a user's orders):

```http
Cache-Control: private, no-cache
ETag: "<user-scoped version>"
```

Never stored by shared caches. The browser can keep it but must revalidate, and an unchanged response costs a 304.

**Secrets and one-time data** (tokens, password-reset responses, payment details):

```http
Cache-Control: no-store
```

## Common mistakes

- **Caching responses to authenticated requests in a CDN** because they had `public` or a long `s-maxage`. Audit any endpoint that reads the session before you add shared caching. Many CDNs also need explicit configuration to treat cookies and `Authorization` safely.
- **`no-cache` used to mean `no-store`**, or the reverse: one leaks, the other wastes bandwidth.
- **ETags that change on every response** (a timestamp of when it was generated, or a hash including a request ID), so 304s never happen.
- **Weak `Vary`.** Responses that differ by language or format without `Vary` get served to the wrong clients.
- **Purging as the only freshness strategy.** Short `max-age` plus `stale-while-revalidate` is simpler and more robust than perfectly timed purges.

## In short

`max-age` and `s-maxage` set freshness for browsers and shared caches. `private` keeps per-user data out of CDNs, and `no-store` keeps secrets out of every cache. `no-cache` means revalidate, which with ETags makes repeat requests cheap 304s. `stale-while-revalidate` hides origin latency. Choose headers per endpoint type, compute ETags cheaply, and audit anything authenticated before a shared cache sees it.
