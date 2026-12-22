---
title: "SSRF in the age of URL-fetching agents: how server-side request forgery works and how to stop it"
dek: "Webhooks, link previews, PDF renderers and now AI agents with a fetch tool all make requests to URLs someone else chose. Point one at 169.254.169.254 or an internal admin port and your server becomes the attacker's proxy. This guide explains SSRF, why string filters fail, and the layered defenses that actually hold."
date: 2026-03-25
topic: security
tags: [ssrf, web-security, cloud, agents, appsec]
takeaways:
  - "SSRF happens whenever your server fetches a URL influenced by someone else; the prize is anything your server can reach that they can't: metadata services, internal APIs, admin ports."
  - "Validate the resolved IP, not the URL string: block private, loopback and link-local ranges, connect to the IP you checked (defeating DNS rebinding), and disable or re-check redirects."
  - "Back it with the network: an egress proxy or firewall for fetchers, IMDSv2 required on cloud instances, and agent fetch tools isolated from internal networks."
sources:
  - title: "Server-Side Request Forgery Prevention Cheat Sheet"
    publisher: OWASP
    url: https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html
  - title: "Use the Instance Metadata Service to access instance metadata (IMDSv2)"
    publisher: AWS documentation
    url: https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-instance-metadata-service.html
  - title: "Add defense in depth against open firewalls, reverse proxies, and SSRF vulnerabilities with enhancements to the EC2 Instance Metadata Service"
    publisher: AWS Security Blog
    url: https://aws.amazon.com/blogs/security/defense-in-depth-open-firewalls-reverse-proxies-ssrf-vulnerabilities-ec2-instance-metadata-service/
---

Lots of features make your server fetch a URL someone else supplied: webhook deliveries, link previews, "import from URL", image proxies, HTML-to-PDF renderers, OpenID discovery, and now **AI agents with a `fetch` or `browse` tool**, where the URL might come from a user, a document or a web page the model just read. Each is a potential **server-side request forgery (SSRF)**: the attacker can't reach your internal network, but your server can, and they get it to make the request for them.

## What an attacker goes after

- **Cloud metadata services.** `http://169.254.169.254/` on AWS (and similar addresses elsewhere) serves instance details and, crucially, **temporary credentials for the instance's role**. One SSRF to the right path can hand over cloud credentials.
- **Internal services.** Admin panels, unauthenticated internal APIs, databases with HTTP interfaces, and sidecar or agent admin ports listening on `localhost`.
- **Port scanning and reconnaissance.** Response timing and error differences map your internal network.
- **Other protocols.** If the HTTP client supports `file://`, `gopher://` or similar schemes, the attack surface widens.

## Why string filters fail

The obvious defense, rejecting URLs that contain `localhost` or `169.254`, fails in many ways:

- **Alternative IP encodings:** decimal (`http://2852039166/`), octal, hex, shortened (`127.1`), IPv6 (`[::1]`, IPv4-mapped `[::ffff:127.0.0.1]`).
- **DNS:** `internal.attacker.example` can simply resolve to `10.0.0.5`.
- **DNS rebinding:** the name resolves to a public IP when you check it and a private IP when you connect.
- **Redirects:** a public URL that answers `302 Location: http://169.254.169.254/...`.
- **Parser differentials:** URLs like `http://good.example@evil.example/` or odd backslashes that your validator and your HTTP client parse differently.

OWASP's cheat sheet is clear that string-based denylists are bypass-prone and a last resort.

## The defenses that hold

OWASP distinguishes two cases, and the first is much easier.

### Case 1: you only need to reach known destinations

If the feature only talks to a fixed set of hosts (your payment provider, a partner API), **allowlist them**: exact host match, fixed scheme and port. Better still, don't take a URL from the user at all. Take an identifier (`provider=stripe`) and build the URL server-side.

### Case 2: you must fetch arbitrary URLs

Webhooks, link previews and agent browsing can't be allowlisted, so you validate where the request will actually go:

