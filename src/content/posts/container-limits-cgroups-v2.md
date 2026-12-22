---
title: "What container limits actually do: cgroups v2 memory.max, OOM kills and CPU throttling, measured"
dek: "A container memory limit is a kernel OOM kill waiting to happen, and a CPU limit is a quota that pauses your threads, while nproc still reports every core on the host. Experiments in Docker show exit code 137, the counters that explain it, and 8.9 seconds of throttling (summed across CPUs) in a 3-second job."
date: 2025-09-08
topic: cloud
tags: [containers, kubernetes, linux, cgroups, performance]
takeaways:
  - "A memory limit is cgroup v2 memory.max: when usage can't be reclaimed below it, the kernel's OOM killer ends a process (exit code 137); memory.events shows it happened."
  - "A CPU limit is cpu.max, a quota of CPU time per 100 ms period: threads that use the quota early are paused until the next period, which shows up as latency, not errors."
  - "Inside a container, nproc and os.cpu_count() still report the host's cores; size thread pools and runtimes from the cgroup limits, not the core count."
sources:
  - title: "Control Group v2"
    publisher: Linux kernel documentation
    url: https://docs.kernel.org/admin-guide/cgroup-v2.html
  - title: "Resource Management for Pods and Containers"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/
  - title: "Resource constraints"
    publisher: Docker documentation
    url: https://docs.docker.com/engine/containers/resource_constraints/
---

`resources.limits` in a Kubernetes manifest, or `--memory` and `--cpus` on `docker run`, look like simple settings. Underneath, they are Linux **cgroup v2** files, and the kernel enforces them in ways that surprise people: processes killed without a log line, latency spikes with no errors, and runtimes that size themselves for a machine they can't use.

Everything below ran in Docker (Debian, `node:22` image), reading the cgroup files from inside the container.

## Memory: memory.max and the OOM killer

`--memory=256m` becomes the cgroup file `memory.max`:

```console
$ docker run --rm --memory=256m --memory-swap=256m node:22 cat /sys/fs/cgroup/memory.max
268435456
```

The kernel docs define it: if a cgroup's usage reaches `memory.max` and can't be reduced, "the OOM killer is invoked in the cgroup". A Python process allocating 10 MB at a time:

```console
$ docker run --name cgoom --memory=256m --memory-swap=256m node:22 python3 -c '
b = []
for i in range(40):
    b.append(bytearray(10*1024*1024)); print("allocated", (i+1)*10, "MB", flush=True)'
...
allocated 250 MB
$ echo $?
137
$ docker inspect cgoom --format '{{.State.OOMKilled}}'
true
```

No Python exception, no `MemoryError` and no traceback. The process just stops. Exit code **137** is 128 + 9: killed by `SIGKILL`. Kubernetes reports the same as `OOMKilled`. Inside the cgroup, `memory.events` records it:

```text
max 35        # times usage hit the limit and forced reclaim
oom 1         # times an allocation was about to fail
oom_kill 1    # processes the OOM killer ended
```

Two practical consequences:

- **The killed process may not be the one you expect.** In a container with several processes (a shell plus your app, or a worker pool), the kernel picks a victim. In the run above, the `python3` child died and the shell survived to print `memory.events`.
- **Page cache counts too.** Reading big files fills the page cache inside your cgroup. The kernel reclaims it before killing anything, which is why `max` was 35 and `oom` only 1, but heavy I/O near the limit costs latency.

### memory.high: a softer limit

cgroup v2 also has `memory.high`. Above it, the kernel throttles the cgroup's processes and reclaims aggressively, but per the docs it never invokes the OOM killer. Docker leaves it at `max`. Kubernetes uses it through its cgroup v2 **MemoryQoS** feature, which adds memory throttling. Throttling turns a crash into a slowdown you can see and alert on, which is usually better.

## CPU: a quota, not a core count

`--cpus=1.5` becomes `cpu.max`:

```console
$ docker run --rm --cpus=1.5 node:22 cat /sys/fs/cgroup/cpu.max
150000 100000
```

That's "$MAX $PERIOD" in microseconds: up to 150 ms of CPU time per 100 ms period, across all threads. It isn't "1.5 cores". Four threads can each run flat out for 37.5 ms and then *all* wait for the next period.

A job with four processes spinning for 3 seconds of wall time under `--cpus=1`:

```text
usage_usec      3215115     # ~3.2 s of CPU in total: one CPU's worth
nr_periods           34
nr_throttled         31     # throttled in 31 of 34 periods
throttled_usec  8935593     # 8.9 s throttled, summed across CPUs
```

Nothing failed. The work just got a quarter of the CPU it asked for, in bursts. For a latency-sensitive service, that's the danger: a request that needs 30 ms of CPU, arriving after other threads have used the period's quota, waits for the next period. The result is periodic tail-latency spikes that don't show in average CPU graphs. Kubernetes' docs put it plainly: CPU limits are "enforced by CPU throttling". `nr_throttled` and `throttled_usec` (as `container_cpu_cfs_throttled_*` in cAdvisor metrics) are the counters to watch.

## The runtime doesn't always know

Inside the same `--cpus=1.5` container:

```console
$ nproc
4
$ python3 -c "import os; print(os.cpu_count())"
4
```

Both report the **host's** four CPUs, because CPU quota doesn't change which CPUs you may run on, only how long. Anything that sizes itself from the core count, such as thread pools, worker processes, GC threads or `multiprocessing.Pool()`, creates 4 workers to share 1.5 CPUs' worth of time, which increases throttling.

Memory is handled better by some runtimes. Node 22's default V8 heap limit was **2,096 MB** in an unlimited container and **259 MB** under `--memory=256m`, so it read the cgroup limit. Not every runtime does that, and the heap is only part of a process's memory. Check yours explicitly.

What to do:

- **Set worker counts from the limit.** Read `/sys/fs/cgroup/cpu.max` at startup, or pass the value in (for example, `WORKERS` from the Kubernetes downward API), and round down.
- **Leave memory headroom** between the runtime's heap or cache size and `memory.max`. Native allocations, thread stacks and page cache all count.
- **Watch the counters**: `memory.events` (`oom_kill`, `high`) and `cpu.stat` (`nr_throttled`), not just usage percentages.

## Limits vs requests in Kubernetes

Kubernetes splits the two: **requests** decide scheduling and reserve capacity on the node, and **limits** are what the kernel enforces. Common practice:

- **Memory:** set a limit, usually equal to the request for predictable services, so the pod can't push others into node-level OOM.
- **CPU:** many teams set a request and *no* limit for latency-sensitive services, so they can burst into idle node CPU instead of being throttled. A CPU limit makes sense for noisy batch work you want to cap.

Whatever you choose, make it from measured `nr_throttled` and peak memory, not guesses.

## In short

Container limits are cgroup files. `memory.max` gets you killed with exit code 137 and an `oom_kill` count when memory can't be reclaimed. `cpu.max` is a per-period quota that pauses all your threads once it's used up. Inside the container, core counts still show the host. Size runtimes from the limits, watch `memory.events` and `cpu.stat`, and choose CPU limits deliberately.
