---
title: "Storing passwords in 2026: Argon2id parameters, migrating old hashes, and NIST's current password rules"
dek: "Passkeys are the future, but almost every system still stores passwords, and breaches turn weak storage into account takeovers everywhere users reused them. This post explains why fast hashes fail, how memory-hard Argon2id works and which parameters to use, how to migrate legacy hashes without forcing resets, and the user-facing rules NIST SP 800-63B now requires."
date: 2026-09-30
topic: security
tags: [passwords, argon2, hashing, authentication, nist]
takeaways:
  - "Hash passwords with a slow, salted, memory-hard function, never a fast hash and never reversible encryption; Argon2id is the default choice, with OWASP's minimum of 19 MiB memory, 2 iterations and parallelism 1, and RFC 9106 recommending much more memory where possible."
  - "Store the algorithm and parameters with each hash (PHC string format) so you can raise costs later; upgrade legacy hashes by rehashing at login, or wrap them immediately in a stronger hash so no user is left on MD5."
  - "NIST's rules: at least 15 characters for single-factor passwords, at least 64 allowed, no composition rules, no forced periodic changes, blocklist known-bad passwords, allow paste and password managers, and rate-limit failed attempts."
sources:
  - title: "Password Storage Cheat Sheet"
    publisher: OWASP Cheat Sheet Series
    url: https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
  - title: "RFC 9106: Argon2 Memory-Hard Function for Password Hashing and Proof-of-Work Applications"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc9106
  - title: "NIST SP 800-63B: Authentication and Authenticator Management"
    publisher: NIST
    url: https://pages.nist.gov/800-63-4/sp800-63b.html
---

Every year brings breaches of password databases, and the damage depends almost entirely on **how** the passwords were stored. Stored well, a stolen database gives attackers an expensive guessing problem, one password at a time. Stored badly, it gives them most users' actual passwords within hours, which they then try on email, banking and every other site.

## Hash, don't encrypt, and don't hash fast

OWASP's Password Storage Cheat Sheet starts with the basics:

- **Hash, don't encrypt.** A hash is one-way. Encryption is reversible, so whoever gets the key gets every password. Encryption only makes sense in the rare case where the system genuinely must recover the original.
- **Salt every password.** A unique random salt per password defeats precomputed lookup tables, and means identical passwords produce different hashes. Modern password hashing libraries generate and store salts for you.
- **Use a deliberately slow, tunable function.** General-purpose hashes like SHA-256 are designed to be **fast**, and attackers with GPUs can try billions of guesses per second. Password hashing functions have a **work factor** that makes each guess expensive. Tune it so one hash takes well under a second on your servers, and raise it as hardware improves.

NIST SP 800-63B puts it as a requirement: passwords **shall be salted and hashed** with a suitable password hashing scheme that takes a password, a salt and a cost factor, so that each guess is expensive for an attacker holding the hash file.

## Why memory-hard: Argon2id

Raising **CPU** cost alone favors attackers with specialized hardware (GPUs, ASICs), which compute cheaply in parallel. **Memory-hard** functions also require a lot of **RAM** per guess. Memory is expensive to parallelize, which narrows the attacker's advantage.

**Argon2**, standardized in **RFC 9106** (2021), has three variants. **Argon2id** is the primary one, which every implementation must support. It runs as data-independent Argon2i for the first half of the first pass and as data-dependent Argon2d for the rest, giving both side-channel protection and resistance to time-memory trade-off attacks.

Its parameters:

- **m**: memory in KiB
- **t**: iterations (passes over memory)
- **p**: parallelism (lanes)
- plus a **salt** (RFC 9106 recommends 128 bits) and an output **tag length** (256 bits recommended)

### Which parameters?

The sources give different points on the same curve:

| Source | Memory | Iterations | Parallelism |
|---|---|---|---|
| RFC 9106 first recommendation | 2 GiB | 1 | 4 |
| RFC 9106 for memory-constrained setups | 64 MiB | 3 | 4 |
| OWASP minimum | 19 MiB | 2 | 1 |
| OWASP equivalents | 12 MiB, t=3 · 7 MiB, t=5 | | 1 |