1. **Parse with a real URL library** and allow only `http` and `https`.
2. **Resolve the hostname yourself** and check **every** resulting IP against blocked ranges: loopback (`127.0.0.0/8`, `::1`), private (`10/8`, `172.16/12`, `192.168/16`, `fc00::/7`), link-local (`169.254/16`, `fe80::/10`), plus `0.0.0.0/8`, multicast and other special-purpose ranges. Normalize IPv4-mapped and NAT64 IPv6 addresses to their IPv4 form before checking.
3. **Connect to the IP you validated**, not the hostname, while keeping the original hostname for the `Host` header, TLS SNI and certificate verification. This defeats DNS rebinding, because there's no second lookup.
4. **Disable automatic redirects**, or follow them manually and repeat the whole check for each hop.
5. **Limit everything else:** timeouts, response size, content types, and no forwarding of your own credentials or cookies.

A sketch in Python, the shape rather than a library:

```python
import ipaddress, socket
from urllib.parse import urlsplit

def safe_target(url: str) -> tuple[str, str, int]:
    u = urlsplit(url)
    if u.scheme not in ("http", "https") or not u.hostname:
        raise ValueError("unsupported URL")
    port = u.port or (443 if u.scheme == "https" else 80)
    infos = socket.getaddrinfo(u.hostname, port, proto=socket.IPPROTO_TCP)
    ips = {ipaddress.ip_address(i[4][0]) for i in infos}
    for ip in ips:
        if ip.version == 6 and ip.ipv4_mapped:
            ip = ip.ipv4_mapped
        if not ip.is_global:   # rejects private, loopback, link-local, reserved...
            raise ValueError("destination not allowed")
    return u.hostname, str(next(iter(ips))), port  # connect to this IP, send Host/SNI = hostname
```

Application checks are one layer. The stronger layer is the network.

## Defense in depth at the network layer

- **Route fetchers through an egress proxy** that enforces the same rules: no private ranges, no metadata addresses. A bug in one service's validation then doesn't open the network.
- **Segment.** Run URL-fetching workers in a network zone that can't reach internal services at all, only the internet through the proxy.
- **Harden cloud metadata.** On AWS, require **IMDSv2**. It's session-oriented: a client must first make a `PUT` request to get a token, then send it on every `GET`. AWS rejects token `PUT` requests that carry an `X-Forwarded-For` header, and the token response has an IP hop limit of 1 by default, so it doesn't travel beyond the instance. AWS's analysis of real-world vulnerabilities found that starting a session with a `PUT` and then requiring the secret token protects against the vast majority of SSRF cases, and is strictly stronger than requiring a static header. Turn IMDSv1 off.

## Agents make SSRF everyone's problem

A coding or research agent with a `fetch_url` tool is an SSRF-shaped feature by design. Worse, the URL can come from **prompt injection**: a web page or document telling the model to fetch `http://169.254.169.254/latest/meta-data/iam/security-credentials/`, and then to include the result in its next request somewhere else.

So treat agent tools like any other URL fetcher, plus some:

- **Run fetch tools outside your private network**, behind an egress proxy that blocks internal and metadata ranges.
- **Never give the agent's runtime cloud credentials it doesn't need.** If there's nothing valuable at the metadata endpoint, an SSRF there finds nothing.
- **Allowlist domains** for agents that only need a few sources, such as your docs or a package registry.
- **Log every fetch** with the URL, resolved IP and the conversation it came from.

## A checklist

- [ ] Every feature that fetches a user- or content-supplied URL is inventoried, agent tools included
- [ ] Known destinations use an allowlist or server-built URLs
- [ ] Arbitrary fetches validate resolved IPs, connect to the validated IP, and handle redirects per hop
- [ ] Only `http`/`https`; timeouts and size limits are set
- [ ] Fetchers egress through a proxy that blocks private and metadata ranges
- [ ] IMDSv2 is required and IMDSv1 disabled; instance roles are minimal

## In short

SSRF turns your server into the attacker's proxy into everything it can reach. Don't filter URL strings. Allowlist when you can, and otherwise resolve, check and pin the destination IP, re-checking every redirect. Then assume a check will fail somewhere: push fetchers through an egress proxy, isolate them from internal networks, require IMDSv2, and give agents with fetch tools the same treatment.
