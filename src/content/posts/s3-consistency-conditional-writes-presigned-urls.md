---
title: "Building correctly on S3: strong consistency, conditional writes and presigned URLs"
dek: "Object storage sits under data lakes, uploads, backups and increasingly coordination itself. Knowing exactly what S3 guarantees (read-after-write consistency, atomic single-key updates, last-writer-wins for concurrent PUTs) and how conditional writes close the gap lets you build on it safely. This post covers the consistency model, If-None-Match and If-Match, and handing out presigned URLs without leaking access."
date: 2026-07-20
topic: cloud
tags: [s3, object-storage, consistency, aws, concurrency]
takeaways:
  - "S3 gives strong read-after-write consistency for object PUTs, DELETEs and LISTs, and single-key updates are atomic; but concurrent PUTs to one key are last-writer-wins, there are no multi-key transactions, and bucket configuration is eventually consistent."
  - "Conditional writes make object storage safe for coordination: If-None-Match: * creates only if absent (first writer wins, others get 412), and If-Match with an ETag is compare-and-swap for read-modify-write."
  - "Presigned URLs are bearer tokens limited by the signer's permissions and credential lifetime (up to 7 days with IAM user keys, less with temporary credentials); keep expiries short, sign with narrow roles, and log issuance."
sources:
  - title: "Amazon S3 data consistency model"
    publisher: AWS documentation
    url: https://docs.aws.amazon.com/AmazonS3/latest/userguide/Welcome.html
  - title: "How to prevent object overwrites with conditional writes"
    publisher: AWS documentation
    url: https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html
  - title: "Download and upload objects with presigned URLs"
    publisher: AWS documentation
    url: https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html
---

S3 is where many systems keep their files, and often where they keep **state** too: pipelines write checkpoint markers, build systems write caches, jobs write manifests. Building safely on it means knowing exactly what the store guarantees and what it doesn't. Older advice ("S3 is eventually consistent, add a sleep") is out of date, and the newer guarantees enable patterns that used to need a separate database.

## What S3 guarantees today

From AWS's data consistency model:

- **Strong read-after-write consistency** for object PUTs and DELETEs, in all regions. Any GET or LIST that starts after a successful PUT response returns the new data. After a DELETE, the object is gone from reads and listings.
- **Single-key updates are atomic.** A GET racing a PUT on the same key returns either the old object or the new one, never a partial or corrupt mix.
- Reads of **metadata, tags and ACLs** are also strongly consistent.

And what it doesn't do:

- **No locking for concurrent writers.** If two PUTs hit the same key simultaneously, S3 uses **last-writer-wins**, and you can't predict which one that is from the order your clients sent them.
- **No multi-key atomicity.** You can't make an update to one key depend on another key, unless you build that yourself.
- **Bucket configuration is eventually consistent.** A deleted bucket may still show up in listings briefly, and AWS recommends waiting **15 minutes** after first enabling versioning before writing objects.

The practical upshot is that the "write, then immediately list or read" patterns are safe. **Concurrent writers to the same key** are the remaining hazard, and that's what conditional writes fix.

## Conditional writes: create-if-absent and compare-and-swap

S3 supports two HTTP preconditions on writes (`PutObject`, `CompleteMultipartUpload` and `CopyObject`), signed with SigV4.

### `If-None-Match: *` (create only if the key doesn't exist)

```bash
aws s3api put-object --bucket my-bucket --key locks/job-2026-07-20 \
  --body owner.json --if-none-match "*"
```

- No object with that key: **200 OK**.
- Object exists: **412 Precondition Failed**.
- Several conditional writers racing: **the first to finish wins**, and the rest get 412.

That gives you **exactly-once creation** without a database:

- **Leases and leader election:** whoever creates `locks/<job>` runs the job.
- **Idempotent ingestion:** write `processed/<event-id>` with If-None-Match. A 412 means it's a duplicate, so skip it.
- **Append-only logs:** writers claim `log/000123` and on 412 retry with the next number. Each entry is written once and never overwritten.