The RFC's figures target environments that can afford large memory per hash. OWASP's minimums are a floor for busy web login services, where each concurrent login allocates that much memory. Benchmark on your own hardware: use as much memory as your login concurrency allows, then add iterations to reach your latency budget.

### If you can't use Argon2id

OWASP's ordering:

- **scrypt**, also memory-hard: N=2¹⁷, r=8, p=1.
- **bcrypt** for legacy systems: work factor **at least 10**. bcrypt only uses the first **72 bytes** of input.
- **PBKDF2** when **FIPS-140** compliance requires it: HMAC-SHA-256 with **600,000** iterations.

A bcrypt trap: **pre-hashing** long passwords with a fast hash before bcrypt seems like a fix for the 72-byte limit. But a raw binary digest can contain null bytes that truncate input in some implementations, and if that inner hash is used elsewhere and leaks, attackers can match it directly (**password shucking**). If you must pre-hash, encode the digest (for example base64) and use an HMAC with a pepper.

## Peppers: defense in depth

A **pepper** is a secret added to every password, stored **outside** the database in a secrets manager or HSM. If attackers steal only the database, they can't even start guessing. It can be applied before hashing or as an HMAC key on the result. OWASP's caveats: it's an extra layer, not a replacement for proper hashing, and **rotating** it means users must reset passwords, since you can't re-pepper hashes you can't reverse.

## Store parameters, upgrade over time

Save the algorithm and parameters **with each hash**, in the PHC string format that most libraries produce:

```text
$argon2id$v=19$m=19456,t=2,p=1$<salt-b64>$<hash-b64>
```

That lets you raise costs later without breaking existing users:

- **Rehash on login.** After verifying a password against an old hash, compute a new hash with current parameters and replace the old one. Libraries often offer a `needs_rehash()` check.
- **Layering, for weak legacy hashes.** Users who never log in keep their old hashes indefinitely. For MD5 or SHA-1 hashes, don't wait: wrap them now, as `argon2id(md5_hash)`, and replace with a direct `argon2id(password)` at their next login. OWASP describes this approach.

## The user-facing rules: NIST SP 800-63B

Storage is half the story. NIST's current guidance (SP 800-63B, revision 4) also overturned decades of conventional password policy:

- **Length over complexity.** Passwords used as a **single factor** must be at least **15 characters**. Passwords used only within multi-factor authentication may be shorter, but at least **8**. Allow at least **64** characters, accept all printable ASCII plus space, and accept Unicode.
- **No composition rules.** Don't require mixes of character types. They push users towards predictable patterns.
- **No forced periodic changes.** Only force a change when there's evidence of compromise.
- **Blocklist** commonly used, expected or compromised passwords, and make users choose another.
- **No hints or security questions** accessible to unauthenticated users.
- **Allow password managers and autofill**, and allow **paste**. Password managers make stronger passwords more likely.
- **Rate-limit** failed attempts on each account.

## A checklist

- [ ] Argon2id with benchmarked parameters, at or above OWASP's minimum. scrypt, bcrypt (≥10) or PBKDF2 (600k) only when required
- [ ] Unique salts (library-managed) and PHC-format hashes with parameters stored
- [ ] Rehash-on-login implemented, and legacy fast hashes wrapped now
- [ ] Optional pepper in a secrets manager or HSM, with a rotation plan
- [ ] NIST rules: length ≥15 for single factor, no composition rules or forced rotation, blocklist, paste allowed, rate limiting
- [ ] A path to passkeys or MFA, so passwords become less important over time

## In short

Hash passwords with a salted, slow, memory-hard function: Argon2id at or above OWASP's 19 MiB, t=2, p=1 floor, with more memory where you can afford it, falling back to scrypt, bcrypt or PBKDF2 only when needed. Store parameters with each hash, rehash on login, and wrap legacy fast hashes immediately. On the user side, follow NIST: long passwords, no composition rules or forced rotation, blocklists, password managers and paste allowed, and rate limiting, while moving users towards passkeys.
