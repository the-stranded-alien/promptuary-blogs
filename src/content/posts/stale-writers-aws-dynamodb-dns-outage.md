---
title: "Stale writers: what the October 2025 us-east-1 outage teaches about check-then-act"
dek: "An empty DNS record for DynamoDB took down a large part of AWS's biggest region. The root cause was a classic distributed-systems bug: a slow worker acted on a check it had made minutes earlier. Here is the failure, step by step, and the patterns that prevent it."
date: 2025-10-27
topic: cloud
tags: [aws, distributed-systems, reliability, postmortem, dynamodb]
takeaways:
  - "A freshness check done before a slow operation is not a guard. Make the write itself conditional on the version (compare-and-swap or a fencing token)."
  - "Cleanup jobs must never delete what is live. Decide what is live from the store, not from local memory."
  - "Recovery is a load event. Throttle by queue depth, or the system collapses while catching up."
sources:
  - title: "Summary of the Amazon DynamoDB Service Disruption in the Northern Virginia (US-EAST-1) Region"
    publisher: Amazon Web Services
    url: https://aws.amazon.com/message/101925/
  - title: "Race Condition in DynamoDB DNS System: Analyzing the AWS US-EAST-1 Outage"
    publisher: InfoQ
    url: https://www.infoq.com/news/2025/11/aws-dynamodb-outage-postmortem
  - title: "How to do distributed locking"
    publisher: Martin Kleppmann
    url: https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html
  - title: "Leader Election in Distributed Systems"
    publisher: Amazon Builders' Library
    url: https://builder.aws.com/content/3Ev0vH0hfkcUizISUWYTvHibtcp/leader-election-in-distributed-systems
  - title: "DynamoDB condition expression CLI example"
    publisher: AWS Documentation
    url: https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Expressions.ConditionExpressions.html
  - title: "Exponential Backoff and Jitter"
    publisher: AWS Architecture Blog
    url: https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/
further:
  - title: "How AWS deals with a major outage"
    publisher: The Pragmatic Engineer
    url: https://newsletter.pragmaticengineer.com/p/how-aws-deals-with-a-major-outage
---

From 11:48 PM PDT on 19 October to 2:20 PM PDT on 20 October 2025, the US-EAST-1 region had a long, cascading outage. DynamoDB's regional endpoint resolved to nothing, EC2 could not launch instances, and Network Load Balancers started removing healthy capacity. AWS's post-event summary is unusually detailed, and the core bug is one most of us have written at some point.

This post walks through the mechanism, then turns it into patterns you can apply to any system where several workers update shared state.

## How DynamoDB managed its DNS

AWS describes two components:

- **DNS Planner** watches load-balancer health and capacity and produces a new *plan*: which load balancers each endpoint should point to, with weights.
- **DNS Enactor** applies plans to Route 53. It runs as three independent copies, one per Availability Zone, for redundancy. Before applying a plan, an Enactor checks that the plan is newer than the one already applied. After applying, it runs a **clean-up** that deletes plans much older than the one it just applied.

Each piece is reasonable. The bug is in how they interleave.

## The race, step by step

1. **Enactor A** picks up a plan, checks that it is newer than what is live (it is), and starts applying it. It is unusually slow, retrying updates on several endpoints.
2. Meanwhile the Planner keeps producing newer plans.
3. **Enactor B** picks up a much newer plan and applies it quickly to every endpoint.
4. Enactor B runs clean-up and deletes plans that are many generations older than its own.
5. Enactor A finally reaches the regional endpoint and writes its **old** plan, overwriting B's newer one. Its freshness check was done minutes ago and is now false.
6. B's clean-up deletes A's plan, because it is old. But that plan is now the **active** one. The endpoint is left with **no IP addresses**, in a state the automation could not repair on its own.

Engineers identified DNS as the source at 12:38 AM and had DNS restored by 2:25 AM. Clients that cached the empty answer recovered when those records expired, around 2:40 AM. Then the second half of the outage began.

## Recovery is a load event

EC2's DropletWorkflow Manager (DWFM) keeps a **lease** on every physical host and refreshes it with state checks that depend on DynamoDB. While DynamoDB was unreachable, leases quietly expired. A host without a lease is not a candidate for new launches, so `RunInstances` started returning insufficient-capacity errors.

When DynamoDB came back, DWFM tried to re-establish leases for the whole fleet at once. The work took longer than its timeouts, timed-out work was retried, and the system went into **congestive collapse**: busy, but completing nothing. Engineers throttled incoming work and restarted DWFM hosts, and every host had a lease again by 5:28 AM.

