---
title: "Session cookies done right: Secure, HttpOnly, SameSite, prefixes, and CSRF defenses that still matter"
dek: "Cookie-based sessions are still how most web apps keep users signed in, and most of their security comes down to a handful of attributes and a CSRF defense. This post explains what each cookie attribute actually protects against, why SameSite alone isn't a CSRF defense, which token patterns OWASP recommends, and the session lifecycle rules (rotation, timeouts, logout) that close the remaining gaps."
date: 2026-10-19
topic: security
tags: [cookies, csrf, sessions, web-security, owasp]
takeaways:
  - "Session cookies should be Secure, HttpOnly, SameSite=Strict or Lax, host-only (no Domain), and named with the __Host- prefix, which browsers only accept when it's Secure, Path=/ and has no Domain."
  - "SameSite is defense in depth, not a CSRF defense on its own: use your framework's protection, synchronizer tokens for stateful apps or signed (HMAC) double-submit cookies for stateless ones, check Fetch Metadata or Origin, and never change state on GET."
  - "Session IDs need at least 64 bits of entropy and no meaning, must be regenerated at login and privilege changes, need idle and absolute timeouts, and must be invalidated server-side on logout; any XSS defeats all of it."
sources:
  - title: "Set-Cookie header"
    publisher: MDN Web Docs
    url: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie
  - title: "Cross-Site Request Forgery Prevention Cheat Sheet"
    publisher: OWASP Cheat Sheet Series
    url: https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html
  - title: "Session Management Cheat Sheet"
    publisher: OWASP Cheat Sheet Series
    url: https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html
---

Tokens in local storage get the attention, but most web apps still sign users in the old way: a random session ID in a cookie, with the session data on the server. It's a good design, simple, revocable and invisible to JavaScript when done right. "Done right" means a handful of cookie attributes, a CSRF defense and a sound session lifecycle.

## A good session cookie

```http
Set-Cookie: __Host-session=3q2+7w...; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800
```

What each part does, per MDN:

- **`Secure`:** only sent over HTTPS (localhost excepted). HTTP pages can't set `Secure` cookies at all. Without it, any plaintext request leaks the session.
- **`HttpOnly`:** JavaScript can't read it through `document.cookie`. An XSS bug can't simply **steal** the session ID. It's still sent with JavaScript-initiated requests, so XSS can still **act** as the user while the page is open.
- **`SameSite`:** controls whether the cookie is sent on **cross-site** requests:
  - `Strict`: only on requests from the same site.
  - `Lax`: also on cross-site **top-level navigations** with **safe methods** (clicking a link to your site), but not on cross-site POSTs, iframes or fetches.
  - `None`: always sent, and requires `Secure`. Only for cookies that genuinely must work cross-site.
- **No `Domain` attribute:** the cookie is **host-only**, sent back only to the exact host that set it. Setting `Domain=example.com` shares it with **every subdomain**, including that forgotten marketing site.
- **`Path`:** MDN is explicit that it's **not a security measure**. It doesn't stop other paths on the same origin from reading the cookie.
- **`Max-Age` or `Expires`:** without them it's a session cookie that lasts until the browser decides the session is over. `Max-Age` wins if both are set.

### The `__Host-` prefix

Cookie name prefixes let the browser **enforce** your attributes:

- **`__Secure-`** cookies must be set with `Secure` from an HTTPS page.
- **`__Host-`** cookies must also have **no `Domain`** and **`Path=/`**.

That matters because a subdomain (or an attacker controlling one, or a man-in-the-middle on an HTTP subdomain) could otherwise **plant** a cookie with your session cookie's name for your whole domain. A `__Host-` cookie can only be set by your exact host, over HTTPS. MDN notes the caveat: browsers that don't support prefixes simply accept the cookie, so prefixes add assurance where supported.

OWASP's Session Management Cheat Sheet recommends this combination for session cookies: `Secure`, `HttpOnly`, `SameSite=Strict` (preferred) or `Lax`, and the `__Host-` prefix.

## CSRF: why cookies need extra protection

Cookies are sent **automatically**. If `bank.example` uses cookie sessions and `evil.example` makes your browser submit a form to `bank.example/transfer`, the browser could attach your session cookie, and the bank sees a legitimate, authenticated request. That's **cross-site request forgery**. The attacker can't read the response, but the side effect is done.

### Isn't SameSite enough?

`SameSite=Lax` blocks the classic cross-site POST, and some browsers apply `Lax` by default when no `SameSite` is set. But OWASP's CSRF cheat sheet calls SameSite **defense in depth that doesn't replace a proper CSRF defense** in most deployments. Some reasons:

