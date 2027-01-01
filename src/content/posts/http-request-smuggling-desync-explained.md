---
title: "HTTP request smuggling: how proxies and servers disagree about where a request ends"
dek: "A reverse proxy and its back-end can read the same bytes and find a different number of requests in them. This guide explains the message-framing rules in HTTP/1.1, how CL.TE, TE.CL and HTTP/2-downgrade desyncs work, a runnable toy that reproduces one, and the configuration that closes the gap."
date: 2027-01-01
topic: security
tags: [http, request-smuggling, web-security, reverse-proxy, appsec]
featured: false
takeaways:
  - "HTTP/1.1 puts many requests on one connection, so every hop must decide where each body ends; smuggling is any input on which two hops decide differently, and the leftover bytes become the start of someone else's request."
  - "The classic triggers are a message with both Content-Length and Transfer-Encoding, an obfuscated or malformed header one hop ignores, and HTTP/2 requests whose length or header values are copied into HTTP/1.1 without validation."
  - "The durable fix is structural: use HTTP/2 on the hop to the back-end, reject ambiguous messages instead of repairing them, and close the connection when you do."
sources:
  - title: "RFC 9112: HTTP/1.1 (sections 6.1, 6.3, 7.1, 11.2)"
    publisher: IETF / RFC Editor
    url: https://www.rfc-editor.org/rfc/rfc9112.html
  - title: "RFC 9110: HTTP Semantics (sections 5.5 and 8.6)"
    publisher: IETF / RFC Editor
    url: https://www.rfc-editor.org/rfc/rfc9110.html
  - title: "RFC 9113: HTTP/2 (sections 8.1.1, 8.2.1, 8.2.2, 10.3)"
    publisher: IETF / RFC Editor
    url: https://www.rfc-editor.org/rfc/rfc9113.html
  - title: "Request smuggling"
    publisher: PortSwigger Web Security Academy
    url: https://portswigger.net/web-security/request-smuggling
  - title: "HTTP/2: The Sequel is Always Worse"
    publisher: PortSwigger Research
    url: https://portswigger.net/research/http2
  - title: "HTTP/1.1 must die: the desync endgame"
    publisher: PortSwigger Research
    url: https://portswigger.net/research/http1-must-die
  - title: "Netty: HTTP request smuggling via Content-Length in HTTP/2 conversion (CVE-2021-21295)"
    publisher: GitHub Advisory Database
    url: https://github.com/advisories/GHSA-wm47-8v5p-wjpj
  - title: "Apache httpd 2.4 vulnerabilities (CVE-2023-25690, CVE-2022-36760)"
    publisher: Apache Software Foundation
    url: https://httpd.apache.org/security/vulnerabilities_24.html
further:
  - title: "Application Load Balancers: load balancer attributes"
    publisher: AWS documentation
    url: https://docs.aws.amazon.com/elasticloadbalancing/latest/application/application-load-balancers.html
---

Most production HTTP traffic crosses at least two parsers: a CDN, load balancer or reverse proxy in front, and an application server behind it. To save connection setup, the front-end usually reuses a handful of long-lived connections to the back-end and pipes many users' requests down them, one after another. That only works if both sides agree, byte for byte, on where each request ends. **Request smuggling** (also called an HTTP desync) is what happens when they do not: the attacker sends one request that the front-end sees as one message and the back-end sees as two. The extra bytes sit in the connection and get glued onto the front of the *next* request, which may belong to a different user.

The bug classes below are old, but new variants keep appearing, including in 2025 research that reported more than $350,000 in bounties across CDNs and vendors. The mechanism is worth understanding once, properly.

## How HTTP/1.1 decides where a body ends

