---
title: "A practical guide to post-quantum TLS: hybrid ML-KEM in production"
dek: "Big tech just pulled its post-quantum deadline to mid-2027. Key exchange is the part you can fix this quarter. Here is how hybrid X25519MLKEM768 works, how to enable it and how to check it."
date: 2026-12-08
topic: security
tags: [security, cryptography, post-quantum, tls, ml-kem]
takeaways:
  - "Hybrid key exchange (X25519 + ML-KEM-768) protects against 'harvest now, decrypt later' while keeping classical security if ML-KEM ever falls."
  - "OpenSSL 3.5, Go 1.24+ and current browsers already support X25519MLKEM768; most of the work is in load balancers, proxies and old clients."
  - "Signatures (ML-DSA) are the harder, slower migration: inventory now, plan PKI changes for 2027."
sources:
  - title: "FIPS 203: Module-Lattice-Based Key-Encapsulation Mechanism Standard"
    publisher: NIST
    url: https://csrc.nist.gov/pubs/fips/203/final
  - title: "NIST releases first 3 finalized post-quantum encryption standards"
    publisher: NIST
    url: https://www.nist.gov/news-events/news/2024/08/nist-releases-first-3-finalized-post-quantum-encryption-standards
  - title: "Post-Quantum Traditional (PQ/T) Hybrid Key Agreement Mechanisms for TLS 1.3"
    publisher: IETF
    url: https://datatracker.ietf.org/doc/draft-ietf-tls-ecdhe-mlkem/
  - title: "Go 1.24 release notes"
    publisher: The Go Project
    url: https://go.dev/doc/go1.24
  - title: "A new path for Kyber on the web"
    publisher: Google Security Blog
    url: https://security.googleblog.com/2024/09/a-new-path-for-kyber-on-web.html
  - title: "Joint statement from Anthropic and OpenAI on recent advances in cryptography"
    publisher: Anthropic
    url: https://www.anthropic.com/news/joint-statement-cryptography
further:
  - title: "The state of the post-quantum Internet"
    publisher: Cloudflare Blog
    url: https://blog.cloudflare.com/pq-2024/
  - title: "'Do not ignore this': Tech giants urge post-quantum encryption after NSA cybersecurity warning"
    publisher: CNBC
    url: https://www.cnbc.com/2026/12/03/tech-microsoft-anthropic-quantum-crypto-nsa-warning.html
  - title: "FIPS 204: Module-Lattice-Based Digital Signature Standard"
    publisher: NIST
    url: https://csrc.nist.gov/pubs/fips/204/final
---

