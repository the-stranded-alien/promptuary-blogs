---
title: "Kubernetes probes and graceful shutdown: zero dropped requests during deploys"
dek: "Most 'random' 502s during Kubernetes deploys come from two places: probes that mean the wrong thing, and pods that exit before traffic has stopped reaching them. This post explains what startup, readiness and liveness probes each do, the liveness mistakes that cause cascading restarts, and the pod termination sequence, including the race between SIGTERM and endpoint removal and how to drain properly."
date: 2026-10-21
topic: cloud
tags: [kubernetes, reliability, probes, deployments, graceful-shutdown]
takeaways:
  - "Startup probes hold off the other probes while an app boots; readiness decides whether a pod gets traffic (failing removes it from Service endpoints); liveness decides whether the container gets restarted, and should only fail for unrecoverable states like deadlocks."
  - "Never make liveness depend on downstream services or load-sensitive checks: failing it under load restarts healthy pods and turns slowness into an outage. Put dependency checks in readiness, if anywhere."
  - "On deletion, SIGTERM and endpoint removal happen at the same time, so a pod can still receive requests after it's told to stop; keep serving briefly (a preStop sleep), then stop accepting, drain in-flight work, and exit within terminationGracePeriodSeconds (30s by default)."
sources:
  - title: "Liveness, Readiness, and Startup Probes"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/
  - title: "Termination of Pods"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/
  - title: "Container Lifecycle Hooks"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/
---

A rolling deploy should be invisible to users. In practice, many Kubernetes services show a burst of 502s or connection resets every time they ship, or fall over under load as pods restart one after another. Both usually trace back to two things: **probes** configured to mean the wrong thing, and **shutdown** handled as an afterthought.

## Three probes, three different questions

The kubelet runs probes periodically against each container. Each asks a different question and triggers a different action.

### Startup: "has it finished booting?"

If a startup probe is configured, Kubernetes **doesn't run liveness or readiness probes until it succeeds**, giving slow-starting apps time to initialize. If it fails past its threshold, the container is killed and restarted per its restart policy. It runs only at startup.

The Kubernetes docs give a rule of thumb: if your container usually takes longer than `initialDelaySeconds + failureThreshold × periodSeconds` to start, add a startup probe on the **same endpoint** as the liveness probe, with a `failureThreshold` high enough to cover startup, and leave liveness at its defaults. That way a slow start doesn't force a lax liveness probe.

### Readiness: "should it get traffic right now?"

When a readiness probe fails, the **EndpointSlice controller removes the pod's IP** from every matching Service. The pod keeps running but receives no new traffic. Readiness runs for the container's **whole life**, so it's useful both at startup (loading data, warming caches, establishing connections) and later, when recovering from temporary faults or **overload**.

With a readiness probe defined, a pod starts **without traffic** and only receives it once the probe passes.

### Liveness: "is it broken beyond repair?"

When liveness fails more times than its threshold, the kubelet **restarts the container**. It's meant for states the app can't recover from on its own, the docs' example being a **deadlock**: the process is running but making no progress.

If your process already **crashes** when it becomes unhealthy, the docs note you may not need a liveness probe at all, since the restart policy handles it.

## The liveness trap

The docs carry an explicit warning: incorrectly implemented liveness probes can cause **cascading failures**, with containers restarted under high load, failed client requests, and extra load on the remaining pods.

Here's how that happens. A liveness endpoint that checks the database, or that times out when the server is busy, starts failing during a traffic spike or a database blip. The kubelet restarts the pod. Its load moves to the others, which now fail liveness too. Soon every pod is restarting, during exactly the moment you needed capacity.

Rules that avoid it:

- **Liveness checks the process itself**, cheaply: is the event loop responsive, are worker threads alive. Never downstream dependencies.
- **Dependency checks belong in readiness**, if anywhere. The docs suggest exactly this split: liveness passes when the app itself is healthy, while readiness additionally checks that required back-end services are available, so traffic doesn't go to pods that can only return errors. Use this carefully: if a shared dependency is down, every pod goes unready at once, and the Service has no endpoints at all.
- **Be more tolerant in liveness than readiness.** A common pattern from the docs: use the same cheap endpoint for both, but give liveness a **higher `failureThreshold`**, so a struggling pod is taken out of rotation well before it's killed.
- **Mind timeouts.** A probe that times out counts as a failure, and `timeoutSeconds` defaults to **1 second**. On a busy server under heavy CPU load, that's a liveness failure waiting to happen.