### `If-Match: <etag>` (write only if it hasn't changed)

An object's **ETag** changes when its content changes. With `If-Match`, the write succeeds only if the current ETag equals the one you read:

```text
GET manifest.json           → body + ETag "abc"
modify locally
PUT manifest.json If-Match: "abc"
  → 200 if no one else wrote in between
  → 412 if someone did: re-read, re-apply, retry
```

This is **optimistic concurrency** (compare-and-swap) for read-modify-write on a single object, such as a manifest, a pointer to the current table version, or a small config.

### Edge cases from the docs

- A concurrent **delete** can produce **409 Conflict** (or **404** for If-Match). For `PutObject`, retry. For `CompleteMultipartUpload`, the whole multipart upload must be restarted.
- Conditional writes **ignore in-progress multipart uploads**, since they aren't objects yet. If another client writes the key first, your `CompleteMultipartUpload` with a condition fails with 412.
- In versioned buckets, If-None-Match checks the **current version**, and a delete marker counts as absent.
- Bucket owners can **enforce** conditional writes with bucket policies, so clients can't forget them.

Retry loops need backoff and a cap, and a lease written with If-None-Match needs an **expiry** convention (a timestamp in the body plus a takeover rule), or a crashed holder blocks everyone forever.

## Presigned URLs: handing out access safely

The other everyday S3 pattern is letting a browser or third party upload or download **one object** without AWS credentials. A **presigned URL** encodes the bucket, key, HTTP method and expiry, signed with the creator's credentials.

What the docs make clear:

- **Presigned URLs are bearer tokens.** Anyone holding the URL can use it, repeatedly, until it expires.
- They can do only what the **signer** is allowed to do, and the signer needs permission for that operation.
- **Expiry:** up to **7 days** with IAM user keys and SigV4. With **temporary credentials** (role sessions, instance roles, STS), the URL dies when those credentials expire, even if you asked for longer. That's a common source of "my URL stopped working early".
- S3 checks the expiry **when the request starts**. A download already in progress can finish after expiry, but a resumed one fails.
- An upload URL to an existing key **replaces** the object unless you guard against it.

Hardening steps from the same page:

- **Short expiries** (minutes, not days), generated just in time after your app has authorized the user.
- **Narrow signing roles:** a role allowed only `s3:GetObject` on `uploads/*`, not a broad application role.
- **Bucket policy guardrails:** deny requests whose `s3:signatureAge` exceeds a limit, and restrict network paths with `aws:SourceIp` or VPC endpoint conditions where that fits.
- **Integrity:** require a checksum on uploads so the stored bytes are the bytes you expected.
- **Audit:** S3 logs identify the **signer**, not who used the URL, and creating a URL generates no event. So record issuance (which user, which key, which operation, what expiry) in your own app, ideally signing each with a distinct role session so logs can be joined.

## Patterns that follow

- **Upload flow:** client asks the API → API authorizes, picks a server-generated key, returns a short-lived presigned PUT → client uploads directly → an event notification triggers processing. The client never chooses arbitrary keys.
- **Exactly-once jobs:** `If-None-Match` on a marker key per job or event ID.
- **Single-writer metadata:** `If-Match` on a manifest or pointer object. Readers always see either the old or the new version, never a mix, thanks to atomic single-key updates.
- **Not a database:** for many-key transactions, queries or high write contention on one key, use a database. Conditional writes coordinate a key, not a dataset.

## In short

S3 is strongly consistent for object reads, writes, deletes and listings, and single-key updates are atomic. Concurrent writers to one key still race (last-writer-wins), there are no multi-key transactions, and bucket settings settle eventually. Conditional writes close the gap: `If-None-Match: *` for create-if-absent (first writer wins, others get 412) and `If-Match` with an ETag for compare-and-swap. Presigned URLs are bearer tokens: keep them short-lived, sign with narrow roles, guard them with bucket policies and log their issuance yourself.
