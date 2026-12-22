---
title: "CORS, explained properly: what it protects, when preflights happen, and the misconfigurations that leak data"
dek: "CORS is the web's most misunderstood security header: developers fight it as an obstacle, then fix it with settings that open real holes. This post explains what the same-origin policy actually blocks, how simple and preflighted requests differ, why credentials change everything, and the misconfigurations (reflected origins, sloppy regexes, trusting null) that let any website read your users' data."
date: 2026-09-09
topic: security
tags: [cors, web-security, http, browsers, api-security]
takeaways:
  - "The same-origin policy stops scripts from reading cross-origin responses; CORS is how a server opts in to sharing them. It governs reading, not sending, so it's no CSRF defense: simple requests still reach your server."
  - "Requests beyond GET, HEAD and form-style POST trigger an OPTIONS preflight; credentialed requests require an explicit origin (never *) plus Access-Control-Allow-Credentials: true."
  - "The dangerous bugs are reflecting any Origin with credentials allowed, prefix or suffix origin matching, trusting null, and trusting HTTP or XSS-prone subdomains. Use an exact allow-list, add Vary: Origin, and keep server-side auth and CSRF protection."
sources:
  - title: "Cross-Origin Resource Sharing (CORS)"
    publisher: MDN Web Docs
    url: https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS
  - title: "Cross-origin resource sharing (CORS)"
    publisher: PortSwigger Web Security Academy
    url: https://portswigger.net/web-security/cors
  - title: "Fetch Standard: CORS protocol"
    publisher: WHATWG
    url: https://fetch.spec.whatwg.org/#http-cors-protocol
---

Almost every web developer has seen the console error: *blocked by CORS policy*. The common fix, copying `Access-Control-Allow-Origin: *` or a middleware that "allows everything", usually makes the error go away. Sometimes it also lets any website on the internet read your logged-in users' data. Understanding what CORS actually does makes both the errors and the risks obvious.

## What the browser is protecting

The **same-origin policy** stops JavaScript on one origin (scheme + host + port) from **reading** responses from another. Without it, any page you visit could `fetch("https://bank.example/api/accounts")` and the browser would attach your bank cookies and hand the page your balance.

**CORS (Cross-Origin Resource Sharing)**, now defined in the WHATWG Fetch standard, is how a server **relaxes** that policy for specific origins: response headers tell the browser that a page from origin X may read the response.

Two consequences people often miss:

- **CORS is enforced by browsers, for browsers.** `curl`, servers and scripts ignore it entirely. It isn't access control for your API, only a rule about which **web pages** may read responses in a user's browser.
- **CORS governs reading, not sending.** PortSwigger puts it plainly: CORS is **not** a protection against cross-site request forgery.

## Simple requests: sent first, checked after

Some cross-origin requests are sent without asking. MDN explains why: HTML forms could always submit these to any origin, so servers already had to defend against CSRF, and allowing scripts to send the same requests adds no new risk. A request counts as "simple" when:

- the method is **GET, HEAD or POST**,
- only **CORS-safelisted headers** are set by hand (such as `Accept`, `Accept-Language`, `Content-Language`, `Content-Type`, and a single-range `Range`), and
- `Content-Type` is one of `application/x-www-form-urlencoded`, `multipart/form-data` or `text/plain`.

The browser **sends** the request, the server **processes** it, and only then does the browser check the response's `Access-Control-Allow-Origin`. If it doesn't allow the page's origin, the page can't read the response, **but the side effect already happened**. That's why state-changing endpoints need CSRF protection (SameSite cookies, CSRF tokens, or requiring a non-simple content type such as JSON) regardless of CORS.

## Preflighted requests: ask first

Anything else (PUT, DELETE, PATCH, `Content-Type: application/json`, custom headers like `Authorization` or `X-Request-ID`) triggers a **preflight**: an `OPTIONS` request asking permission before the real one is sent.

```http
OPTIONS /doc HTTP/1.1
Origin: https://app.example
Access-Control-Request-Method: POST
Access-Control-Request-Headers: content-type, x-request-id

HTTP/1.1 204 No Content
Access-Control-Allow-Origin: https://app.example
Access-Control-Allow-Methods: POST, GET
Access-Control-Allow-Headers: content-type, x-request-id
Access-Control-Max-Age: 600
Vary: Origin
```

