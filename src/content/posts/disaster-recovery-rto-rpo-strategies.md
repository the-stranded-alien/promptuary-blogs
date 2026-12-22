---
title: "Disaster recovery that works when you need it: RTO, RPO and the four strategies from backup to active/active"
dek: "High availability keeps a service running through component failures; disaster recovery brings the whole workload back after something bigger. This post defines RTO and RPO, walks through the four standard strategies (backup and restore, pilot light, warm standby, multi-site active/active), covers multi-region write patterns and why replication isn't backup, and explains the testing discipline that makes any of it real."
date: 2026-08-31
topic: cloud
tags: [disaster-recovery, reliability, multi-region, backups, aws]
takeaways:
  - "RTO is the maximum acceptable delay before service is restored; RPO is the maximum acceptable data loss since the last recovery point. Both are business decisions, and the strategy should cost less than the failure it guards against."
  - "Backup and restore, pilot light, warm standby and multi-site active/active trade cost for recovery time. Pilot light needs servers switched on before it can serve; warm standby serves immediately at reduced capacity; active/active serves from every region."
  - "Continuous replication copies corruption and deletions too, so keep point-in-time, versioned backups as well; prefer data-plane actions for failover, and test failover regularly, because the only recovery path that works is one you exercise."
sources:
  - title: "Disaster Recovery of Workloads on AWS: Disaster recovery options in the cloud"
    publisher: AWS Well-Architected whitepaper
    url: https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/disaster-recovery-options-in-the-cloud.html
  - title: "Business continuity plan (BCP): RTO and RPO"
    publisher: AWS Well-Architected whitepaper
    url: https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/business-continuity-plan-bcp.html
  - title: "Testing disaster recovery"
    publisher: AWS Well-Architected whitepaper
    url: https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/testing-disaster-recovery.html
further:
  - title: "High availability is not disaster recovery"
    publisher: AWS Well-Architected whitepaper
    url: https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/high-availability-is-not-disaster-recovery.html
---

Most teams have high availability: multiple instances, multiple availability zones, health checks and automatic failover between them. Fewer have a **disaster recovery** plan that has actually been exercised. The two get confused, but AWS's DR whitepaper draws the line clearly: availability is about **components** of a workload, while disaster recovery is about **discrete copies of the entire workload**, brought back after a large-scale event like a region outage, a ransomware attack, or someone deleting the production database.

This guide follows AWS's Well-Architected material, but the concepts apply on any cloud or on-premises.

## Start with two numbers

- **RTO (Recovery Time Objective):** the maximum acceptable delay between the interruption of service and its restoration. *How long can we be down?*
- **RPO (Recovery Point Objective):** the maximum acceptable time since the last recovery point. *How much data can we lose?*

Both are **business decisions**, set per workload: a payment ledger might need RPO near zero and RTO in minutes, while an internal analytics dashboard can tolerate a day of each. The whitepaper also gives a useful rule: if a recovery strategy costs more than the failure it guards against, don't build it, unless something like regulation requires it.

## The four strategies

AWS groups DR approaches into four, ordered by cost and complexity.

### 1. Backup and restore

Back up data (periodically or continuously) to another location, and on disaster **redeploy everything**: infrastructure, configuration and code, then restore data.

- **RPO** is set by backup frequency. **RTO** is the time to rebuild and restore, often hours.
- It depends on **infrastructure as code**. Without it, rebuilding a region by hand under pressure will blow through any RTO.
- Back up more than data: machine images, configuration and the pipeline that deploys the code.
- If the "disaster" you plan for is losing one data center, and the workload is already multi-AZ, this may be all you need.

### 2. Pilot light

Replicate data continuously to the recovery region and keep the **core infrastructure** there: databases, storage and networking always on. Application servers are defined but **switched off**. AWS's recommended form of "switched off" is not deployed at all, with automation ready to deploy them.

- During failover: switch on and scale out the application tier, then shift traffic.
- **Low ongoing cost**, and lower RTO than backup and restore. RPO is close to replication lag.

### 3. Warm standby

A **scaled-down but fully functional** copy of production runs in the recovery region at all times.