## What happens when a pod is deleted

Deploys, scale-downs, node drains and evictions all end with a pod being deleted. The termination flow, per the Kubernetes docs:

1. The pod is marked **Terminating** with a grace period, **30 seconds** by default (`terminationGracePeriodSeconds`).
2. The kubelet runs any **preStop hook**. The grace period countdown has **already started**, and the hook must finish before the stop signal is sent.
3. The container runtime sends **SIGTERM** to process 1 in each container (or the image's configured `STOPSIGNAL`).
4. **At the same time**, the control plane updates the **EndpointSlices**: the terminating endpoint's `ready` condition becomes false, so load balancers stop sending it regular traffic.
5. When the grace period expires, remaining processes get **SIGKILL**. If the preStop hook is still running at that point, the kubelet grants a one-off extension of **2 seconds**.

### The race

Steps 3 and 4 happen **concurrently**, and endpoint changes take time to reach every kube-proxy, ingress controller and cloud load balancer. So your app can receive SIGTERM while traffic is **still arriving**. If it exits immediately, or closes its listener right away, those requests fail. That's where the deploy-time 502s come from.

## Shutting down properly

The fix has three parts.

**1. Keep serving briefly after termination starts.** A `preStop` hook that waits a few seconds delays SIGTERM until the endpoint removal has propagated. Kubernetes has a built-in **sleep** action for this, run by the kubelet, so your image doesn't need a `sleep` binary:

```yaml
spec:
  terminationGracePeriodSeconds: 45
  containers:
    - name: api
      lifecycle:
        preStop:
          sleep:
            seconds: 10
```

**2. Handle SIGTERM in the app.** On SIGTERM: stop accepting **new** connections, let in-flight requests finish, close idle keep-alive connections, flush buffers and commit or release queue messages, then exit. Most HTTP servers have a graceful shutdown call for this.

**3. Budget the time.** The grace period covers **everything**: preStop sleep, draining and cleanup. If you sleep 10 seconds and requests can take 30, a 30-second grace period isn't enough. Set `terminationGracePeriodSeconds` to cover the preStop delay plus your longest legitimate request plus a margin.

Also check:

- **Make sure your app receives the signal.** The runtime signals process 1 in the container. If that's a wrapper script that doesn't pass signals on (for example, one that doesn't `exec` the app), the app never hears SIGTERM and is killed at the deadline.
- **Container order isn't guaranteed.** Containers in a pod get the stop signal in arbitrary order unless they're declared as sidecars, which have special shutdown ordering. A preStop hook can also be used to coordinate.
- **Long-lived connections** (WebSockets, streaming RPCs) don't drain by themselves. Plan how your server tells clients to reconnect elsewhere before it closes them.

## A checklist

- [ ] Startup probe for slow starters, with liveness left at sensible defaults
- [ ] Readiness probe gating traffic, and failing under overload or during warm-up
- [ ] Liveness checks only the process itself, with a higher failure threshold than readiness
- [ ] No downstream dependencies in liveness
- [ ] preStop sleep of a few seconds to outlast endpoint propagation
- [ ] SIGTERM handled: stop accepting, drain, exit, and the app runs as PID 1 or behind an init
- [ ] `terminationGracePeriodSeconds` ≥ preStop + longest request + margin
- [ ] Deploy under load and watch for 5xx to confirm

## In short

Startup probes protect slow boots. Readiness decides whether a pod gets traffic. Liveness restarts a container only when it's irrecoverably stuck, so keep it cheap, local and tolerant, or it will turn load spikes into restart storms. On deletion, SIGTERM and endpoint removal race each other, so add a short preStop sleep, handle SIGTERM by draining in-flight work, and size the grace period to fit. Then deploys stop dropping requests.
