---
title: "Calling rate-limited LLM APIs at scale: token buckets, backoff with jitter and retry budgets"
dek: "Batch jobs and agent fleets hit 429s constantly, and the usual fix, retrying with exponential backoff, can make it worse. A simulation of 200 clients against a 20-requests-per-second limit shows why backoff without jitter took 151 seconds, why jitter helps, and why pacing yourself beats both."
date: 2026-11-09
topic: engineering
tags: [llm, rate-limiting, reliability, distributed-systems, api-design]
takeaways:
  - "LLM APIs use token buckets: capacity refills continuously, so steady pacing gets everything through while bursts get rejected."
  - "Exponential backoff without jitter keeps clients synchronized and retrying in waves; add full jitter, honour retry-after, and cap attempts."
  - "The best retry is the one you never send: pace requests with a client-side limiter just under the limit, use prompt caching where cached tokens don't count, and move bulk work to batch APIs."
sources:
  - title: "Rate limits"
    publisher: Claude API docs
    url: https://platform.claude.com/docs/en/api/rate-limits
  - title: "Timeouts, retries, and backoff with jitter"
    publisher: Amazon Builders' Library (Marc Brooker)
    url: https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter
  - title: "Token bucket"
    publisher: Wikipedia
    url: https://en.wikipedia.org/wiki/Token_bucket
further:
  - title: "Claude API errors (429, 500, 529)"
    publisher: Claude API docs
    url: https://platform.claude.com/docs/en/api/errors
---

Every team running LLM workloads at volume, such as evaluation suites, document pipelines or a fleet of agents, meets HTTP 429 sooner or later. The standard advice is "retry with exponential backoff". It's half right. Backoff without jitter, and retries without limits, can turn a short rate-limit blip into minutes of thrashing.

This post works through how the limits behave and compares retry strategies in a simulation.

## How the limits work

Anthropic's docs describe the Messages API limits as requests per minute (RPM), input tokens per minute (ITPM) and output tokens per minute (OTPM), enforced with a **token bucket**: capacity "is continuously replenished up to your maximum limit, rather than being reset at fixed intervals." Other providers work similarly. Three consequences:

- **Bursts are the enemy.** The docs note that 60 RPM might be enforced as 1 request per second, so a short burst can trigger 429s even when your per-minute average is fine.
- **The server tells you when to come back.** A 429 carries a `retry-after` header (seconds to wait). Response headers such as `anthropic-ratelimit-requests-remaining` and `-tokens-remaining` show your headroom before you hit the limit.
- **Not every 429 is retryable.** The docs describe a spend-cap 429 with no `retry-after` that keeps failing until the next month, and a *ramp limit* that caps how fast usage can grow after a sharp increase. Look at the error code: `enforced_spend_limit_reached` means stop, and `ramp_limit_exceeded` means slow down and grow gradually.

## A simulation

200 clients each send one request at the same instant to an API that allows 20 requests per second (a bucket of 20, refilling at 20/s). Ideally all 200 complete in about 9 seconds with 200 calls. Each strategy decides how long a rejected client waits:

```python
if strategy == "fixed 1s":             d = 1.0
elif strategy == "exponential":        d = min(cap, base * 2 ** n)
elif strategy == "full jitter":        d = random.uniform(0, min(cap, base * 2 ** n))
elif strategy == "retry-after+jitter": d = retry_after + random.uniform(0, min(cap, base * 2 ** n))
```

with `base = 0.5 s`, `cap = 30 s`, `n` = the attempt number:

| Strategy | Calls sent | Per request | All done after |
|---|---|---|---|
| Fixed 1 s retry | 1,100 | 5.5 | 9.0 s |
| Exponential, no jitter | 1,190 | 6.0 | **151.5 s** |
| Exponential with full jitter | 924 | 4.6 | 20.0 s |
| `retry-after` + jitter | 913 | 4.6 | 20.3 s |
| Client-side limiter (no retries needed) | **200** | **1.0** | 10.0 s |

Three things stand out.

**Backoff without jitter is the worst option.** Every client that failed on attempt *n* waits exactly `0.5 × 2ⁿ` seconds, so they all come back at the same moment. Each wave finds a bucket with room for about 20, the rest fail together, and they double their wait together. Most of the 151 seconds is the API sitting idle between waves. The Builders' Library article describes this: when failed calls back off to the same time, they cause contention again on retry.

**Jitter spreads the herd.** Random waits up to the backoff ceiling ("full jitter") let retries arrive throughout each interval, using capacity the synchronized clients left idle. That gave about 7× faster completion and fewer wasted calls.

**Pacing beats retrying.** A local token bucket set to 90% of the limit sends each request once and finishes in 10 seconds. The fixed-retry row also looks fast here only because this toy server rejects requests for free. Real APIs, and the shared infrastructure behind them, pay for every rejected call, and 5.5× the traffic is the opposite of what an overloaded service needs.

## A retry policy worth copying

```python
import random, time

RETRYABLE = {429, 500, 502, 503, 504, 529}

def call_with_retries(send, max_attempts=6, base=1.0, cap=60.0):
    for attempt in range(max_attempts):
        resp = send()
        if resp.status not in RETRYABLE:
            return resp
        if resp.status == 429 and resp.error_code == "enforced_spend_limit_reached":
            return resp                                   # waiting won't help
        wait = random.uniform(0, min(cap, base * 2 ** attempt))   # full jitter
        if (ra := resp.headers.get("retry-after")) is not None:
            wait = max(wait, float(ra))                   # never retry earlier than told
        time.sleep(wait)
    return resp                                           # give up; let the caller decide
```

- **Cap the attempts and the wait.** Unlimited retries turn a short outage into a permanent load source.
- **Honour `retry-after`** as a minimum and add jitter on top, so clients told the same value don't sync up.
- **Retry only what is safe to repeat.** Model calls are generally safe to repeat, but tool calls with side effects aren't, unless they're idempotent.
- **Don't retry at every layer.** The Builders' Library warns that independent retries at each layer multiply. With five layers each trying three times, a failure at the bottom becomes 3⁵ = 243 calls. Retry in one place, usually the outermost one that knows the request is safe to repeat.
- **Use a retry budget.** A local token bucket that allows retries only while tokens remain lets brief blips recover while stopping retry storms during real outages.

Official SDKs often retry some errors automatically. Check their defaults, so you don't wrap a retrying client in another retry loop.

## Spending less of the limit

Retries manage the limit. These reduce how much of it you use:

- **Pace concurrency with a client-side limiter.** Size it from the rate-limit headers and keep it a little under the limit. One shared limiter per process (or a shared one, such as Redis, across workers) replaces most retries.
- **Use prompt caching.** Anthropic's docs say the default ITPM limits count only uncached input tokens: `cache_read_input_tokens` don't count toward ITPM. Their example: with 2M ITPM and an 80% cache hit rate, you can process about 10M total input tokens per minute.
- **Send bulk work to a batch API.** Anthropic's Message Batches API has separate limits and isn't subject to ramp limits. For evaluations and backfills that don't need an answer in seconds, it's both cheaper and kinder to your interactive traffic.
- **Ramp up gradually.** Start large jobs at a low rate and increase step by step. Ramp limits exist exactly to reject sudden jumps.

## In short

Rate limits are token buckets: steady traffic flows, bursts bounce. Retry with capped, jittered backoff that honours `retry-after`, in one layer only, with a budget. Better still, pace requests below the limit, cache your prompts so cached tokens stop counting, and move bulk jobs to batch APIs.