- The key distinction from pilot light, in AWS's words: pilot light **can't process requests** without action first, while warm standby **can handle traffic immediately** at reduced capacity. Failover means scaling up, not deploying.
- Because it's always running, you can test it continuously, which is a big reason to choose it.

### 4. Multi-site active/active (or hot standby)

Run the full workload in **multiple regions at once**. Active/active serves users from all of them, while **hot standby** runs everything in both but routes traffic to one.

- Recovery time can approach **zero** for most disasters, at the highest cost and complexity.
- AWS notes that if you're going to run a full second environment anyway, most customers find it makes sense to use it active/active. Otherwise, warm standby is the more economical and simpler choice.

## The hard part of active/active: writes

Reads are easy to serve anywhere. Writes need a strategy, and the whitepaper names three:

- **Write global:** all writes go to one primary region. On failure, another region is promoted. Aurora Global Database fits this, with promotion in under a minute.
- **Write local:** each region accepts writes, and replication reconciles them. DynamoDB global tables do this with **last-writer-wins** for concurrent updates, which your application must be able to tolerate.
- **Write partitioned:** each record has a home region based on a key, such as user ID, which avoids conflicts.

Choose deliberately. Last-writer-wins silently discards one of two concurrent updates, so fields that must never lose writes (balances, inventory) need write-global or partitioned designs.

## Replication isn't backup

Continuous replication gives a near-zero RPO for infrastructure failures, but as AWS points out, it may not protect against **data corruption or malicious deletion**: it faithfully replicates the bad write too. Even active/active may have to fall back to backups for corruption, which means a non-zero RPO.

So keep both:

- **Point-in-time backups** (database snapshots and PITR, volume snapshots), copied to another region and ideally another account with restricted delete permissions.
- **Versioning on object storage.** With S3 replication, a delete in the source adds a delete marker **only in the source by default**, which protects the replica from malicious deletion.

## Failover mechanics

- **Prefer data-plane operations.** AWS distinguishes the **data plane** (serving traffic) from the **control plane** (configuring resources), and advises using only data-plane operations during failover, because data planes have higher availability goals. In practice: pre-provision what you can, and fail over by flipping health checks, routing controls or DNS weights, not by calling APIs that create resources in the middle of a regional event.
- **Automate, but keep a human decision.** Detection and execution should be scripted, while declaring a regional disaster is often a deliberate human call, since failing over has its own risks.
- **Plan failback.** Returning to the primary region is a second migration, with data to resynchronize.

## Testing: the part that makes it real

The whitepaper is blunt: "the only error recovery that works is the path you test frequently." Recovery paths that rarely run decay silently. The standby database was sized for last year's load, service quotas in the recovery region were never raised, the image it boots from no longer exists.

- **Test failover regularly**, in production where possible, and measure actual RTO and RPO against targets.
- **Keep recovery paths few**, so each one gets exercised.
- **Detect drift in the DR region**: images, configuration and quotas should track production. Warm standby and active/active help here, since they're always in use.
- **Restore backups for real**, routinely. A backup you've never restored is a hope, not a backup.

## Choosing

| Strategy | Typical RTO | Typical RPO | Ongoing cost | Choose when |
|---|---|---|---|---|
| Backup and restore | Hours | Backup interval | Lowest | Non-critical workloads, or single-site disasters for multi-AZ apps |
| Pilot light | Tens of minutes or more | Replication lag | Low | Critical data, tolerable startup delay |
| Warm standby | Minutes | Replication lag | Medium | Needs fast recovery and continuous testing |
| Active/active or hot standby | Near zero | Near zero (backups for corruption) | Highest | Highest business impact, global users |

The timing columns are typical orders of magnitude, not guarantees. Your own drills are the only real measurement.

## In short

Set RTO and RPO per workload as business decisions, and don't spend more than the failure costs. Pick from backup and restore, pilot light, warm standby or active/active based on those numbers. Plan how writes behave across regions, keep versioned point-in-time backups because replication copies corruption too, fail over with data-plane actions, and above all test failover and restores regularly, because the only recovery path that works is the one you exercise.