- If the preflight response doesn't allow the method, headers and origin, the browser **never sends** the actual request.
- `Access-Control-Max-Age` caches the preflight result in seconds. MDN gives the default as 5 seconds, and browsers cap the maximum, so a modest value like 10 minutes cuts the extra round trips.
- Many "CORS errors" are really **preflight failures**: the `OPTIONS` route returns 401 because auth middleware runs first, or 404 because no route handles `OPTIONS`. Let preflights through before authentication.

## Credentials change the rules

By default, cross-origin `fetch()` **doesn't send cookies** or HTTP auth. A page opts in with `credentials: "include"`. For the response to be readable, the server must then:

- send **`Access-Control-Allow-Credentials: true`**, and
- name an **explicit origin**. The Fetch rules forbid `*` with credentials, and likewise for the allowed headers, methods and exposed headers.

That rule is a safety feature: "anyone may read this" and "with the user's cookies" can't be combined. The dangerous misconfigurations are the ways people work around it.

## The misconfigurations that leak data

From PortSwigger's research and labs:

**1. Reflecting the Origin header.** The server copies whatever `Origin` arrives into `Access-Control-Allow-Origin` and sets `Allow-Credentials: true`. Now **any** website can make credentialed requests and read the responses: account details, API keys, CSRF tokens. This is the "allow everything" middleware setting in many frameworks.

**2. Sloppy origin matching.** Checking that the origin *starts with* `https://app.example` lets `https://app.example.evil.net` through. Checking that it *ends with* `example.com` admits `https://evilexample.com`. Unescaped dots in regular expressions match any character. Compare **exact strings** against an allow-list.

**3. Trusting `null`.** Browsers send `Origin: null` in several situations, including **sandboxed iframes**, which attackers can create at will. Allow-listing `null` (often added for local file testing) is equivalent to allowing an attacker.

**4. Trusting weaker origins.** Allowing every subdomain means **one XSS on any subdomain** can read your API. Allowing an **`http://`** origin lets a network attacker inject script into that plain-HTTP site and read your HTTPS API through it.

**5. Wildcards on internal services.** Intranet apps that send `Access-Control-Allow-Origin: *` without credentials can still be read by external sites **through employees' browsers**, which can reach the internal network when the attacker can't.

## A correct configuration

```python
ALLOWED_ORIGINS = {"https://app.example", "https://admin.example"}

def cors_headers(request_origin):
    headers = {"Vary": "Origin"}   # responses differ by Origin, so tell caches
    if request_origin in ALLOWED_ORIGINS:          # exact match only
        headers["Access-Control-Allow-Origin"] = request_origin
        headers["Access-Control-Allow-Credentials"] = "true"
    return headers
```

- **Exact allow-list**, per environment. No reflection, no `null`, no `http://`.
- **`Vary: Origin`** whenever the header depends on the request, so a CDN or browser cache doesn't serve one origin's CORS response to another.
- **Public, uncredentialed data** (open datasets, public assets) can safely use `*`, provided it never relies on cookies.
- **Expose only needed response headers** with `Access-Control-Expose-Headers`.
- **Keep real authorization server-side**, plus CSRF protection for cookie-authenticated state changes. CORS isn't access control.

## Debugging checklist

1. Is the request preflighted? Check the `OPTIONS` request in the network panel first.
2. Does the preflight return 2xx with the right `Allow-Methods` and `Allow-Headers`?
3. Is `Access-Control-Allow-Origin` an **exact** match for the page's origin (scheme, host and port)?
4. Using cookies? Then `credentials: "include"`, `Allow-Credentials: true`, no `*`, and cookies with the right `SameSite` and `Secure` attributes.
5. Behind a CDN? Check `Vary: Origin` and that the CDN passes `OPTIONS` through.

## In short

The same-origin policy stops pages from reading other origins' responses, and CORS lets servers selectively allow it. Simple requests are sent first and only the response is withheld, so CORS never replaces CSRF protection. Everything else is preflighted with `OPTIONS`. Credentialed responses need an explicit origin and `Allow-Credentials: true`. The real vulnerabilities are reflecting arbitrary origins with credentials, loose origin matching, trusting `null`, and trusting HTTP or XSS-prone subdomains. Use an exact allow-list with `Vary: Origin`, and keep authorization on the server.