- **Not every browser defaults to Lax**, so cookies without an explicit attribute behave differently across browsers.
- When `Lax` is applied **by default**, MDN describes a more permissive version: cookies are also sent on cross-site **POSTs** if they were set within the last **two minutes**.
- `Lax` still allows cross-site top-level **GET** navigations, so any GET that changes state is exposed.
- **Same-site isn't same-origin.** Every subdomain of your registrable domain is "same-site", so a compromised or user-content subdomain can make same-site requests that SameSite won't block.

### What OWASP recommends

From the CSRF Prevention Cheat Sheet:

1. **Use your framework's built-in CSRF protection** first. Only build your own if there isn't one.
2. **Synchronizer token pattern** for stateful apps: the server generates a random token, stores it in the session, embeds it in forms (or sends it for a custom header), and rejects state-changing requests whose token doesn't match.
3. **Signed double-submit cookie** for stateless apps: a token in a cookie **and** in the request, where the token is an **HMAC bound to the session**. The *naive* version (any random value repeated in cookie and request) is **discouraged**, because an attacker who can write cookies on your domain, from a subdomain for example, can set both.
4. **Fetch Metadata headers:** browsers send `Sec-Fetch-Site` (`same-origin`, `same-site`, `cross-site`, `none`), which makes rejecting cross-site state-changing requests easy. Since older browsers don't send them, fall back to **Origin verification**.
5. **Verify `Origin` / `Referer`** against your own origins for state-changing requests, and reject when neither header establishes a trusted source.
6. **Custom request headers** for API-only endpoints: a cross-site HTML form can't add custom headers, and a cross-origin script can't send them without passing a CORS preflight.
7. **Never use GET for state changes.**

Two details are often missed:

- **Login CSRF.** An attacker can submit a login form with **their own** credentials, so the victim unknowingly uses the attacker's account and anything they type (searches, payment details) lands there. Protect login forms with a token tied to a **pre-session**, then discard the pre-session at login.
- **XSS defeats all CSRF defenses.** Script running on your origin can read tokens and send same-origin requests. CSRF protection assumes you've prevented XSS (see this blog's post on strict CSP).

OWASP also recommends the `__Host-` prefix for cookies that carry CSRF tokens, so subdomains can't overwrite them.

## The session lifecycle

Cookie attributes protect the ID in transit. OWASP's Session Management Cheat Sheet covers the rest:

- **Unguessable IDs:** at least **64 bits of entropy**, from a cryptographically secure random generator.
- **Meaningless IDs:** no user data in the ID. Keep identity and permissions on the server.
- **Generic name:** default names like `JSESSIONID` reveal your stack. Rename them.
- **Regenerate on privilege change:** issue a **new session ID at login** and whenever privileges change. Otherwise an attacker who fixed a session ID in the victim's browser before login inherits the logged-in session (**session fixation**).
- **Timeouts:** an **idle timeout** (OWASP cites 2–5 minutes as common for high-value apps and 15–30 minutes for low-risk ones) and an **absolute timeout** regardless of activity.
- **Real logout:** invalidate the session **on the server**, not just by clearing the cookie.
- **Never in URLs:** session IDs in URLs leak through logs, history, bookmarks and `Referer` headers.

## A checklist

- [ ] `__Host-` prefix, `Secure`, `HttpOnly`, `Path=/`, no `Domain`
- [ ] `SameSite=Lax` (or `Strict` where inbound links don't need the session), set explicitly
- [ ] Framework CSRF protection, or synchronizer tokens or HMAC-signed double-submit
- [ ] `Sec-Fetch-Site` or `Origin` checks on state-changing requests
- [ ] No state changes on GET, and login forms protected
- [ ] 64+ bit random IDs, regenerated at login, with idle and absolute timeouts
- [ ] Server-side invalidation on logout
- [ ] XSS prevention (output encoding, CSP), because nothing above survives XSS

## In short

A session cookie should be `__Host-` prefixed, `Secure`, `HttpOnly`, `SameSite=Lax` or `Strict`, and host-only. SameSite reduces CSRF risk but isn't a complete defense: use your framework's CSRF protection, synchronizer or HMAC-signed double-submit tokens, Fetch Metadata or Origin checks, and safe GETs, and protect the login form too. Generate long random IDs, rotate them at login, expire them by idle and absolute timeouts, and kill them on the server at logout. And prevent XSS, because it defeats every one of these controls.
