---
title: "Idempotency keys: making POST safe to retry"
dek: "Networks fail after the server has done the work but before the client hears back. Retrying a GET or PUT is fine; retrying a POST that charges a card is not, unless the API supports idempotency keys. This post explains the HTTP semantics, the Idempotency-Key header being standardized at the IETF, how Stripe implements it, and how to build it correctly with concurrency, fingerprints and expiry."
date: 2026-07-27
topic: engineering
tags: [api-design, http, idempotency, reliability, payments]
takeaways:
  - "HTTP defines PUT, DELETE and safe methods as idempotent, so clients can retry them after a failure; POST and PATCH aren't, so a blind retry can charge twice."
  - "With an Idempotency-Key, the client sends a unique key (a UUID) per logical operation and reuses it on retries; the server stores the first result and replays it, and Stripe even replays saved 500s."
  - "Build it carefully: reserve the key atomically before doing work, return 409 to concurrent duplicates, return 422 when a key is reused with a different payload, keep records for a published window, and commit the key with the side effect."
sources:
  - title: "RFC 9110: HTTP Semantics, section 9.2.2 Idempotent Methods"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc9110#section-9.2.2
  - title: "The Idempotency-Key HTTP Header Field (Internet-Draft)"
    publisher: IETF httpapi working group
    url: https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/
  - title: "Idempotent requests"
    publisher: Stripe API reference
    url: https://docs.stripe.com/api/idempotent_requests
---

Here's the failure that idempotency keys exist for: a client sends `POST /payments`, the server charges the card, commits, and starts writing the response, and then the connection drops. The client sees a timeout. Did the payment happen? It can't know. If it retries, it might charge twice. If it doesn't, the order might never be paid.

Timeouts, load balancer resets, mobile networks and process restarts make this routine at scale. The fix is to make the operation **safe to repeat**.

## What HTTP already guarantees

RFC 9110 defines a method as **idempotent** if "the intended effect on the server of multiple identical requests with that method is the same as the effect for a single such request." **PUT, DELETE** and the **safe** methods (GET, HEAD, OPTIONS) are idempotent. That's why clients and proxies may retry them automatically after a communication failure: repeating them has the same intended effect, even if the response differs.

**POST and PATCH aren't idempotent.** RFC 9110 says a client **SHOULD NOT** automatically retry a non-idempotent request unless it has some way to know the semantics are actually idempotent, or to detect that the original was never applied. Idempotency keys provide exactly that.

## The Idempotency-Key header

The IETF httpapi working group's draft standardizes a pattern that payment APIs popularized:

```http
POST /v1/payments HTTP/1.1
Idempotency-Key: 8e03978e-40d5-43e8-bc93-6894a57f9324
Content-Type: application/json

{"amount": 4200, "currency": "usd", "source": "tok_..."}
```

The rules in the draft:

- The client generates the key. It **MUST be unique** and **MUST NOT** be reused with a different request payload. A **UUID** or similar random identifier is recommended.
- The server uses it to recognize **retries of the same request** and avoid repeating the effect.
- Error handling the draft recommends:
  - **400 Bad Request** if the key is required but missing, with a link to documentation.
  - **422 Unprocessable Content** if the key is reused with a **different payload**.
  - **409 Conflict** if a retry arrives while the **original is still being processed**.
- Servers **may** fingerprint the payload to detect key reuse, and **may** expire keys, in which case they should publish the expiry policy.

## How Stripe does it

Stripe's API reference describes a mature implementation (for its v1 API):

- Stripe saves the **status code and body** of the first request with a given key once the endpoint starts executing. Retries return the saved response, **including 500 errors**. A retry gets the same answer, not a second attempt.
- Keys can be up to **255 characters**. Stripe suggests **V4 UUIDs** and warns against putting sensitive data like email addresses in keys.
- Keys are removed after they're **at least 24 hours old**. Reuse after that is treated as a new request.
- Incoming parameters are **compared** with the original's, and a mismatch is an error.
- Results aren't saved if the request **failed validation** or **conflicted with a concurrent request**, because execution never began. Those can simply be retried.
- Don't send keys on GET or DELETE: they're idempotent by definition.

## Building it yourself

The simple version, "check if we've seen this key; if not, do the work and save the result", has a race: two retries arriving together both see "not seen" and both charge. A correct design reserves the key **before** doing any work.

```sql
CREATE TABLE idempotency_keys (
  tenant_id     text,
  key           text,
  request_hash  text NOT NULL,          -- fingerprint of method + path + body
  status        text NOT NULL,          -- 'in_progress' | 'completed'
  response_code int,
  response_body jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key)
);
```

```text
1. INSERT (tenant, key, hash, 'in_progress') ON CONFLICT DO NOTHING
   - inserted → we own it, continue to step 2
   - conflict → read the row:
       hash differs            → 422 (key reused with a different payload)
       status = in_progress    → 409 (still processing; retry later)
       status = completed      → return the stored response
2. Do the work.
3. In the SAME transaction as the business write (if possible):
   UPDATE ... SET status='completed', response_code=..., response_body=...
4. Return the response.
```

Design decisions that matter:

- **Scope keys** per tenant or API key, so one customer's key can't collide with another's or reveal their responses.
- **Commit atomically.** If the side effect (inserting the payment row) and the "completed" update are in one database transaction, a crash can't leave a done-but-unrecorded operation. For calls to external systems, pass the idempotency key **downstream** (most payment providers accept one) so the external effect is deduplicated too.
- **Handle stuck `in_progress` rows.** If a worker crashes mid-request, the key stays locked. Add a lease timeout after which a retry may take over, and make sure the work itself can be resumed or safely redone.
- **Decide what to store for errors.** Stripe replays 500s, which is predictable but means a transient failure "sticks" to that key. An alternative is to not store failures that happened before any side effect, so the client can retry with the same key. Whatever you choose, **document it**.
- **Fingerprint the request** (hash of method, path and canonicalized body) to catch client bugs that reuse keys.
- **Expire records** after a published window (24 hours is common) to bound storage.

## Client-side rules

- Generate **one key per logical operation**, such as when the user clicks "Pay", and **reuse it on every retry** of that operation. A new key per retry defeats the purpose.
- Persist the key with the pending operation (in a local DB or job record) so retries after a client restart reuse it.
- Retry with **exponential backoff and jitter**. Treat 409 as "wait and retry", 422 as a bug, and 4xx validation errors as "don't retry".

## Beyond HTTP

The same idea underlies **message consumers** (deduplicate by message ID before applying effects), **webhook receivers** (deduplicate by event ID, since providers deliver at least once) and **job queues** (a unique constraint on a job key). Each needs a unique ID per logical operation, an atomic "claim", and a stored outcome.

## In short

Retries are inevitable, and only idempotent operations are safe to retry. HTTP makes PUT, DELETE and GET idempotent, and idempotency keys extend that to POST: the client sends a unique key per operation and reuses it on retries, and the server stores and replays the first result. Implement it with an atomic reservation (409 for in-flight duplicates, 422 for reused keys with different payloads), commit the outcome with the side effect, pass keys downstream, and publish your expiry and error-replay policy.