The first week of December moved post-quantum cryptography from "roadmap item" to "this quarter". The NSA called for an immediate transition, a group of large tech companies pulled their own migration targets in to the first half of 2027, and Anthropic and OpenAI said their models had found weaknesses in some widely used cryptography (while stressing that NIST's post-quantum standards are unaffected).

You do not need the details of those findings to act. The standard guidance has been stable since NIST finalised its first post-quantum standards in August 2024, and the most valuable step, **hybrid key exchange in TLS**, is well supported today. This guide covers what it is, how to turn it on, and how to verify it.

## Key exchange vs signatures

TLS uses public-key cryptography for two different jobs:

| Job | Today | Post-quantum replacement | Urgency |
|---|---|---|---|
| Key exchange (agree a session key) | ECDHE, usually X25519 | **ML-KEM** (FIPS 203) | High: recorded traffic can be decrypted later |
| Authentication (certificates, signatures) | ECDSA, RSA, Ed25519 | **ML-DSA** (FIPS 204), SLH-DSA (FIPS 205) | Lower for live traffic, but slow to migrate |

The reason key exchange comes first is **harvest now, decrypt later**. An attacker can record encrypted traffic today and decrypt it whenever the key exchange is broken. A forged signature only matters at the moment of the connection.

## What "hybrid" means

A hybrid key exchange runs **both** a classical exchange (X25519) and a post-quantum KEM (ML-KEM-768) in the same handshake, and derives the session key from both shared secrets. An attacker has to break both. That gives you protection if lattice cryptography holds, and no loss of security if it turns out to have a flaw nobody has found yet.

In TLS 1.3 this is a single named group, **`X25519MLKEM768`** (codepoint `0x11EC`), defined in the IETF's hybrid key agreement specification. The shared secret is the ML-KEM secret concatenated with the X25519 secret, 64 bytes in total. Chrome switched to it from the earlier Kyber draft in late 2024, and other browsers followed.

The cost is size. The client's key share is 1,216 bytes (1,184 for ML-KEM-768 plus 32 for X25519) and the server's is 1,120 bytes, so the ClientHello grows by over a kilobyte. That is usually invisible on the wire, but it can push the ClientHello across two packets, and a small number of badly written middleboxes mishandle that.

## Step 1: find out what you negotiate today

With OpenSSL 3.5 or later on your workstation:

```bash
# Does the server accept the hybrid group?
openssl s_client -connect example.com:443 -groups X25519MLKEM768 </dev/null 2>/dev/null \
  | grep -E "Negotiated TLS1.3 group|Server Temp Key"
```

If the handshake fails or falls back, the server (or something in front of it) does not support it yet. Run this against every public endpoint, and against internal endpoints that carry sensitive data: service mesh, databases with TLS, message brokers.

## Step 2: enable it at the edge

**Nginx with OpenSSL 3.5+**:

```nginx
ssl_protocols TLSv1.3 TLSv1.2;
# Prefer the hybrid group, keep X25519 for clients that lack it
ssl_ecdh_curve X25519MLKEM768:X25519:prime256v1;
```

**Go services.** Since Go 1.24, crypto/tls enables X25519MLKEM768 by default, but only when `Config.CurvePreferences` is nil. Go also ignores the order of that list; it only decides which groups are enabled. If you set it, include the hybrid group:

```go
cfg := &tls.Config{
    MinVersion: tls.VersionTLS13,
    CurvePreferences: []tls.CurveID{
        tls.X25519MLKEM768, // must be listed, or it is disabled
        tls.X25519,
    },
}
```

Note the common trap: if your code set `CurvePreferences` years ago to `[]tls.CurveID{tls.X25519, tls.CurveP256}`, it silently **opts you out** of the new default. Search your codebase for it, or simply delete the field and let Go choose. (`GODEBUG=tlsmlkem=0` turns the default off, which is worth knowing when debugging.)

**Managed load balancers and CDNs** usually expose this as a TLS policy. Check your provider's documentation for a post-quantum policy and switch to it.

## Step 3: test clients, not just servers

Upgrade outbound clients too: your services calling third-party APIs, your CLI tools, your mobile apps. OpenSSL 3.5 includes the hybrid group in its default key shares; older OpenSSL builds and some language runtimes do not. List your TLS stacks:

```bash
# Quick inventory inside a container image
openssl version
python -c "import ssl; print(ssl.OPENSSL_VERSION)"
node -p "process.versions.openssl"
```

## Step 4: watch for breakage

Roll out gradually and watch for handshake failures, especially from enterprise networks with TLS-inspecting proxies. Keep classical groups in the list as a fallback so a broken middlebox degrades the connection to X25519 rather than failing it.

## Step 5: start the signature plan now

Post-quantum certificates are not yet broadly trusted on the public web, so for public TLS the work is preparation:

- **Inventory** every place you sign things: TLS certificates, code signing, package signing, JWT and SAML signing keys, SSH host keys, firmware.
- **Check HSM and KMS support** for ML-DSA.
- **Prefer short-lived certificates and automated issuance**, so swapping algorithms is a config change.
- **For internal PKI** you control both ends; pilot ML-DSA or hybrid certificates there first.

## Crypto agility is the real goal

Every migration so far (SHA-1, RSA-1024, TLS 1.0) took years because algorithm choices were hard-coded. Put algorithm selection behind configuration, centralise TLS settings in shared libraries or your mesh, and keep an up-to-date inventory. December 2026 is a good reminder that the next deadline may arrive sooner than planned.
