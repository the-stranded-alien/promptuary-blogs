---
title: "JWT verification pitfalls: alg=none, RS256/HS256 confusion and the checks that actually protect you"
dek: "A JWT verifier that trusts the token's own alg header can be forged with nothing but your public key. This post builds that broken verifier, forges admin tokens two ways, and shows which settings in a modern library (PyJWT) stop each attack, plus the claim checks RFC 8725 says you must do."
date: 2026-03-16
topic: security
tags: [jwt, authentication, oauth, web-security, python]
takeaways:
  - "The token's alg header is attacker-controlled: if the verifier picks the algorithm from it, 'none' skips the signature, and HS256 with your RSA public key as the secret passes."
  - "Pin the algorithm on the server (algorithms=['RS256']) and use each key with exactly one algorithm, as RFC 8725 requires."
  - "A valid signature isn't authorization: require exp, and validate iss, aud and typ every time; never fetch keys from URLs inside the token."
sources:
  - title: "RFC 8725: JSON Web Token Best Current Practices"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc8725.html
  - title: "Critical vulnerabilities in JSON Web Token libraries"
    publisher: Auth0 blog (Tim McLean)
    url: https://auth0.com/blog/critical-vulnerabilities-in-json-web-token-libraries/
  - title: "Usage examples"
    publisher: PyJWT documentation
    url: https://pyjwt.readthedocs.io/en/stable/usage.html
---

JSON Web Tokens are everywhere: OAuth access tokens, session cookies, service-to-service auth, MCP servers. A JWT is three base64url parts: a header, a payload and a signature over the first two. The header says which algorithm made the signature:

```json
{"alg": "RS256", "typ": "JWT"}
```

That header is the root of the most famous JWT bugs. In 2015, Tim McLean showed that several libraries let the *token* choose how it would be verified. His summary is that attackers control the choice of algorithm. RFC 8725, the IETF's JWT best practices, turned the lessons into rules. Here they are as working code.

## A verifier that trusts the header

```python
def naive_verify(token, key):
    h, p, s = token.split(".")
    alg = json.loads(unb64(h))["alg"]                 # the token decides
    msg = f"{h}.{p}".encode()
    if alg == "none":
        return json.loads(unb64(p))
    if alg == "HS256":
        if hmac.compare_digest(unb64(s), hmac.new(key, msg, sha256).digest()):
            return json.loads(unb64(p))
        raise ValueError("bad signature")
    if alg == "RS256":
        load_pem_public_key(key).verify(unb64(s), msg, PKCS1v15(), SHA256())
        return json.loads(unb64(p))
```

The server issues RS256 tokens with a private key and verifies them with the public key. It looks reasonable, and a legitimate token for `alice` with `role: user` verifies fine.

## Attack 1: alg=none

The JWT spec includes an "unsecured" algorithm, `none`, with an empty signature. Build a token with `{"alg": "none"}`, any payload you like and no signature:

```text
alg=none,  naive   : admin
```

RFC 8725 section 2.1 lists this first: "The algorithm can be changed to 'none' by an attacker."

## Attack 2: RS256 to HS256 confusion

This one is subtler. The verifier uses a single `key` variable, the RSA **public key** in PEM form. If the token claims `HS256`, the same bytes are used as an HMAC *secret*. But the public key is public. Anyone can compute an HMAC with it:

```python
h = b64(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
p = b64(json.dumps({"sub": "alice", "role": "admin"}).encode())
forged = f"{h}.{p}." + b64(hmac.new(public_key_pem, f"{h}.{p}".encode(), sha256).digest())
```

```text
HS256 w/ public key, naive: admin
```

That's a forged admin token made with nothing but the key you publish at `/.well-known/jwks.json`.

## What stops it

The same three tokens against PyJWT 2.15, with the algorithm pinned by the server:

```python
jwt.decode(token, public_key_pem, algorithms=["RS256"], options={"require": ["exp", "sub"]})
```

```text
legit    : accepted role=user
alg=none : rejected (InvalidAlgorithmError: The specified alg value is not allowed)
confusion: rejected (InvalidAlgorithmError: The specified alg value is not allowed)
```

Two more safety nets showed up in testing:

- Calling `jwt.decode` **without** `algorithms` raises: "It is required that you pass in a value for the 'algorithms' argument".
- Even with a sloppy `algorithms=["HS256", "RS256"]`, PyJWT refused the confusion token with `InvalidKeyError`: "The specified key is an asymmetric key or x509 certificate and should not be used as an HMAC secret."

Don't rely on the second net. RFC 8725 section 3.1 states the actual rule: libraries "MUST enable the caller to specify a supported set of algorithms and MUST NOT use any other algorithms", and "each key MUST be used with exactly one algorithm". If you need several algorithms, use different keys and pick key *and* algorithm from your own configuration by `kid`, as McLean recommended.

## A valid signature is only step one

A correctly signed token can still be the wrong token. RFC 8725's other rules cover that:

- **Expiry.** Require `exp` so tokens without one are rejected, not treated as eternal, and allow only a small clock leeway (PyJWT's `leeway`).
- **Issuer.** Validate `iss` against the exact issuer you trust, especially if several issuers share a library or key store.
- **Audience.** Section 3.9: the relying party "MUST validate the audience value". A token minted for another service shouldn't work on yours, even from the same identity provider. This is the core of MCP's and OAuth's protection against token passthrough.
- **Type.** Section 3.11 recommends explicit typing with `typ` (for example `at+jwt` for OAuth access tokens), so an ID token or a token of another kind can't stand in for an access token.
- **Don't let the token pick the key.** Section 3.10 warns against blindly following `jku` or `x5u` headers, which can point at an attacker's URL. Treat `kid` as a lookup into *your* allowlisted key set, never as a file path or a database query fragment.
- **Strong HMAC secrets.** Section 2.2 notes that weak symmetric keys fall to offline brute force once an attacker has a single token. Use at least 256 random bits, never a human-chosen password.

Putting it together:

```python
claims = jwt.decode(
    token,
    key=jwks_client.get_signing_key_from_jwt(token).key,   # kid -> key from YOUR trusted JWKS URL
    algorithms=["RS256"],                                  # pinned
    audience="https://api.example.com",
    issuer="https://auth.example.com/",
    options={"require": ["exp", "iat", "iss", "aud", "sub"]},
    leeway=30,
)
```

## Checklist for code review

- [ ] Algorithms are fixed in server config, never read from the token.
- [ ] `none` can't be enabled by any code path in production.
- [ ] Each key has exactly one algorithm. HMAC secrets and RSA keys are never interchangeable.
- [ ] `exp`, `iss` and `aud` are required and validated. `typ` is checked where token types could be confused.
- [ ] Keys come from a fixed, trusted JWKS URL. `jku`, `x5u` and file-path `kid`s are ignored.
- [ ] Authorization (scopes, roles) is checked *after* verification, per request.

## In short

The signature protects the token only if the server, not the token, decides how to check it. Pin the algorithm, give each key one algorithm, and treat every header field as attacker input. Then validate expiry, issuer, audience and type before trusting a single claim.
