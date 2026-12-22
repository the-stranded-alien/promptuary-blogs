---
title: "Validating JWTs correctly: the attacks behind RFC 8725 and a checklist that stops them"
dek: "JSON Web Tokens are everywhere: OAuth access tokens, OpenID Connect ID tokens, service credentials. Most JWT vulnerabilities aren't broken cryptography but validation mistakes: trusting the alg header, accepting tokens meant for someone else, following attacker-supplied key URLs. This post walks through the attacks catalogued in RFC 8725 and the checks every verifier needs."
date: 2026-07-29
topic: security
tags: [jwt, authentication, oauth, api-security, rfc]
takeaways:
  - "Never let the token choose its own algorithm: pin the allowed algorithms in the verifier, bind each key to exactly one algorithm, and reject 'none'. That stops the alg-none and RS256-to-HS256 confusion attacks."
  - "A valid signature only proves who issued the token. Also check that the issuer owns the key, that the audience is you, expiry and not-before, and the token type, so a token issued for another service or purpose is rejected."
  - "Treat header fields as attacker input: sanitize kid before lookups, never fetch jku or x5u URLs from tokens, and use strong random keys rather than passwords for HMAC."
sources:
  - title: "RFC 8725: JSON Web Token Best Current Practices"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc8725
  - title: "RFC 7519: JSON Web Token (JWT)"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc7519
  - title: "RFC 9068: JWT Profile for OAuth 2.0 Access Tokens"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc9068
---

A JWT is three base64url parts: a **header** (`{"alg":"RS256","kid":"key-1","typ":"at+jwt"}`), a **claims set** (`iss`, `sub`, `aud`, `exp`, ...) and a **signature**. Verifying one sounds like a single library call. In practice, the long history of JWT vulnerabilities comes from what that call does *not* check, and from trusting values the attacker controls.

RFC 8725, *JSON Web Token Best Current Practices*, catalogues those attacks and the required mitigations. Here they are, grouped by the mistake behind them.

## Mistake 1: letting the token pick the algorithm

The header's `alg` field tells the verifier how the token was signed. Some libraries trusted it, which RFC 8725 describes as leading to two classic attacks:

- **`alg: none`.** The attacker sets the algorithm to "none", strips the signature, and some libraries "validate" the token without checking any signature.
- **RS256 → HS256 confusion.** The server expects RSA signatures and has the RSA **public** key. The attacker signs a token with **HMAC**, using that public key (which is public) as the HMAC secret, and sets `alg: HS256`. A library that picks the algorithm from the header verifies the HMAC with the public key, and it matches.

The mitigations in sections 3.1 and 3.2:

- Libraries **MUST** let the caller specify the allowed algorithms and **MUST NOT** use any others.
- **Each key MUST be used with exactly one algorithm**, checked at verification time.
- Applications **MUST** only allow cryptographically current algorithms appropriate to their use.

```python
# Good: algorithms pinned by the verifier, not read from the token
claims = jwt.decode(token, key=public_key, algorithms=["RS256"],
                    audience="https://api.example.com", issuer="https://id.example.com")
```

If your library's verify function doesn't take an allowed-algorithms list, or defaults to whatever the header says, replace it.

## Mistake 2: weak HMAC keys

With HS256, anyone who knows the secret can mint tokens, and an attacker holding one token can brute-force a weak secret offline. Section 3.5 says human-memorable passwords **MUST NOT** be used directly as HMAC keys. Use at least 256 bits of random key material, stored as a secret. Prefer asymmetric algorithms (RS256, ES256, EdDSA) whenever the verifier isn't also the issuer, so verifiers never hold signing power.

## Mistake 3: a valid signature from the wrong context

A signature proves **who signed**, not **who the token is for** or **what it's for**. RFC 8725 calls the result **substitution** and **cross-JWT confusion**: a token issued for one purpose or recipient gets replayed somewhere else.

The required checks:

- **Issuer (`iss`)**, section 3.8: when present, the application **MUST** validate that the signing keys **belong to that issuer**. With OpenID Connect, the issuer URL leads to metadata whose `jwks_uri` lists its keys. Accepting a token signed by "any key in my trust store" lets one issuer impersonate another.
- **Subject (`sub`)**: it must correspond to a valid subject at your application for that issuer.
- **Audience (`aud`)**, section 3.9: if the issuer serves more than one relying party, tokens **MUST** carry an audience, and you **MUST** reject tokens whose audience is missing or isn't you. Without this, an access token for a low-value API works against your payments API if both trust the same identity provider.
- **Time claims (`exp`, `nbf`)** from RFC 7519: reject expired and not-yet-valid tokens, with a small clock-skew allowance (seconds to a couple of minutes, not hours).
- **Type (`typ`)**, section 3.11: explicit typing stops one kind of JWT being accepted as another. RFC 9068's OAuth access tokens use `typ: at+jwt`, and resource servers should reject anything else. That's what stops an **ID token** being sent to an API as an access token.
- Section 3.12: when one issuer issues several kinds of JWT, their validation rules **MUST be mutually exclusive**, through distinct types, required claims or header values, so a token of one kind always fails another kind's validation.

## Mistake 4: trusting header fields as inputs

Some header parameters drive server-side lookups, and section 3.10 says not to trust them:

- **`kid` (key ID)** is used to find the verification key. Validate or sanitize it before using it in a database or directory query, since it's a classic injection vector. Better still, look it up in an in-memory map of known keys.
- **`jku` (JWK Set URL)** and **`x5u` (X.509 URL)** tell the server where to fetch keys. Blindly following them lets an attacker point you at **their own keys**, or use your server for **SSRF**. Configure the key source (your issuer's `jwks_uri`) yourself and ignore URLs in tokens, or at minimum match them against a strict allow-list.

## A verification checklist

For every JWT you accept:

- [ ] Algorithm pinned by configuration, `none` rejected, one algorithm per key
- [ ] Key fetched from the **configured** issuer's JWKS (cached, refreshed on unknown `kid`, with rate limits). Never from `jku` or `x5u` in the token
- [ ] Signature verified with that key
- [ ] `iss` equals the expected issuer, and the key belongs to it
- [ ] `aud` contains **this** service's identifier
- [ ] `exp` in the future and `nbf` in the past, with small skew
- [ ] `typ` matches the expected kind (`at+jwt` for OAuth access tokens per RFC 9068)
- [ ] Required claims present (`sub`, scopes) and authorization decisions based on them
- [ ] HMAC keys are random and at least 256 bits. Prefer asymmetric signatures across trust boundaries

## Design notes beyond validation

- **Short lifetimes.** JWTs are hard to revoke because verification is offline. Keep access tokens short-lived (minutes) and use refresh tokens or sessions for continuity.
- **Signed isn't encrypted.** Anyone can base64-decode a JWS and read the claims, so don't put secrets or unnecessary personal data in them.
- **Keep tokens out of the browser where you can.** For browser apps, a backend-for-frontend with cookies avoids exposing bearer tokens to JavaScript.
- **Use maintained libraries** with secure defaults, and keep them updated. Most historical JWT CVEs were library bugs of exactly the kinds above.

## In short

JWT security comes down to validation discipline. Pin algorithms and bind each key to one, so `alg: none` and RS-to-HS confusion fail. Use strong keys. Check issuer-key binding, audience, expiry and token type, so tokens from the wrong context are rejected even with valid signatures. Treat `kid`, `jku` and `x5u` as attacker input. RFC 8725 is short and worth reading in full. Most real-world JWT bugs are in it.