HTTP/1.1 has no length prefix on the message. The receiver works it out from headers, in a fixed order of precedence given in [RFC 9112 section 6.3](https://www.rfc-editor.org/rfc/rfc9112.html):

1. If the message has `Transfer-Encoding` with `chunked` as the final coding, the body is the chunked stream, read until its terminating chunk.
2. If `Transfer-Encoding` is present in a *request* but `chunked` is not final, the length cannot be determined; the server must answer 400 and close the connection.
3. Otherwise a valid `Content-Length` gives the body length in bytes. An invalid one is an unrecoverable error, except a comma-separated list of identical valid values (such as `42, 42`).
4. A request with neither has a zero-length body.

When **both** `Transfer-Encoding` and `Content-Length` are present, the spec says `Transfer-Encoding` overrides `Content-Length`, that the message "might indicate an attempt to perform request smuggling", and that an intermediary forwarding it must first remove `Content-Length`. Section 6.1 adds that a server may reject such a request, and regardless must close the connection afterwards.

Chunked encoding ([section 7.1](https://www.rfc-editor.org/rfc/rfc9112.html)) is a series of chunks, each a hexadecimal size line (optionally with `;extensions`), CRLF, that many bytes, CRLF. A zero-size chunk, optional trailers and a blank line end the body.

Two parsers that both implement this perfectly will agree. The attacks live in the gaps: a parser that prefers the other header, tolerates malformed syntax, or was never told which rule applies.

## The three classic desyncs

The names read "front-end.back-end", naming the header each side uses for length (the [PortSwigger Academy](https://portswigger.net/web-security/request-smuggling) describes all three).

| Variant | Front-end uses | Back-end uses | What happens |
| --- | --- | --- | --- |
| CL.TE | Content-Length | Transfer-Encoding | Back-end stops at the `0` chunk; the rest of the declared body is left on the connection |
| TE.CL | Transfer-Encoding | Content-Length | Back-end reads only the declared bytes; the rest of the chunked body is left over |
| TE.TE | both honour TE, but one fails to recognise an obfuscated `Transfer-Encoding` header | | Collapses to CL.TE or TE.CL depending on which side was fooled |

### A runnable toy

This script implements only the framing step of a back-end that prefers chunked encoding and a front-end that trusts `Content-Length`, then feeds both the same bytes. It is a teaching model, not a real server; I ran it with Python 3 and it prints what you see below it.

```python
def parse(buf, mode):
    head, sep, rest = buf.partition(b"\r\n\r\n")
    if not sep: return None
    lines = head.split(b"\r\n"); hdr = {}
    for l in lines[1:]:
        k, _, v = l.partition(b":"); hdr[k.strip().lower()] = v.strip()
    te, cl = hdr.get(b"transfer-encoding"), hdr.get(b"content-length")
    if mode == "te" and te == b"chunked":
        i = 0
        while True:
            e = rest.find(b"\r\n", i)
            if e < 0: return None
            size = int(rest[i:e].split(b";")[0], 16)
            i = e + 2 + size + 2
            if size == 0: return lines[0], rest[:i], rest[i:]
            if i > len(rest): return None
    n = int(cl or 0)
    if len(rest) < n: return None
    return lines[0], rest[:n], rest[n:]

def frame(stream, mode):
    out = []
    while (r := parse(stream, mode)):
        out.append(r[0]); stream = r[2]
    return out, stream

smuggle = (b"POST / HTTP/1.1\r\nHost: a\r\nContent-Length: 37\r\n"
           b"Transfer-Encoding: chunked\r\n\r\n"
           b"0\r\n\r\nGET /admin HTTP/1.1\r\nX-Ignore: x")
print("CL front-end:", frame(smuggle, "cl"))
print("TE back-end :", frame(smuggle, "te"))
```

Output:

```text
CL front-end: ([b'POST / HTTP/1.1'], b'')
TE back-end : ([b'POST / HTTP/1.1'], b'GET /admin HTTP/1.1\r\nX-Ignore: x')
```

Both agree on the first request. But the front-end consumed all 37 body bytes as that request's body, while the back-end stopped after the `0` chunk and is left holding `GET /admin HTTP/1.1…`, an unfinished request. When the next user's request arrives on that same back-end connection, its bytes complete the attacker's prefix. The attacker's `X-Ignore: x` header line swallows the start of the victim's request line (it becomes part of an ignored header), so the victim's request is effectively executed as `GET /admin` with the victim's own headers, cookies included. Note that this "both headers present" message is exactly what the RFC tells intermediaries to reject or repair.

What does an attacker gain? The Academy and the research papers list the same outcomes: bypassing front-end access controls (the proxy never saw `/admin`), capturing other users' requests, poisoning caches or redirecting victims, and, when responses get out of step, handing each user the previous user's response.

## TE.TE and why "just ignore the bad header" fails

If one hop accepts `Transfer-Encoding : chunked` (space before the colon) or a tab or other variant, and the other discards it, the pair disagrees even though both "support" chunked. The spec is clear: no whitespace between field name and colon, and a server must answer 400 to such a request ([RFC 9112 section 5.1](https://www.rfc-editor.org/rfc/rfc9112.html)); obsolete line folding is deprecated and senders must not generate it (section 5.2). Lenient parsing is where desyncs come from. A proxy that silently repairs or drops a header it dislikes, then forwards the remainder, is exactly the hop that creates the mismatch.

## HTTP/2 does not make it go away: downgrading

HTTP/2 frames carry their own length, so it needs neither header. The trouble is the **downgrade**: the front-end speaks HTTP/2 to clients but HTTP/1.1 to the back-end, and must serialise each request as text. [PortSwigger's 2021 research](https://portswigger.net/research/http2) showed several ways this goes wrong:

- **H2.CL.** The front-end does not check that the `content-length` header matches the data it received. RFC 9113 section 8.1.1 says such a mismatch makes the message malformed, a stream error. A proxy that forwards the bogus value lets the back-end stop early. The research traced the Netflix case to Netty; the advisory for [CVE-2021-21295](https://github.com/advisories/GHSA-wm47-8v5p-wjpj) says `Http2MultiplexHandler` did not validate `Content-Length`, fixed in `netty-codec-http2` 4.1.60.Final.
- **H2.TE.** RFC 9113 section 8.2.2 forbids connection-specific fields such as `Transfer-Encoding` in HTTP/2. A front-end that accepts one and passes it along gives the back-end a header that, under the HTTP/1.1 precedence above, overrides the length. The research reported AWS's Application Load Balancer accepting these.
- **Header injection and request splitting.** HTTP/2's binary headers can contain CR and LF, which are forbidden in HTTP/1.1 (RFC 9113 section 8.2.1 says field values must not contain NUL, LF or CR, and names must not contain a colon). If the downgrade copies them verbatim, an injected `\r\n` creates a new header or, with a double line break, a whole new request. RFC 9113 section 10.3 warns that translating fields with invalid delimiters can make recipients misinterpret a message.

The same family shows up in plain configuration, too. Apache httpd's CVE-2023-25690 affected 2.4.0 through 2.4.55 (fixed in 2.4.56) when `mod_proxy` was combined with a `RewriteRule` or `ProxyPassMatch` that put part of the user-supplied request target back into the proxied URL, allowing request splitting.

## Later variants: 0.CL and Expect

The 2025 paper ["HTTP/1.1 must die"](https://portswigger.net/research/http1-must-die) described a desync where the front-end ignores `Content-Length` and the back-end honours it (0.CL), which normally deadlocks until an "early-response gadget" makes the back-end answer before the body arrives. It also found that `Expect: 100-continue` splits a request into two stages that proxies often mishandle, and reported desyncs through that header at several CDNs and vendors. You do not need the details to act on them; they are the reason the advice below says "reject" rather than "normalise".

## Defences, in order of strength

1. **Use HTTP/2 upstream as well.** PortSwigger's guidance is that end-to-end HTTP/2 is inherently immune to classic smuggling, because message boundaries are in frames rather than headers. Check whether your proxy supports upstream HTTP/2; the 2025 paper noted several major ones did not at that time, so verify against current documentation.
2. **If you must downgrade, validate.** Reject newlines in header values, colons in header names, spaces in the method, any `Transfer-Encoding` on an HTTP/2 request, and a `content-length` that disagrees with the data.
3. **Reject, don't repair, and close.** A message with both framing headers, a malformed `Transfer-Encoding`, or duplicate differing `Content-Length` values should get a 400 and a closed connection. RFC 9110 section 8.6 says a sender must not forward a `Content-Length` known to be incorrect or not matching the grammar, and warns an inconsistent value can cause request smuggling downstream.
4. **Turn on the vendor's desync protection.** On AWS Application Load Balancers, `routing.http.desync_mitigation_mode` accepts `monitor`, `defensive` (the default) and `strictest`, and `routing.http.drop_invalid_header_fields.enabled` (default `false`) removes headers whose names are not valid. PortSwigger's 2025 article recommends `strictest` mode and dropping invalid header fields for ALBs; the trade-off is that `strictest` rejects more unusual-but-legitimate clients, so start in `monitor` and read the logs.
5. **Patch and pick boring servers.** Keep proxies and HTTP libraries current (the Netty and Apache issues above were fixed in library releases), and prefer widely reviewed servers over niche ones.
6. **Reduce the blast radius.** Disabling upstream connection reuse limits some attacks at a performance cost, but the Academy notes it does not stop request tunnelling. Discard a connection after any server-level exception rather than reusing it, and do not let bodies ride on methods that never need them (GET, HEAD, OPTIONS), as the 2025 article suggests.
7. **Do not treat a WAF as the fix.** The same article says so explicitly; a WAF is another parser with its own opinions.

## A quick checklist

- Draw the chain: CDN → load balancer → proxy → app server. Each arrow is a potential disagreement.
- For each arrow, is it HTTP/1.1 with reused connections? Can it be HTTP/2?
- Does each hop reject `Content-Length` plus `Transfer-Encoding`, obfuscated headers, bare LF and invalid header names, and close the connection?
- Are proxy and library versions current against the advisories for your stack?
- Have you tested it? PortSwigger publishes a scanner (HTTP Request Smuggler) for authorised testing of your own systems; use it only on systems you own or have permission to test.

## In short

Smuggling is a parser-differential bug: the protocol defines one answer to "where does this request end", and real systems implement slightly different ones. Each fix that patches a single quirk leaves the structure in place, so the lasting defences are unambiguous framing on the upstream hop (HTTP/2), strict rejection of anything ambiguous, and closing the connection when something is wrong.
