---
title: "Passkeys for developers: how WebAuthn sign-in works and what your server must verify"
dek: "Passkeys replace passwords with a key pair bound to your site, which makes them phishing-resistant by construction. This post walks through the two WebAuthn ceremonies, the checks your server must not skip, autofill sign-in with conditional UI, and the rollout and recovery decisions that make or break adoption."
date: 2026-01-07
topic: security
tags: [passkeys, webauthn, authentication, web-security, identity]
takeaways:
  - "A passkey is a WebAuthn discoverable credential: the private key stays on the user's device or password manager, and your server stores only a public key."
  - "Phishing resistance comes from scoping: the browser only uses a credential on origins of the relying party it was created for, so a look-alike domain gets nothing."
  - "Your server must check the challenge, origin, RP ID hash, user presence and verification flags, and the signature; use a maintained library rather than writing the verification yourself."
sources:
  - title: "Web Authentication: An API for accessing Public Key Credentials, Level 3"
    publisher: W3C
    url: https://www.w3.org/TR/webauthn-3/
  - title: "What are passkeys?"
    publisher: passkeys.dev
    url: https://passkeys.dev/docs/intro/what-are-passkeys/
  - title: "Sign in with a passkey through form autofill"
    publisher: web.dev
    url: https://web.dev/articles/passkey-form-autofill
---

Passwords fail in predictable ways: they're reused, phished, stuffed from old breaches and stored badly. **Passkeys** remove the shared secret. passkeys.dev puts it plainly: "Passkeys are a replacement for passwords." Instead of something the user remembers and types, a passkey is a key pair. The private key stays on the user's devices, unlocked with a fingerprint, face or screen lock. The server stores only the public key, so a database breach leaks nothing an attacker can sign in with.

Under the hood, a passkey is a **WebAuthn** credential. The W3C spec's glossary lists "passkey" as another name for a *client-side discoverable credential*. Here's how it works and what you have to get right.

## Why passkeys resist phishing

Every WebAuthn credential is **scoped to a relying party** (RP), identified by an RP ID that is your domain, for example `example.com`. The spec says the credential "can only be accessed by origins belonging to that Relying Party". The browser enforces this, not the user. A pixel-perfect copy of your sign-in page on `examp1e.com` can ask for a passkey all day: the browser won't offer the credential for `example.com`, and anything it does produce is signed over the wrong origin, which your server rejects.

That's the key difference from passwords and one-time codes. Those depend on a human noticing the wrong domain. passkeys.dev notes that trust no longer depends on a person checking they're on the right site.

## Ceremony 1: registration

```text
browser                          your server
  |  "create a passkey"  -------->  generate random challenge, user handle
  |  <---- PublicKeyCredentialCreationOptions (rp.id, user, challenge, algs)
  |  navigator.credentials.create()
  |     authenticator makes a key pair scoped to rp.id, user verifies
  |  attestation response  ------->  verify, then store:
  |                                  credential ID, public key, sign count,
  |                                  user handle, transports, backup flags
```

Key options:

- **`challenge`**: random bytes from your server, single use, short-lived. It's what makes a captured response impossible to replay.
- **`user.id`**: an opaque, random user handle. Never use an email address or anything personal, because it's stored on the authenticator.
- **`residentKey: "required"`**: makes it a *discoverable* credential, a passkey, so users can sign in without typing a username first.
- **`userVerification: "preferred"` or `"required"`**: ask for biometrics or a PIN, not just a tap.
- **`pubKeyCredParams`**: the algorithms you accept. ES256 (-7) is widely supported; include RS256 (-257) for some older authenticators.

## Ceremony 2: authentication

```text
browser                          your server
  |  "sign in"  ----------------->  new random challenge
  |  <---- PublicKeyCredentialRequestOptions (challenge, rpId)
  |  navigator.credentials.get()
  |     authenticator signs (authenticatorData || hash(clientDataJSON)), user verifies
  |  assertion  ------------------>  verify, then sign the user in
```

## What your server must verify

This is where implementations go wrong. For an assertion, check at minimum:

1. **Challenge.** `clientDataJSON.challenge` equals the challenge *you* issued for this session, it hasn't been used, and it hasn't expired.
2. **Type and origin.** `clientDataJSON.type` is `webauthn.get` (or `webauthn.create` when registering), and `origin` is exactly one of your allowed origins, scheme and port included.
3. **RP ID hash.** The first 32 bytes of `authenticatorData` are the SHA-256 of your RP ID.
4. **Flags.** User Present is set, and User Verified is set if your policy requires verification.
5. **Credential.** The credential ID belongs to a known credential. For discoverable sign-in, look up the user by the returned user handle and check it matches.
6. **Signature.** Verify it over `authenticatorData || SHA-256(clientDataJSON)` with the stored public key and its algorithm.
7. **Sign count.** If the stored and new counters are non-zero, the new one should be higher. Many synced passkeys always report 0, so treat a decrease as a signal, not an automatic lockout.

Use a maintained WebAuthn server library for your language rather than parsing CBOR and verifying signatures yourself. Your job is to supply the right *policy*: origins, RP ID, verification requirement, and challenge storage.

## Sign-in UX: autofill with conditional UI

The smoothest pattern makes passkeys appear in the browser's autofill list, next to saved passwords. web.dev describes the setup:

```html
<input type="text" name="username" autocomplete="username webauthn" autofocus>
```

```js
const caps = await PublicKeyCredential.getClientCapabilities?.();
if (caps?.conditionalGet) {
  const options = await fetch("/webauthn/options").then(r => r.json());
  const cred = await navigator.credentials.get({
    publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
    mediation: "conditional",          // no modal; show passkeys in autofill
  });
  await fetch("/webauthn/verify", { method: "POST", body: JSON.stringify(cred.toJSON()) });
}
```

The call stays pending until the user picks a passkey from autofill. If they type a password instead, it never resolves and your normal form continues. Users who have passkeys get one-tap sign-in, and everyone else sees the form they know.

## Synced passkeys, attestation and recovery

- **Synced vs device-bound.** Most consumer passkeys sync through a platform or password manager, so losing a phone doesn't lose the account. Security keys are device-bound. The registration response's backup flags tell you which kind you got, and some high-assurance systems require device-bound keys.
- **Attestation is optional.** It's a statement about the authenticator's make and model. Consumer sites usually don't request it. Enterprises use it to allow only approved hardware.
- **Let users have several passkeys.** One per platform or manager, plus a security key if they want. Show them in account settings with names and last-used dates.
- **Recovery is the real security boundary.** If "forgot passkey" falls back to an SMS code, that's your weakest link. Prefer recovery through another registered passkey, verified email *plus* a waiting period, or support-assisted identity checks for high-value accounts.

## A rollout plan

1. **Add passkeys alongside passwords.** Offer creation after a successful password sign-in, when the user has just proven who they are.
2. **Turn on autofill sign-in** with conditional UI on the username field.
3. **Measure:** passkey creation rate, sign-in success rate and failures by browser and platform.
4. **Reduce reliance on passwords** for accounts that have passkeys: hide the password field by default, then allow password-free accounts.
5. **Harden recovery** before you remove passwords for anyone.

## In short

A passkey is a WebAuthn key pair scoped to your domain. The private key never leaves the user's devices, and the server keeps only a public key. The browser refuses to use it on the wrong origin, so phishing doesn't work against it. Verify challenge, origin, RP ID hash, flags and signature with a maintained library, offer sign-in through autofill, allow several passkeys per account, and treat account recovery as part of the design, because that's where attackers will go next.
