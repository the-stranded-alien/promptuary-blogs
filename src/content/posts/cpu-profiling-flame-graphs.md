---
title: "Reading flame graphs: sampling profilers, on-CPU versus off-CPU time, and finding the real hot path"
dek: "When a service is slow or burning CPU, guessing at the cause wastes days. A sampling profiler plus a flame graph shows where the time actually goes, in one picture. This post explains how stack sampling works, how to read a flame graph correctly (the x-axis isn't time), why stacks come out broken, and why CPU profiles alone miss time spent waiting."
date: 2026-09-14
topic: engineering
tags: [performance, profiling, flame-graphs, observability, linux]
takeaways:
  - "Sampling profilers capture stack traces at a fixed rate (often 99 Hz, an odd rate chosen to avoid lockstep with periodic work), then aggregate identical stacks; cost stays low and proportional to the sample rate."
  - "In a flame graph the y-axis is stack depth and the x-axis is the sample population sorted alphabetically, not time; width is how often a frame was on the stack, and the top edge is what was running on-CPU."
  - "Missing towers usually mean broken stack walking (frame pointers omitted); and CPU profiles only see running threads, so use off-CPU analysis for time blocked on I/O, locks and the scheduler."
sources:
  - title: "Flame Graphs"
    publisher: Brendan Gregg
    url: https://www.brendangregg.com/flamegraphs.html
  - title: "CPU Flame Graphs"
    publisher: Brendan Gregg
    url: https://www.brendangregg.com/FlameGraphs/cpuflamegraphs.html
  - title: "Off-CPU Analysis"
    publisher: Brendan Gregg
    url: https://www.brendangregg.com/offcpuanalysis.html
---

"The service got slower after the release" is one of the most common performance questions, and one of the most commonly answered by guessing: the database, the new JSON library, garbage collection. A **profiler** replaces guessing with measurement, and a **flame graph** makes the measurement readable in seconds. Brendan Gregg created flame graphs, and his pages remain the clearest reference. This post follows them.

## How sampling profilers work

A **sampling profiler** interrupts the program at a fixed frequency and records the **current stack trace** of each thread: which function is running, which function called it, and so on down to `main`. After thousands of samples, functions that consume more CPU appear in proportionally more stacks.

On Linux, `perf` is the standard tool:

```bash
perf record -F 99 -p <PID> -g -- sleep 30   # sample at 99 Hz with call graphs, for 30 s
perf script | stackcollapse-perf.pl | flamegraph.pl > cpu.svg
```

Two details worth knowing:

- **Why 99 Hz and not 100?** Gregg explains that odd rates like 99 and 199 avoid sampling **in lockstep** with periodic activity (timers, ticks), which would give misleading results.
- **Overhead is bounded** by the sample rate and stack depth, which is why sampling, unlike instrumenting every function call, is safe to run in production. That's the basis of continuous profiling tools.

Raw output from `perf report` is a long text tree. The flame graph is the same data, aggregated visually.

## Reading a flame graph correctly

From Gregg's summary:

- **Each rectangle is a stack frame** (a function).
- **The y-axis is stack depth.** `main` (or the thread start) is at the bottom, and each layer up is a function called by the one below.
- **The x-axis is the stack population, sorted alphabetically. It is not the passage of time.** Left-to-right order tells you nothing about when things happened. Identical stacks are merged, and sorting just lets frames merge as widely as possible.
- **Width is what matters.** The wider a frame, the more often it appeared in samples, so the more time was spent in it **or in functions it called**.
- **The top edge is what was actually on-CPU.** A wide frame with a flat top (a "plateau") is a function burning CPU itself. A wide frame with many narrower frames above it is spending its time in callees.
- **Colors are usually random** warm hues to separate adjacent frames, unless a variant uses color to mean code type (kernel or user, JIT or native).

So the reading strategy is: **look for the widest plateaus along the top edge**, then follow each down to see which code path led there.

```text
[                       main                               ]
[      handle_request                 ][  gc_worker        ]
[ parse_json  ][ render_template      ][  mark   ][ sweep  ]
[ utf8_decode ][ escape_html ]
```

Here the question isn't "what ran first" but "which plateaus are wide": `utf8_decode`, `escape_html` and GC marking.

**Variations:**
- **Icicle graphs** flip the y-axis (roots at the top).
- **Reversed** (bottom-up) merging groups by the leaf function, which helps when one hot function is called from many places. Gregg shows a case where reversing merged scattered "hair" into two towers worth **55%** of samples: runaway NUMA rebalancing in a kernel version.
- **Differential flame graphs** compare two profiles, such as before and after a release, and color frames by growth or shrinkage.

## When stacks come out broken

Profilers walk the stack using **frame pointers** or debug information. Gregg notes that many compilers, including gcc, omit the frame pointer as an optimization, which breaks frame-pointer-based stack walking. This is common for packages installed from Linux distributions, and the symptom is a flame graph with **missing towers** or truncated stacks. Fixes:

- Recompile with **`-fno-omit-frame-pointer`**, or
- install **debuginfo** and use perf's **DWARF** stack walker (more overhead).

Managed runtimes have their own requirements: JIT-compiled languages need the runtime to expose symbol maps, or you get unnamed hex addresses. Most language ecosystems have a native sampling profiler (`pprof` for Go, `async-profiler` for the JVM, `py-spy` for Python) that handles this and can output flame graphs.

## On-CPU isn't the whole story

A CPU profile only samples threads that are **running**. If your request takes 800 ms but uses 20 ms of CPU, the other 780 ms is **off-CPU**: waiting on disk or network I/O, locks, timers, paging, or the scheduler. A CPU flame graph will show you the 20 ms in great detail and say nothing about the rest.

**Off-CPU analysis** measures time spent blocked, with stack traces, by tracing the kernel scheduler's view of when threads switch out and back in. Gregg describes it as complementary to CPU analysis: together they account for **100% of thread time**. The resulting off-CPU flame graphs show which code paths spent time waiting and on what, such as a mutex, a `read()` on a socket, or a `fsync`.

Rule of thumb:

- **High CPU utilization, slow throughput** → CPU flame graph.
- **Low CPU, high latency** → off-CPU analysis, or distributed tracing if the wait is on other services.

## A practical workflow

1. **Reproduce under realistic load**, or profile production directly with sampling, since profiles of toy inputs mislead.
2. **Capture 30–60 seconds** at 99 Hz. Include kernel stacks if system time is high.
3. **Find the widest plateaus** at the top edge and follow them down to your own code.
4. **Form a hypothesis**, change one thing, then **profile again** and compare, ideally with a differential flame graph.
5. **Check off-CPU** if wall-clock latency and CPU time don't add up.
6. **Keep continuous profiling** on in production, so you can compare yesterday with today when a regression appears.

## Common misreadings

- **"Left side happened first."** No. The x-axis is alphabetical.
- **"The tallest tower is the problem."** Height is call depth, not cost. Width is cost.
- **"This function is cheap because it's narrow at the top."** A frame's width includes its callees. Look at what's above it.
- **"The profile shows no hotspot, so the code is fine."** Maybe the time is off-CPU.

## In short

Sampling profilers capture stack traces at a fixed, odd rate like 99 Hz and aggregate them cheaply enough for production. In a flame graph, the y-axis is stack depth, the x-axis is the alphabetically sorted sample population (not time), width is the share of samples, and the top edge is what was on-CPU, so look for wide plateaus. Fix broken stacks with frame pointers or DWARF, use reversed and differential views when needed, and remember that CPU profiles miss time spent waiting, which off-CPU analysis captures.
