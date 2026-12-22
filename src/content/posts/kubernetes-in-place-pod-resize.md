---
title: "In-place pod resize in Kubernetes: changing CPU and memory without restarting, and where it bites"
dek: "Since Kubernetes 1.35, resizing a running container's CPU and memory is stable. Here is how the resize subresource and resizePolicy work, a live demo where CPU changes with no restart and memory triggers one by design, the spec-versus-status gap that confuses dashboards, and the limits to plan around."
date: 2026-07-06
topic: cloud
tags: [kubernetes, autoscaling, cgroups, platform-engineering, cost]
takeaways:
  - "Resize a running pod through the resize subresource; the kubelet rewrites the container's cgroup limits, so CPU changes apply without a restart."
  - "resizePolicy decides per resource whether a change restarts the container; runtimes such as the JVM and Python can't shrink or grow their heap live, so memory often needs RestartContainer."
  - "spec shows what you asked for and status shows what the container actually has; a resize the node can't fit stays pending, so alert on PodResizePending, not on spec."
sources:
  - title: "Resize CPU and Memory Resources assigned to Containers"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/tasks/configure-pod-container/resize-container-resources/
  - title: "Kubernetes 1.35: In-Place Pod Resize Graduates to Stable"
    publisher: Kubernetes Blog
    url: https://kubernetes.io/blog/2025/12/19/kubernetes-v1-35-in-place-pod-resize-ga/
  - title: "KEP-1287: In-place Update of Pod Resources"
    publisher: Kubernetes Enhancements (SIG Node)
    url: https://github.com/kubernetes/enhancements/tree/master/keps/sig-node/1287-in-place-update-pod-resources
---

For most of Kubernetes' history, a pod's CPU and memory requests were fixed at creation. Changing them meant deleting the pod and making a new one. That's fine for stateless web servers behind a load balancer, and painful for anything with warm caches, long-lived connections or slow startup. It's also why the Vertical Pod Autoscaler was rarely run in its automatic mode.

**In-place pod resize** removes that restriction. It was alpha in 1.27, beta and on by default in 1.33, and graduated to stable in **1.35** in December 2025. This post shows how it works and where the sharp edges are.

## How it works

Container limits are enforced by Linux cgroups. A CPU limit is a quota in `cpu.max`, and a memory limit is a ceiling in `memory.max`. Nothing about a running process prevents those values from changing, so in-place resize is mostly plumbing to let you change them safely:

- You change `spec.containers[*].resources` through a dedicated **`resize` subresource**, not a normal update.
- The kubelet checks that the node has room, then calls the container runtime's `UpdateContainerResources` (part of the CRI, implemented by containerd and CRI-O) to rewrite the cgroup values, and reads back what was applied. When several containers change, the design doc (KEP-1287) applies decreases before increases, so container limits never exceed the pod's.
- `status.containerStatuses[*].resources` reports what the container *actually* has, which can differ from what the spec asks for.

```bash
kubectl patch pod web --subresource resize --patch \
  '{"spec":{"containers":[{"name":"app","resources":{"requests":{"cpu":"500m"},"limits":{"cpu":"1"}}}]}}'
```

You need kubectl 1.32 or later for `--subresource=resize`.

## resizePolicy: restart or not, per resource

Each container can say, per resource, whether a change needs a restart:

```yaml
containers:
- name: app
  image: busybox:1.36
  command: ["sh", "-c", "sleep infinity"]
  resizePolicy:
  - {resourceName: cpu,    restartPolicy: NotRequired}
  - {resourceName: memory, restartPolicy: RestartContainer}
  resources:
    requests: {cpu: 250m, memory: 64Mi}
    limits:   {cpu: 500m, memory: 128Mi}
```

`NotRequired` (the default) applies the change live. `RestartContainer` restarts that container, but not the pod: it keeps its IP, volumes and node.

Why restart for memory? Many runtimes size themselves at startup. The 1.35 announcement says directly that Java and Python runtimes don't support resizing memory without a restart. A JVM started with a 1 GiB heap won't use a bigger limit, and lowering the limit underneath it invites the OOM killer.

## A live demo

I ran the pod above on a throwaway minikube cluster with Kubernetes 1.33, reading the container's cgroup files after each step:

```text
-- before
cpu.max=50000 100000   memory.max=134217728   restarts=0
-- after CPU 500m -> 1 (NotRequired)
cpu.max=100000 100000  memory.max=134217728   restarts=0
-- after memory 128Mi -> 256Mi (RestartContainer)
cpu.max=100000 100000  memory.max=268435456   restarts=1
```

The CPU quota doubled in place with no restart. The memory change restarted the container, as its policy says, and the event log read `Container app resize requires restart`.

Two more checks:

```text
-- requests and limits made equal (Burstable -> Guaranteed)
The Pod "resize-demo" is invalid: spec: Invalid value: "Burstable":
  Pod QOS Class may not change as a result of resizing

-- 64 CPUs on a 4-CPU node
PodResizePending=True reason=Infeasible
  msg=Node didn't have enough capacity: cpu, requested: 64000, capacity: 4000
```

That last one is the most important operational lesson. On this 1.33 cluster, the patch was **accepted**: `spec` now said 64 CPUs while `status` still showed 1. The current docs say that newer API servers reject a resize that exceeds the node's allocatable capacity at admission. Either way, some resizes can only be granted later.

## Spec, status and the pending states

The docs define the conditions to watch:

| Condition | Meaning |
|---|---|
| `PodResizePending`, reason `Deferred` | Fits the node in principle but not right now; the kubelet retries |
| `PodResizePending`, reason `Infeasible` | Can't happen on this node |
| `PodResizeInProgress` | Accepted and being applied (errors show here with reason `Error`) |

So:

- **Dashboards and cost reports should read `status`, not `spec`.** Spec is a request. During a deferred or infeasible resize, it overstates what the pod has.
- **Alert on `PodResizePending`** that persists. An autoscaler that keeps asking for more than the node can give will never get it, and only a new pod on a bigger node will help.
- **Deferred resizes are queued by priority.** The 1.35 announcement lists the order: PriorityClass, then QoS class, then how long the resize has been deferred.

## What changed at GA, and what's still restricted

From the 1.35 announcement:

- **Memory limit decreases are allowed.** The kubelet only applies one if current usage is below the new limit, and the announcement notes this check is best-effort, not a guarantee.
- **VPA's `InPlaceOrRecreate` mode is beta.** It resizes in place when it can and recreates the pod when it can't.
- **Still not allowed:** resizing alongside swap, the static CPU Manager or the static Memory Manager, and resources other than CPU and memory. The QoS class can't change, as the demo showed, and Windows nodes aren't supported.

## Using it well

1. **Set resizePolicy deliberately.** CPU is almost always `NotRequired`. For memory, use `RestartContainer` unless your runtime really adapts to a changing limit (for example, a Go service with `GOMEMLIMIT` updated from the cgroup).
2. **Start small, grow on demand.** Startup-heavy apps (JIT warm-up, cache loading) can request extra CPU for startup and resize down after readiness, instead of reserving peak CPU forever.
3. **Leave node headroom** if you rely on growing pods, or resizes will sit in `Deferred`.
4. **Keep requests honest.** The scheduler accounts for the larger of desired, allocated and actual requests during a resize, so oversized requests block other pods just as before.

## In short

In-place resize lets the kubelet rewrite a running container's cgroup limits, so CPU changes apply without a restart, and memory changes restart only the container when your runtime needs it. Treat `status` as the truth, watch for `PodResizePending`, and remember that the QoS class and non-CPU/memory resources still can't change.
