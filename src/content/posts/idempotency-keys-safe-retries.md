---
title: "Idempotency keys: making retries safe for payments, webhooks and agent tool calls"
dek: "Retries are only safe when repeating a request can't repeat its effect. In a simulation with 30% of responses lost, naive retries turned 1,000 payments into 1,419 charges; idempotency keys brought it back to exactly 1,000. Here's the server-side design, with the edge cases that matter."
date: 2025-05-26
topic: engineering
tags: [api-design, reliability, distributed-systems, agents, databases]
takeaways:
  - "A timeout doesn't tell you whether the server acted; retrying a non-idempotent POST can repeat the side effect, which RFC 9110 says clients should not do automatically."
  - "An idempotency key names one logical operation: the server stores the key, a fingerprint of the request and the result, and replays the result on retry."
  - "Commit the key record and the side effect atomically when you can; when the work calls an external system, record an in-progress state and return 409 to concurrent retries."
sources:
  - title: "RFC 9110: HTTP Semantics, section 9.2.2 Idempotent Methods"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2
  - title: "The Idempotency-Key HTTP Header Field"
    publisher: IETF HTTPAPI working group (Internet-Draft)
    url: https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/
  - title: "Idempotent requests"
    publisher: Stripe API reference
    url: https://docs.stripe.com/api/idempotent_requests
---

Every retry policy has a hidden assumption: that sending the request again is harmless. For a `GET`, it is. For "charge this card", "send this email" or an agent's "create this ticket" tool call, it isn't. Worse, a timeout tells you nothing about whether the server already did the work. The request may have failed, or the server may have done the work and the *response* got lost.

RFC 9110 puts it formally. A method is idempotent if repeating it has the same intended effect as sending it once. `PUT`, `DELETE` and safe methods qualify, and a client *SHOULD NOT* automatically retry a non-idempotent request unless it has some means to know it's safe. Idempotency keys are that means.

## The failure, measured

A payments endpoint backed by SQLite, four client threads making 250 payments each, and a network that loses **30% of responses after the server has acted**. Clients retry up to five times when they don't get an answer.

```text
naive retries   : 1000 payments intended -> 1419 charges, 288 customers charged more than once
idempotency keys: 1000 payments intended -> 1000 charges,   0 customers charged more than once
```

Nothing exotic happened in the naive run. Every duplicate charge came from a correct-looking retry after a lost response.

## How idempotency keys work

The client generates a unique key for each *logical operation* and sends the same key on every retry of it (as an `Idempotency-Key` header, in the IETF draft and in Stripe's API). The server stores three things per key:

1. the key,
2. a **fingerprint** of the request (a hash of the canonical payload),
3. the **result**: status and response body.

On each request:

```python
def charge_idempotent(conn, key, req):
    h = sha256(json.dumps(req, sort_keys=True).encode()).hexdigest()
    conn.execute("begin immediate")
    row = conn.execute("select request_hash, status, response from idem where key=?", (key,)).fetchone()
    if row:
        conn.execute("commit")
        if row[0] != h:      return {"error": 422, "detail": "key reused with a different request"}
        if row[1] != "done": return {"error": 409, "detail": "original request still in progress"}
        return json.loads(row[2]) | {"replayed": True}
    conn.execute("insert into idem values (?, ?, 'started', null)", (key, h))
    cid = conn.execute("insert into charges(customer, amount) values (?, ?)",
                       (req["customer"], req["amount"])).lastrowid
    resp = {"ok": True, "charge_id": cid}
    conn.execute("update idem set status='done', response=? where key=?", (json.dumps(resp), key))
    conn.execute("commit")         # side effect and key record commit together
    return resp
```

```text
first call            {'ok': True, 'charge_id': 1001}
retry, same payload   {'ok': True, 'charge_id': 1001, 'replayed': True}
same key, new amount  {'error': 422, 'detail': 'key reused with a different request'}
```

The status codes follow the IETF draft: **400** if a required key is missing, **422** if a key is reused with a different payload, **409** if a retry arrives while the original is still being processed.

## The details that matter

**Atomicity is the whole game.** In the code above, the charge and the key record commit in one transaction. If the process crashes halfway through, neither exists, and a retry does the work exactly once. If they committed separately, a crash between them would leave either a charge with no record (a retry charges again) or a record with no charge (a retry replays a success that never happened). `BEGIN IMMEDIATE` also means two concurrent retries with the same key are processed one after the other, not side by side.

**External side effects need an explicit in-progress state.** When the work is a call to someone else's API, you can't wrap it in your database transaction. The pattern becomes:

1. Commit `(key, fingerprint, status='started')`.
2. Call the external service, passing it an idempotency key derived from yours if it supports one.
3. Commit the result and `status='done'`.

Concurrent retries during step 2 get **409**. A record stuck in `started` after a crash needs recovery. Either the external call was itself idempotent, so you can safely redo it, or you query the external system for the outcome before deciding. Without such a mechanism, you've only moved the problem.

**Decide what to store and replay.** Stripe saves the status code and body of the first request "after endpoint execution begins", including 500 errors, and returns that saved response on retry. Requests that fail validation, or conflict with a concurrent request, aren't saved, so they can be retried. Replaying errors is deliberately conservative: it stops a retry from accidentally completing a half-failed operation in a different way.

**Fingerprint the request.** Without a fingerprint, a client bug that reuses a key for a different payment silently returns the *old* payment's result. Hash a canonical form, such as sorted keys and normalized numbers, so equivalent requests match.

**Keys expire.** Stripe removes keys after at least 24 hours, and the IETF draft says resources should publish their expiration policy. The key table is a cache of recent operations, not a permanent ledger. Make sure your retry window is shorter than the expiry.

**Generate keys well, and keep them private.** Use random keys with enough entropy (Stripe suggests V4 UUIDs), never personal data like an email address. Scope them per client or account, so one tenant can't replay another's result.

## The same idea for agents and webhooks

- **Agent tool calls.** Models retry, frameworks retry, and a resumed agent may repeat its last step. Give every side-effecting tool an idempotency key derived from the run and step (for example, `run_id:step_id`), and have the tool server deduplicate. An agent asked to "send the invoice" should send it once, however many times the loop reruns.
- **Webhooks.** Senders deliver at least once. Store each event ID before processing, and skip IDs you've seen. That's the same pattern with the sender's ID as the key.
- **Queues.** At-least-once delivery plus an idempotent consumer is the practical form of "exactly once".

## In short

A lost response makes a successful request look like a failure, and retrying a non-idempotent request repeats its effect. Have clients send one key per logical operation. Have servers store key, fingerprint and result, commit them atomically with the side effect, return 409 for in-flight duplicates and 422 for mismatched payloads, and expire keys on a published schedule. Then retries, whether from your client, a framework or an agent, are safe.
