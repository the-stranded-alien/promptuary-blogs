---
title: "Generated config is untrusted input: lessons from Cloudflare's 18 November outage"
dek: "A database permissions change doubled the size of an auto-generated feature file, and a hard limit in the proxy turned that into a global outage. The fix is not one line of Rust. It is a pipeline that validates, canaries and can roll back machine-made config the same way it does code."
date: 2025-11-24
topic: engineering
tags: [reliability, rust, configuration, postmortem, cloudflare]
takeaways:
  - "Config your own systems generate deserves the same validation as user input: schema, limits, and a diff against the last good version."
  - "A consumer that rejects bad config should keep serving with the last known good version, not crash."
  - "Ship config through the same staged rollout as binaries, with a global kill switch per feature."
sources:
  - title: "Cloudflare outage on November 18, 2025"
    publisher: The Cloudflare Blog
    url: https://blog.cloudflare.com/18-november-2025-outage/
  - title: "system.columns"
    publisher: ClickHouse Docs
    url: https://clickhouse.com/docs/operations/system-tables/columns
  - title: "To panic! or Not to panic!"
    publisher: The Rust Programming Language
    url: https://doc.rust-lang.org/book/ch09-03-to-panic-or-not-to-panic.html
  - title: "Canarying Releases (The Site Reliability Workbook, chapter 16)"
    publisher: Google SRE
    url: https://sre.google/workbook/canarying-releases/
  - title: "Stale writers: what the October 2025 us-east-1 outage teaches about check-then-act"
    publisher: Promptuary Blog
    url: https://blogs.promptuary.in/blog/stale-writers-aws-dynamodb-dns-outage
further:
  - title: "Summary of the Amazon DynamoDB Service Disruption in the Northern Virginia (US-EAST-1) Region"
    publisher: Amazon Web Services
    url: https://aws.amazon.com/message/101925/
---

At 11:20 UTC on 18 November 2025, Cloudflare's network started failing to deliver core traffic. Main impact lasted until 14:30, and every service was back by 17:06. It was not an attack. A routine database change made a generated configuration file twice as large as expected, and the proxy that loaded it crashed.

Cloudflare's postmortem is worth reading in full. This post pulls out the engineering pattern, because almost every large system has a file like this one.

## What happened

Cloudflare's Bot Management system uses a **feature file**: a list of features its machine-learning model reads for every request. The file is regenerated **every five minutes** from a query against a ClickHouse cluster and pushed to the whole network, so the model can react quickly to new bot behaviour.

1. **11:05.** A permissions change made access to the underlying `r0` database tables explicit for ClickHouse users. Before, queries only saw column metadata for the `default` database.
2. The generator's query read `system.columns` **without filtering on the database**. After the change it got each column twice, once per database, and the feature file roughly doubled.
3. The proxy preallocates memory for features and enforces a limit of **200**. Normal use was about **60**. The doubled file went over 200, the check returned an error, and the code called `unwrap()` on it:

   `thread fl2_worker_thread panicked: called Result::unwrap() on an Err value`

4. The ClickHouse change was rolling out node by node. Depending on which node ran the query, each five-minute cycle produced either a good or a bad file, so **the network recovered and failed again every few minutes**. With Cloudflare's status page also going down by coincidence, it first looked like an attack.
5. The new proxy (FL2) returned 5xx errors. The old proxy (FL) kept serving but gave every request a bot score of zero, which caused false positives for customers who block bots.
6. Recovery came from **stopping the generation and propagation** of new files and deploying a last-known-good file globally, which ended the main impact at 14:30.

Every individual decision here is defensible: preallocation for speed, a hard limit, frequent regeneration, a permissions cleanup. The outage came from how they combined.

## Lesson 1: the query was the real bug

```sql
-- Before: returns one row per column per database the user can see
SELECT name, type
FROM system.columns
WHERE table = 'http_requests_features'
ORDER BY name;

-- After: say which database you mean
SELECT name, type
FROM system.columns
WHERE database = 'default'
  AND table = 'http_requests_features'
ORDER BY name;
```