A backlog in network-state propagation followed. New instances came up without full connectivity, and NLB health checks flapped between pass and fail. That triggered automatic Availability Zone failover, which removed capacity from healthy load balancers. AWS disabled automatic health-check failover at 9:36 AM, and EC2 launches were fully normal at 1:50 PM.

## Pattern 1: make the write conditional, not the read

Step 5 is a **check-then-act** race. The check ("is my plan newer?") and the act ("write my plan") are separated by an unbounded delay: retries, GC pauses, slow networks. Marc Brooker's Builders' Library article on leader election names the same hazard for leases: a leader can lose its lease between checking and acting.

The fix is to move the check **into** the write, so the store rejects stale writers atomically. With a store that supports conditional writes, such as DynamoDB, it looks like this:

```python
import boto3
from botocore.exceptions import ClientError

table = boto3.resource("dynamodb").Table("endpoint_plans")

def apply_plan(endpoint: str, generation: int, records: list[str]) -> bool:
    """Write the plan only if it is newer than what is live. Atomic in the store."""
    try:
        table.update_item(
            Key={"endpoint": endpoint},
            UpdateExpression="SET generation = :g, records = :r",
            ConditionExpression="attribute_not_exists(generation) OR generation < :g",
            ExpressionAttributeValues={":g": generation, ":r": records},
        )
        return True
    except ClientError as e:
        if e.response["Error"]["Code"] == "ConditionalCheckFailedException":
            return False  # someone applied a newer plan; drop ours
        raise
```

This is Martin Kleppmann's **fencing token** idea: every writer carries a monotonically increasing number, and the storage layer refuses any write with a number lower than one it has already accepted. A slow writer then fails safely instead of rolling the world back.

If the system you are ultimately updating has no compare-and-swap, keep the versioned "desired state" in a store that does, and only let the writer that won that conditional write go on to update the downstream system.

## Pattern 2: cleanup must ask the store what is live

Step 6 deleted the active plan because the clean-up decided "old" relative to its **own** last action, not relative to what was actually live. Rules for garbage collectors in control planes:

- **Read the live pointer from the store at deletion time**, and never delete it or anything it references.
- **Delete conditionally**: "delete plan 41 only if the endpoint does not reference plan 41".
- **Prefer tombstones and delays** over immediate deletion, so an operator or an automated repair has something to roll back to.
- **Validate before you publish**: an empty record set for a regional endpoint should be impossible to write. AWS's remediation includes protections against applying incorrect DNS plans for exactly this reason.

```python
table_plans = boto3.resource("dynamodb").Table("plan_history")

def safe_cleanup(endpoint: str, candidate_generation: int):
    table_plans.delete_item(
        Key={"endpoint": endpoint, "generation": candidate_generation},
        # Refuse to delete if this plan is still marked as active on the row.
        ConditionExpression="attribute_not_exists(is_active) OR is_active = :f",
        ExpressionAttributeValues={":f": False},
    )
```

## Pattern 3: throttle recovery by queue depth

DWFM's collapse is the classic retry storm. When a dependency comes back, everything that was waiting tries at once. Work exceeds its timeouts and is retried, which adds more work. Defences:

- **Admission control by queue depth**: accept new work only while the backlog is below a threshold. AWS lists this as an EC2 remediation.
- **Backoff with jitter** on every retry path, so clients spread out instead of arriving together. The AWS Architecture Blog's "Exponential Backoff and Jitter" is still the reference.
- **Velocity limits on automated "repairs"**: health-check-driven failover should never remove more than a set fraction of capacity in a time window. AWS is adding exactly this control to NLB.
- **Practise the recovery path.** AWS is building a test suite for DWFM's recovery workflow. Recovery code runs rarely, so it is usually the least tested code you have.

## A checklist for your own control plane

1. Does every writer to shared state carry a version, and does the store reject stale versions atomically?
2. Can any cleanup path delete the object that is currently live?
3. Can the system publish an empty or obviously invalid configuration? Add a validator that refuses.
4. When a dependency returns after an hour, what is the peak load on the first minute? Is it bounded?
5. Can automated remediation remove more than, say, 20% of capacity without a human?
6. When did you last run the "everything restarts at once" scenario?

The details of this outage are specific to AWS, but the bug isn't. Any system with redundant workers, a cleanup job and a dependency that can disappear for an hour has the same shape. The patterns above are cheap to add before the incident and very expensive to learn during one.
