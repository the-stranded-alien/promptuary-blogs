---
title: "Kubernetes autoscaling that behaves: how the HPA decides, tuning behavior, and queue-driven scaling with KEDA"
dek: "Autoscaling looks like one setting: target 70% CPU. In practice it flaps, reacts too late, or never scales because requests aren't set. This guide explains the HPA's formula and defaults, how to tune scale-up and scale-down separately, when CPU is the wrong signal, and how KEDA adds event-driven scaling and scale-to-zero."
date: 2026-04-13
topic: cloud
tags: [kubernetes, autoscaling, keda, hpa, cloud]
takeaways:
  - "The HPA computes desired = ceil(current × metric / target), ignores changes within a 10% tolerance, and measures CPU and memory utilization relative to requests, so pods without requests don't scale on them."
  - "Scale-down waits through a 300-second stabilization window by default; use behavior policies to scale up fast and down slowly, and with several metrics the HPA uses the largest recommendation."
  - "For workers, scale on the backlog, not CPU: KEDA turns queue length and other event sources into HPA metrics and handles scaling between zero and one replica."
sources:
  - title: "Horizontal Pod Autoscaling"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/
  - title: "Scaling Deployments, StatefulSets & Custom Resources"
    publisher: KEDA documentation
    url: https://keda.sh/docs/latest/concepts/scaling-deployments/
  - title: "ScaledObject specification"
    publisher: KEDA documentation
    url: https://keda.sh/docs/latest/reference/scaledobject-spec/
---

The HorizontalPodAutoscaler (HPA) is one of the first things teams turn on in Kubernetes, and one of the most commonly misconfigured. It runs as a control loop in the controller manager, checking every 15 seconds by default, and its behaviour follows a few rules that are worth knowing exactly.

## The formula

For each metric, the HPA computes:

```text
desiredReplicas = ceil( currentReplicas × currentMetricValue / desiredMetricValue )
```

With 4 replicas at an average of 100% CPU against a 50% target, that's `ceil(4 × 100 / 50) = 8`. Three details from the docs decide how it behaves in practice:

- **Tolerance.** If the ratio is within **10%** of 1.0, the HPA does nothing. At 52% against a 50% target, the ratio is 1.04, so there's no change. This prevents constant small adjustments.
- **Utilization is relative to requests.** "70% CPU" means 70% of the pod's CPU **request**, not of the node or the limit. If requests aren't set, utilization is undefined and the HPA takes no action for that metric. Pods without requests silently never scale on CPU.
- **Several metrics: the largest wins.** The HPA computes a proposal per metric and uses the **highest**, so every target is satisfied.

Two consequences follow. Requests must be **realistic**: too low and the HPA scales out at modest load, too high and it never scales. And a target of 70% leaves 30% headroom for the time it takes new pods to start and become ready.

## Tune up and down separately

Scaling up late costs latency and errors. Scaling down too eagerly causes **flapping**: remove pods, load rises, add them back. The `behavior` field in `autoscaling/v2` controls each direction:

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata: { name: api }
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: api }
  minReplicas: 3
  maxReplicas: 40
  metrics:
  - type: Resource
    resource: { name: cpu, target: { type: Utilization, averageUtilization: 65 } }
  behavior:
    scaleUp:
      stabilizationWindowSeconds: 0
      policies:
      - { type: Percent, value: 100, periodSeconds: 30 }   # can double every 30 s
    scaleDown:
      stabilizationWindowSeconds: 300                      # the default for scale-down
      policies:
      - { type: Percent, value: 20, periodSeconds: 60 }    # remove at most 20% a minute
```

- **`stabilizationWindowSeconds`**: the HPA looks at its recommendations over the window and picks the safest one, the highest when scaling down. The default is **300 seconds for scale-down** and **0 for scale-up**.
- **`policies`**: cap how many pods (`type: Pods`) or what percentage (`type: Percent`) may change per period.

"Up fast, down slow" is the right default for most services.

## When CPU is the wrong signal

CPU works for CPU-bound request handlers. It fails for:

- **I/O-bound services** waiting on databases or upstream APIs: latency climbs while CPU stays low.
- **Queue workers**: what matters is how much work is waiting, not how busy the current workers look.
- **GPU inference**: the bottleneck is GPU memory and batch occupancy, not pod CPU.

The HPA supports **custom metrics** (per-pod, such as requests in flight) and **external metrics** (from outside the cluster, such as queue depth), through a metrics adapter. Setting one up by hand is fiddly, which is where KEDA comes in.

## KEDA: event-driven scaling

**KEDA** (Kubernetes Event-Driven Autoscaling) connects event sources (Kafka, RabbitMQ, SQS, Redis, Prometheus queries, cron and many more) to the HPA. You declare a `ScaledObject`, and KEDA creates and manages the HPA for you:

```yaml
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata: { name: email-worker }
spec:
  scaleTargetRef: { name: email-worker }
  minReplicaCount: 0          # default 0: allow scale to zero
  maxReplicaCount: 50         # default 100
  pollingInterval: 30         # default 30 s
  cooldownPeriod: 300         # default 300 s, only for scaling back to zero
  triggers:
  - type: rabbitmq
    metadata:
      queueName: emails
      mode: QueueLength
      value: "100"            # target ~100 waiting messages per replica
```

KEDA splits scaling into two phases:

- **Activation (0 ↔ 1):** KEDA itself decides whether the workload should run at all, based on whether the trigger is active (above an optional activation threshold, default 0).
- **Scaling (1 ↔ N):** the generated HPA scales on the metric KEDA supplies, with the usual formula and behavior.

Scale-to-zero is valuable for bursty workers, preview environments and batch consumers. The trade-off is **cold start**: the first message waits for a pod to schedule and start. Keep `minReplicaCount: 1` for latency-sensitive paths.

For long-running jobs, where a scale-down could kill a worker mid-task, KEDA also offers **ScaledJobs**, which run each unit of work as a Kubernetes Job.

## Checklist

- [ ] Every scaled container has realistic CPU and memory **requests**
- [ ] Target utilization leaves headroom for pod start-up time
- [ ] Readiness probes are accurate, so new pods get traffic only when ready
- [ ] `behavior`: fast scale-up, slow and rate-limited scale-down
- [ ] `minReplicas` covers baseline load and zone spread. `maxReplicas` protects downstream dependencies and budget
- [ ] Workers scale on backlog (KEDA or external metrics), not CPU
- [ ] Cluster autoscaling or node provisioning can actually supply the nodes the HPA asks for

## In short

The HPA multiplies the current replica count by metric over target, ignores changes within 10%, measures utilization against requests, and takes the largest proposal across metrics. Give pods realistic requests, scale up fast and down slowly with `behavior`, and choose a metric that reflects the bottleneck. For queue workers and event-driven systems, KEDA turns backlog into HPA metrics and adds scale-to-zero, at the cost of a cold start.
