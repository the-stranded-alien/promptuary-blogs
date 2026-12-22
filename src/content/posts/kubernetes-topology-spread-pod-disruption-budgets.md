---
title: "Surviving zone failures and node drains in Kubernetes: topology spread constraints and PodDisruptionBudgets"
dek: "Three replicas aren't highly available if they all land on one node or in one zone, and a careless node drain can take every replica down at once. This post explains how topology spread constraints place pods across zones and nodes, how PodDisruptionBudgets cap voluntary disruptions, what neither one protects against, and how to size replicas so losing a zone isn't an outage."
date: 2026-11-18
topic: cloud
tags: [kubernetes, high-availability, scheduling, reliability, multi-zone]
takeaways:
  - "Replicas only help if they fail independently: use topology spread constraints on topology.kubernetes.io/zone and kubernetes.io/hostname, with DoNotSchedule for hard guarantees or ScheduleAnyway as a preference, since the built-in defaults only gently prefer spreading."
  - "A PodDisruptionBudget limits how many pods voluntary evictions (node drains, autoscaler compaction) can take down at once; it doesn't stop involuntary failures, direct deletes or rollouts, and it can block drains if set too strictly."
  - "Spreading isn't maintained after scale-down and zones with zero nodes are invisible to the scheduler; size for N-1 zones, set AlwaysAllow for unhealthy pod eviction, and test by draining nodes and cordoning a zone."
sources:
  - title: "Pod Topology Spread Constraints"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/
  - title: "Disruptions"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/concepts/workloads/pods/disruptions/
  - title: "Specifying a Disruption Budget for your Application"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/tasks/run-application/configure-pdb/
---

"We run three replicas, so we're highly available." Then a node is drained for an upgrade and all three replicas were on it. Or a cloud zone has a bad day and the scheduler had put everything in that zone. Replicas only protect you if they **fail independently**, and if maintenance never takes too many down at once. Kubernetes has two tools for exactly this: **topology spread constraints** and **PodDisruptionBudgets**.

## Two kinds of disruption

The Kubernetes docs split disruptions into two kinds:

- **Involuntary:** hardware failure, a VM deleted by mistake, a cloud or hypervisor failure, a kernel panic, a node lost to a network partition, or eviction because a node ran out of resources.
- **Voluntary:** actions someone chose to take. From application owners: deleting a Deployment, updating its template, deleting a pod. From cluster administrators or their automation: **draining a node** for repair or upgrade, draining nodes to **scale the cluster down**, or moving pods to fit something else.

You defend against involuntary disruptions by **spreading** replicas across failure domains. You control voluntary ones with **disruption budgets**.

## Topology spread constraints: place pods across failure domains

A topology spread constraint tells the scheduler how evenly pods matching a label selector must be distributed across a **topology**, defined by a node label: zones (`topology.kubernetes.io/zone`), nodes (`kubernetes.io/hostname`) or anything you label.

```yaml
spec:
  topologySpreadConstraints:
    - maxSkew: 1
      topologyKey: topology.kubernetes.io/zone
      whenUnsatisfiable: DoNotSchedule
      labelSelector:
        matchLabels: { app: api }
    - maxSkew: 1
      topologyKey: kubernetes.io/hostname
      whenUnsatisfiable: ScheduleAnyway
      labelSelector:
        matchLabels: { app: api }
```

The key fields:

- **`maxSkew`:** how uneven the spread may be. With `DoNotSchedule`, it's the maximum difference between the number of matching pods in a domain and the **global minimum** across eligible domains. With 3 zones holding 2, 2 and 1 pods and `maxSkew: 1`, the next pod can go only into the zone with 1.
- **`whenUnsatisfiable`:** `DoNotSchedule` makes it a **hard** rule (the pod stays Pending rather than violate it). `ScheduleAnyway` makes it a **preference**: the scheduler favors placements that reduce skew.
- **`minDomains`:** the minimum number of eligible domains. If fewer exist, the global minimum is treated as zero, which stops pods piling into the domains that happen to exist.
- **`matchLabelKeys`:** for example `pod-template-hash`, so spreading is computed **per rollout revision** rather than mixing old and new pods.

A common pattern, as above: a **hard** constraint across zones, and a **soft** one across nodes.

### The defaults are gentle

With no cluster-level defaults configured, the scheduler acts as if every pod had soft constraints of `maxSkew: 3` across hostnames and `maxSkew: 5` across zones, both `ScheduleAnyway`. That's a nudge, not a guarantee. If availability matters, set constraints explicitly.

### Known limitations

