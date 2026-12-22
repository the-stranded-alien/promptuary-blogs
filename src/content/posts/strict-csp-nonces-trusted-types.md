---
title: "A Content Security Policy that actually stops XSS: nonces, strict-dynamic and Trusted Types"
dek: "Most Content Security Policies are long allowlists of domains, and most of them can be bypassed. A strict CSP trusts scripts by nonce or hash instead, and Trusted Types, Baseline across browsers since February 2026, locks down the DOM sinks behind client-side XSS. This guide shows the policies, how to roll them out without breaking your site, and what they don't cover."
date: 2026-04-08
topic: security
tags: [csp, xss, web-security, trusted-types, frontend]
takeaways:
  - "Allowlist CSPs (script-src with a list of domains) can be bypassed in most configurations; use a strict CSP: script-src 'nonce-…' 'strict-dynamic', object-src 'none', base-uri 'none'."
  - "Nonces must be cryptographically random and new for every response; static sites use hashes instead. Roll out with Content-Security-Policy-Report-Only first."
  - "require-trusted-types-for 'script' makes innerHTML and other DOM sinks reject plain strings, forcing all HTML through a reviewed policy; it's Baseline since February 2026."
sources:
  - title: "Mitigate cross-site scripting (XSS) with a strict Content Security Policy"
    publisher: web.dev
    url: https://web.dev/articles/strict-csp
  - title: "CSP: script-src"
    publisher: MDN Web Docs
    url: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src
  - title: "CSP: require-trusted-types-for"
    publisher: MDN Web Docs
    url: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/require-trusted-types-for
---

Cross-site scripting is still the bug that turns into account takeover, token theft and an attacker acting as the user inside your app. **Content Security Policy** is the browser's main XSS defense in depth, but the version most sites deploy doesn't do much.

## Why allowlist policies fail

The classic CSP lists trusted origins:

```http
Content-Security-Policy: script-src 'self' https://cdn.example.com https://www.googletagmanager.com https://*.analytics.example
```

The trouble is that the allowed origins often host things an attacker can use: JSONP endpoints, old library versions with script gadgets, or user-uploadable content. web.dev's guidance, based on large-scale research into deployed policies, is that allowlist CSPs "can be bypassed in most configurations." They're also brittle: every new vendor means a policy change.

## Strict CSP: trust scripts, not domains

A **strict CSP** trusts individual scripts, marked with a **nonce** (a random value per response) or a **hash** of their contents:

```http
Content-Security-Policy:
  script-src 'nonce-{RANDOM}' 'strict-dynamic';
  object-src 'none';
  base-uri 'none';
```

- **`'nonce-{RANDOM}'`**: only `<script>` tags carrying this exact nonce run. An attacker who injects `<script>alert(1)</script>` can't know the nonce.
- **`'strict-dynamic'`**: trust given to a nonced script "shall be propagated to all the scripts loaded by that root script", so your loader, bundler chunks and tag manager can still load their dependencies. With `strict-dynamic`, allowlist entries like `'self'` and `'unsafe-inline'` are ignored.
- **`object-src 'none'`** blocks plugin content, an old bypass route.
- **`base-uri 'none'`** stops an injected `<base>` tag from redirecting your relative script URLs.

Every legitimate script tag gets the nonce:

```html
<script nonce="{RANDOM}" src="/assets/app.js"></script>
<script nonce="{RANDOM}">window.__CONFIG__ = {...}</script>
```

### Nonce rules

- **Cryptographically strong** random values, base64-encoded.
- **New on every response.** A cached or reused nonce is a known nonce. If you serve HTML through a CDN cache, generate the nonce at the edge or switch to hashes.
- **Set by the server that renders HTML.** Most frameworks have a hook: middleware that creates the nonce, puts it in the header and exposes it to templates.

### Static sites: hashes

A static page can't change a nonce per response, so use **hashes** of inline scripts (`'sha256-…'`, also `sha384` and `sha512`). Hash the script's exact contents without the tags: whitespace matters. Load external scripts through a small hashed inline loader, so `strict-dynamic` extends trust to what it loads.

### Old browsers

The recommended form includes fallbacks that modern browsers ignore:

```http
script-src 'nonce-{RANDOM}' 'strict-dynamic' https: 'unsafe-inline';
```

Browsers that understand nonces and `strict-dynamic` ignore `https:` and `'unsafe-inline'`. Very old browsers fall back to them, so the page keeps working rather than breaking.

## What breaks, and how to fix it

A strict CSP blocks things many codebases still do:

- **Inline event handlers** (`onclick="…"`) → attach listeners in script.
- **`javascript:` URLs** (`href="javascript:…"`) → buttons with listeners.
- **Scripts without the nonce**, including those injected by server-side templates you forgot → add the nonce attribute.
- **`eval()` and `new Function()`** → blocked unless you add `'unsafe-eval'`, which you should avoid. Some older libraries need it.

## Rolling it out safely

1. **Report-only first.** Send `Content-Security-Policy-Report-Only` with your strict policy and a `report-to` endpoint. Nothing is blocked, and violations are reported.
2. **Fix what reports show**: add nonces, remove inline handlers, replace `javascript:` links.
3. **Enforce** with `Content-Security-Policy`, keeping reporting on to catch regressions.
4. **Keep the policy in code** (middleware), not hand-edited server config, so it's reviewed and tested like everything else.

## Trusted Types: closing DOM XSS

CSP nonces stop *injected script tags*. They don't stop **DOM-based XSS**, where your own trusted JavaScript writes attacker-controlled strings into dangerous sinks:

```js
el.innerHTML = location.hash.slice(1);   // the classic DOM XSS
```

**Trusted Types** fix this at the sink. With:

```http
Content-Security-Policy: require-trusted-types-for 'script'; trusted-types app-sanitizer;
```

the browser rejects plain strings passed to sinks like `innerHTML`. Only objects created by an allowed **policy** are accepted:

```js
const policy = trustedTypes.createPolicy("app-sanitizer", {
  createHTML: (input) => DOMPurify.sanitize(input),
});
el.innerHTML = policy.createHTML(userInput); // OK: sanitized TrustedHTML
el.innerHTML = userInput;                    // TypeError
```

Instead of auditing every `innerHTML` in a large codebase and its dependencies, you audit a handful of named policies. MDN lists `require-trusted-types-for` as **Baseline 2026**: it has worked across the latest browsers since February 2026. As with CSP, roll it out in report-only mode first, since third-party libraries often write strings to sinks.

## What CSP doesn't do

CSP is defense in depth, not a fix:

- It doesn't **sanitize input or encode output**. Do both in your templates and components.
- It doesn't stop attacks that don't need *new* script, such as HTML injection that changes forms or links, or abusing your own trusted scripts' behaviour.
- A strict CSP with `'unsafe-eval'` or a leaked nonce is much weaker.

## In short

Replace domain allowlists with a strict CSP: `script-src 'nonce-…' 'strict-dynamic'` (or hashes on static sites), plus `object-src 'none'` and `base-uri 'none'`, with a fresh random nonce on every response. Roll it out in report-only mode, fix inline handlers and `javascript:` URLs, then enforce. Add Trusted Types to make DOM sinks accept only sanitized values from reviewed policies, and keep encoding output, because CSP is the safety net, not the fix.