*(The table name is illustrative; Cloudflare doesn't publish theirs.)*

ClickHouse's `system.columns` holds metadata for every table, with a `database` column for exactly this reason. Any query against metadata or catalog tables should name the database or schema, because **the set of things a user can see is not a constant**. Permissions, migrations and new replicas all change it.

## Lesson 2: treat generated config as untrusted

Teams validate user input carefully, but trust files their own pipelines produce. Cloudflare's first remediation is to harden ingestion of Cloudflare-generated config "in the same way" as user-generated input. In practice, that means a validation step **before publishing**:

- **Schema and limits**: a feature count above the consumer's hard limit is a build failure, not a runtime surprise.
- **Uniqueness**: duplicate feature names are never valid. A check on duplicates would have caught this exact bug.
- **Diff against the last good version**: if the count changes by more than, say, 20% in five minutes, stop publishing and page someone. Real feature sets don't double between runs.

```python
def validate(new: list[Feature], last_good: list[Feature], hard_limit: int = 200) -> list[str]:
    errors = []
    names = [f.name for f in new]
    if len(names) != len(set(names)):
        errors.append("duplicate feature names")
    if len(new) > hard_limit:
        errors.append(f"{len(new)} features exceeds consumer limit {hard_limit}")
    if last_good and abs(len(new) - len(last_good)) / len(last_good) > 0.2:
        errors.append(f"feature count moved {len(last_good)} -> {len(new)}")
    return errors  # non-empty: do not publish; keep serving last_good
```

## Lesson 3: consumers should keep the last known good version

The producer will eventually ship something bad anyway. The consumer then has two choices: crash, or keep running with what it had. For data that tunes behaviour (features, weights, routing tables, rate limits), the second choice is almost always right.

The Rust book puts it this way: panic when your code *could end up in a bad state*. A rejected config file is not a bad state. The process still has a valid, slightly older config, and that is a recoverable error.

```rust
use std::sync::Arc;

const MAX_FEATURES: usize = 200;

/// Swap in a new feature file only if it parses and validates.
/// Otherwise log, count and keep serving with the current one.
pub fn reload(bytes: &[u8], current: &Arc<FeatureConfig>) -> Arc<FeatureConfig> {
    match FeatureConfig::parse(bytes).and_then(|cfg| cfg.check_limit(MAX_FEATURES)) {
        Ok(cfg) => Arc::new(cfg),
        Err(err) => {
            log::error!("rejected feature file, keeping last known good: {err}");
            CONFIG_REJECTED.inc();
            Arc::clone(current)
        }
    }
}
```

Two details matter here. The rejection must be **loud**: a metric and an alert, or the stale config will go unnoticed for weeks. And the fallback must be tested. Feed the consumer an oversized file in CI and assert that it keeps serving.

## Lesson 4: config goes through the same rollout as code

A binary that crashed every proxy would never reach the whole network in five minutes. It would stop at the canary stage. Google's SRE workbook makes the point that canarying applies to new versions of a system "or its key components (such as configuration or data)".

Fast-changing config pipelines tend to skip this because speed is the point. A compromise that keeps most of the speed:

- **Publish to a small slice of the fleet first**, for one cycle, and compare error rates before going global.
- **A global kill switch per feature**: if Bot Management can be turned off (fail open, scores ignored) without a deploy, the outage becomes a degraded feature, not a down network. Cloudflare lists more global kill switches as a remediation.
- **Stop generation as a first-class action**: freezing the pipeline and pinning the last good file should be one command that anyone on call can run.

## Lesson 5: errors must not cost more than the failure

Cloudflare also lists removing the ability for core dumps and error reports to overwhelm system resources. When thousands of workers crash in a loop, the debugging machinery itself becomes load. Rate-limit crash reporting and sample core dumps, just like any other telemetry.

## Checklist

1. Do queries against catalog or metadata tables name the database or schema explicitly?
2. Does every generated artifact pass validation (schema, limits, uniqueness, diff size) before it is published?
3. Does every consumer keep the last known good version on rejection, with a metric and alert?
4. Is generated config canaried, even briefly?
5. Is there a per-feature kill switch that fails open?
6. Can on-call freeze the pipeline and pin a good file with one command?

Cloudflare's incident and AWS's October outage rhyme: in both, automation that normally makes the system safer pushed a bad state everywhere at machine speed. The defences are also the same: validate at write time, make consumers degrade instead of crash, and slow down anything that can touch the whole fleet at once.