The docs list some that bite in practice:

- **Spread isn't maintained when pods are removed.** Scaling a Deployment **down** can leave it unbalanced. Tools such as the Descheduler can rebalance.
- **The scheduler only knows domains that have nodes.** If an autoscaled node group in one zone is at **zero nodes**, that zone isn't considered until a node exists. You need an autoscaler aware of topology spread and of all your zones.

## PodDisruptionBudgets: limit voluntary disruption

A **PodDisruptionBudget** (PDB) limits how many pods of a replicated application can be down at the same time **from voluntary disruptions**:

```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: api
spec:
  maxUnavailable: 1
  selector:
    matchLabels: { app: api }
  unhealthyPodEvictionPolicy: AlwaysAllow
```

How it works: tools that respect PDBs call the **Eviction API** rather than deleting pods. `kubectl drain`, for example, tries to evict every pod on the node. If an eviction would violate a budget, it's **temporarily rejected**, and drain retries until it succeeds or times out. So a drain proceeds only as fast as your budgets allow.

### Choosing values

The Kubernetes docs give examples by application type:

- **Stateless front end:** "don't reduce serving capacity by more than 10%", so `minAvailable: 90%`.
- **Quorum-based stateful apps** (etcd, ZooKeeper, Consul): never go below quorum, so `maxUnavailable: 1`, or `minAvailable` set to quorum size (3 of 5).
- **Single-instance stateful app:** either accept occasional downtime with no PDB, or set `maxUnavailable: 0` and agree outside Kubernetes that operators consult you first.

`maxUnavailable` usually ages better than `minAvailable` with a fixed number, because it keeps working as you scale.

### What PDBs don't do

The docs are clear about the limits:

- **Involuntary disruptions can't be prevented** by PDBs, though they **count against** the budget. If a node already failed, a drain elsewhere may be blocked.
- **Directly deleting pods or Deployments bypasses PDBs.**
- **Rollouts aren't limited by PDBs.** Deployments and StatefulSets control update disruption through their own strategy (`maxUnavailable`, `maxSurge`).

### Don't let a PDB block maintenance

A PDB that can never be satisfied blocks every drain. The classic cases are `maxUnavailable: 0`, or `minAvailable` equal to the replica count, on an app whose pods are **unhealthy**. By default (`IfHealthyBudget`), running but unhealthy pods can only be evicted if the application isn't already disrupted, so an app stuck in CrashLoopBackOff can block node drains. The docs recommend `unhealthyPodEvictionPolicy: AlwaysAllow`, so misbehaving pods can always be evicted during a drain.

## Putting it together: size for losing a zone

Spreading and budgets decide **where** pods run and **how many** may be taken at once. Capacity decides whether the rest can carry the load.

- **Size for N−1 zones.** With three zones, losing one removes a third of your pods. If each zone's pods run at 80% utilization, the survivors would need 120%. Either keep headroom so two zones can carry peak load, or make sure autoscaling can add capacity in the remaining zones quickly enough.
- **Spread dependencies too.** A zone-spread API in front of a single-zone database or cache is still a single-zone service.
- **Mind zone-local storage.** Persistent volumes are often tied to one zone, which constrains where stateful pods can reschedule.
- **Combine with readiness and graceful shutdown** (see this blog's post on probes) so evicted pods drain cleanly.

### Test it

- **Drain a node** during load and watch error rates and PDB behavior.
- **Cordon and drain a zone** in staging to see whether the remaining capacity holds and pods reschedule.
- **Scale down and up** and check the resulting spread.

## A checklist

- [ ] Explicit zone spread (`DoNotSchedule`, `maxSkew: 1`) and node spread (`ScheduleAnyway`) for important workloads
- [ ] `matchLabelKeys: [pod-template-hash]` so rollouts spread correctly
- [ ] A PDB per replicated app, usually `maxUnavailable`, with `unhealthyPodEvictionPolicy: AlwaysAllow`
- [ ] No PDB that can never be satisfied
- [ ] Capacity for peak load with one zone gone, including databases and caches
- [ ] Autoscaler aware of every zone, including empty node groups
- [ ] Drains and zone loss rehearsed

## In short

Replicas protect you only if they fail independently and aren't taken down together. Topology spread constraints place pods across zones and nodes, with hard or soft rules, because the built-in defaults barely spread at all. PodDisruptionBudgets make voluntary evictions such as node drains wait their turn, but don't stop failures, deletes or rollouts, and too-strict budgets block maintenance. Size for losing a zone, spread your dependencies too, and test with real drains.
