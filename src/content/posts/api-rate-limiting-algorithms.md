---
title: "Rate limiting your API: token buckets, sliding windows, concurrency limits and load shedding"
dek: "A rate limiter decides who gets served when demand exceeds what you can handle. The algorithm, the key you limit on and what you tell the client all matter. This post compares fixed windows, sliding windows and token buckets, shows an atomic Redis implementation, and covers the concurrency limits and load shedding that protect you when per-user limits aren't enough."
date: 2026-04-27
topic: engineering
tags: [rate-limiting, apis, redis, reliability, backend]
takeaways:
  - "Fixed windows allow double bursts at the boundary; a sliding-window counter approximates a true sliding window with two counters (Cloudflare measured 0.003% wrong decisions); a token bucket allows controlled bursts up to its capacity."
  - "Request-rate limits aren't enough on their own: add per-client concurrency limits for expensive endpoints, and load shedding that drops low-priority traffic first when the whole fleet is saturated."
  - "Return 429 with Retry-After and an actionable message, never cache 429s, and dark-launch every limiter (log what it would block) before enforcing it."
sources:
  - title: "Scaling your API with rate limiters"
    publisher: Stripe Engineering
    url: https://stripe.com/blog/rate-limiters
  - title: "How we built rate limiting capable of scaling to millions of domains"
    publisher: Cloudflare Blog
    url: https://blog.cloudflare.com/counting-things-a-lot-of-different-things/
  - title: "RFC 6585: Additional HTTP Status Codes (429 Too Many Requests)"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc6585.html
---

Every public API eventually meets a client that sends far more than it should: a retry loop without backoff, a script someone forgot to stop, a scraper, or an attack. Without a limiter, one client's burst becomes everyone's outage. A good limiter makes that client's experience worse and keeps everyone else's the same.

## Decide what you're limiting

Before choosing an algorithm, choose the **key** and the **unit**:

- **Key:** API key or account for authenticated traffic, IP address (or subnet) for anonymous traffic, sometimes key plus endpoint. Limiting by IP behind a corporate NAT punishes a whole office, so prefer authenticated identity where you can.
- **Unit:** requests, but sometimes **cost**: rows returned, tokens generated, or CPU time. An LLM API that limits only requests lets one huge request use the budget of a thousand small ones.

## The algorithms

### Fixed window

Count requests per key in each calendar window (`12:00:00–12:00:59`) and reject above the limit. It's simple and cheap, but a client can send the full limit at `12:00:59` and again at `12:01:00`: **double the rate across the boundary**.

### Sliding window log

Store a timestamp per request and count those in the last 60 seconds. It's exact, but memory grows with the request rate. Fine for low limits, expensive for high ones.

### Sliding window counter

Keep two fixed-window counters, the previous and the current, and weight the previous one by how much of it still overlaps the sliding window. Cloudflare's example, with a limit of 50 per minute, 42 requests last minute, 18 this minute and 15 seconds elapsed:

```text
rate = 42 × ((60 − 15) / 60) + 18 = 49.5   → still under 50
```

It assumes requests were evenly spread in the previous window, which is rarely exactly true. But Cloudflare's analysis of 400 million requests found only **0.003%** were wrongly allowed or limited. Two counters per key, and nearly exact.

### Token bucket

Each key has a bucket holding up to **capacity** tokens, refilled at a steady **rate**. A request takes a token. An empty bucket means reject. This is what Stripe uses for its request rate limiter:

- **Rate** sets the sustained throughput: 10 tokens per second means 10 requests per second.
- **Capacity** sets the allowed burst: a full bucket of 50 lets a quiet client send 50 at once.

It matches how real clients behave (idle, then a burst) better than windows, and you can store it as just two values: tokens and last-refill time.

## An atomic token bucket in Redis

The check and update must be **atomic**, or two concurrent requests can both see one token left. A Lua script runs atomically inside Redis:

```lua
-- KEYS[1] = bucket key; ARGV = rate (tokens/s), capacity, now (ms), cost
local rate, cap, now, cost = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4])
local b = redis.call("HMGET", KEYS[1], "tokens", "ts")
local tokens = tonumber(b[1]) or cap
local ts = tonumber(b[2]) or now
tokens = math.min(cap, tokens + (now - ts) / 1000 * rate)   -- refill
local allowed = tokens >= cost
if allowed then tokens = tokens - cost end
redis.call("HSET", KEYS[1], "tokens", tokens, "ts", now)
redis.call("PEXPIRE", KEYS[1], math.ceil(cap / rate * 1000) + 1000)
return { allowed and 1 or 0, tokens }
```

Pass `cost > 1` to charge expensive requests more. Use the caller's time consistently, or Redis's `TIME`, to avoid clock skew between app servers.

## Rate limits aren't the whole story

Stripe's write-up describes **four** limiters, and the last three cover what per-user rate limits miss:

1. **Request rate limiter**: the token bucket above, per user.
2. **Concurrent requests limiter**: caps how many requests a user can have *in progress* at once. It protects expensive endpoints, where ten slow requests can do more damage than a thousand fast ones. Implement it as a counter incremented on start and decremented on finish, with expiry for crashed workers.
3. **Fleet usage load shedder**: reserves capacity for critical traffic (for Stripe, creating charges) and rejects non-critical requests with **503** once their share is used.
4. **Worker utilization load shedder**: the last line of defense in an incident. It sheds the lowest-priority traffic first, and gradually, to avoid flapping.

The pattern is per-client fairness first, then priority-aware protection of the whole system when total demand is the problem.

## Tell clients what happened

RFC 6585 defines **429 Too Many Requests**: the response "SHOULD include details explaining the condition, and MAY include a `Retry-After` header". 429 responses "MUST NOT be stored by a cache."

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 12
Content-Type: application/json

{"error": "rate_limited", "message": "Limit is 100 requests per minute per API key. Retry after 12 seconds, or contact us for a higher limit."}
```

- Use **429** when *this client* is over its limit, and **503** when *the service* is shedding load.
- Make the message **actionable**, as Stripe recommends: what the limit is and what to do.
- Many APIs also return remaining-quota headers so well-behaved clients can slow down before hitting the wall. Document whichever you send.

## Rolling out without breaking customers

- **Dark-launch first.** Run the limiter in log-only mode and look at who *would* have been blocked. Stripe recommends exactly this, to tune thresholds against real usage.
- **Fail open, carefully.** If Redis is down, decide deliberately: allowing traffic avoids a self-inflicted outage, but you lose protection. Most APIs fail open for rate limits and rely on load shedding as the backstop.
- **Exempt health checks and internal traffic**, or give them their own keys.
- **Alert on limiter decisions**: a sudden spike in 429s for a big customer is a support ticket you can get ahead of.

## In short

Pick the key and unit first, then the algorithm: token buckets for controlled bursts, sliding-window counters for accurate windows with two counters, and never plain fixed windows for strict limits. Implement checks atomically, add concurrency limits and priority-based load shedding for when per-user limits aren't enough, answer with 429 plus `Retry-After` and a useful message, and dark-launch every limiter before enforcing it.
