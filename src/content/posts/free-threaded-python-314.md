---
title: "Free-threaded Python 3.14 in practice: when removing the GIL speeds you up, and what can break"
dek: "Python 3.14 makes the no-GIL build officially supported. Here is how to install and detect it, a benchmark of threads with and without the GIL, what silently turns the GIL back on, and the thread-safety rules your code now has to follow."
date: 2025-10-13
topic: engineering
tags: [python, concurrency, performance, latency]
takeaways:
  - "In 3.14 the free-threaded build is supported but optional; pure-Python CPU work in threads finally scales across cores."
  - "Importing a C extension that doesn't declare free-threading support turns the GIL back on, so check sys._is_gil_enabled() in production, not just at startup."
  - "Built-in containers stay internally consistent, but your own shared state needs locks, and shared iterators are not thread-safe."
sources:
  - title: "What's new in Python 3.14"
    publisher: Python documentation
    url: https://docs.python.org/3/whatsnew/3.14.html
  - title: "Python support for free threading"
    publisher: Python documentation (HOWTO)
    url: https://docs.python.org/3/howto/free-threading-python.html
  - title: "PEP 779 – Criteria for supported status for free-threaded Python"
    publisher: Python Enhancement Proposals
    url: https://peps.python.org/pep-0779/
  - title: "PEP 703 – Making the Global Interpreter Lock Optional in CPython"
    publisher: Python Enhancement Proposals
    url: https://peps.python.org/pep-0703/
further:
  - title: "Python Free-Threading Guide"
    publisher: py-free-threading
    url: https://py-free-threading.github.io/
---

Python 3.14, released on 7 October 2025, moves free-threaded CPython from "experimental" to **officially supported** (PEP 779). This is phase II of the plan from PEP 703: the build without the global interpreter lock is supported but optional, and a later decision will settle whether it becomes the default.

If you have CPU-bound Python running in threads, and plenty of web servers, data pipelines and test runners do, this is the first release where it's reasonable to try it seriously. This post shows how, what a realistic speedup looks like, and what to watch for.

## What changed in 3.14

The 3.13 free-threaded build worked, but it was slow and full of temporary workarounds. In 3.14, according to the release notes:

- The PEP 703 implementation is finished, including the C API changes.
- The **specialising adaptive interpreter** (PEP 659), which is a big part of normal CPython speed, now runs in free-threaded mode.
- The single-threaded penalty is now **roughly 5–10%**, depending on platform and compiler. The free-threading HOWTO gives a pyperformance average from about 1% on macOS aarch64 to about 8% on x86-64 Linux.

PEP 779 set the bar for "supported" at a 15% performance overhead and 20% extra memory, and the build met it.

## Installing and detecting it

It's a separate build, usually installed as `python3.14t`. With uv:

```bash
uv python install 3.14t
uv run --no-project --python 3.14t python -VV      # the version string says "free-threading build"
```

There are two separate questions, and you need both answers:

```python
import sys, sysconfig

sysconfig.get_config_var("Py_GIL_DISABLED")   # 1: this interpreter was built free-threaded
sys._is_gil_enabled()                         # False: the GIL is actually off right now
```

They can disagree. A free-threaded build can run *with* the GIL: you can force it on with `PYTHON_GIL=1` or `-X gil=1`, and, more importantly, it can switch back on by itself (see below).

## A benchmark: threads that finally run in parallel

Eight jobs of pure-Python arithmetic, run through a `ThreadPoolExecutor` with 1, 2 and 4 threads:

```python
import time
from concurrent.futures import ThreadPoolExecutor

def work(n: int) -> int:
    total = 0
    for i in range(n):
        total += (i * i) % 7
    return total

def run(threads: int, jobs: int = 8, n: int = 3_000_000) -> float:
    start = time.perf_counter()
    with ThreadPoolExecutor(max_workers=threads) as pool:
        list(pool.map(work, [n] * jobs))
    return time.perf_counter() - start
```

On an Apple M-series laptop with Python 3.14.0:

| Build | 1 thread | 2 threads | 4 threads |
|---|---|---|---|
| Default (GIL) | 0.68 s | 0.68 s | 0.65 s |
| Free-threaded | 0.66 s | 0.32 s | 0.19 s |
| Free-threaded with `PYTHON_GIL=1` | 0.65 s | 0.65 s | 0.67 s |

With the GIL, adding threads does nothing for CPU-bound Python, as everyone knows. Without it, two threads halve the time and four threads give about 3.5×. On this machine and workload the single-thread cost was within noise, which matches the HOWTO's figure of about 1% on macOS aarch64. Expect more on x86-64 Linux, and measure your own code, because a tight loop like this isn't a typical application.

## What turns the GIL back on

This is the most important operational detail. **If you import a C extension that hasn't declared it supports free threading, the interpreter re-enables the GIL** and prints a warning. Your service keeps working, just without the parallelism you deployed it for.

So:

- Check `sys._is_gil_enabled()` *after* your imports, and export it as a metric or a startup log line.
- Check your native dependencies against the compatibility tracker on the Python Free-Threading Guide. Many major packages ship free-threaded wheels, but a single lagging dependency undoes the whole effort.
- In CI, run your test suite on `3.14t` and fail if the GIL is enabled at the end of the run.

## Thread safety: what you get and what you don't

The free-threaded build keeps the *interpreter* safe, not *your program*.

- **Built-in types** such as `dict`, `list` and `set` use internal locks, so individual operations behave much as they did under the GIL and won't corrupt the object.
- **Compound operations are still races.** `counter += 1` or "check if a key exists, then set it" were never atomic. The GIL made those races rarer, and without it they show up. Use a lock:

  ```python
  import threading
  lock = threading.Lock()
  shared = []

  def worker(x):
      with lock:
          shared.append(x)
  ```

- **Don't share iterators between threads.** The HOWTO warns that threads may see duplicate or missing elements. Give each thread its own work, or pull from a `queue.Queue`.
- **Don't inspect another thread's frame locals.** Accessing `frame.f_locals` for a frame running in another thread can crash the interpreter. Debuggers and profilers that do this need updates.

## Should you switch?

| Your workload | Free-threaded 3.14? |
|---|---|
| CPU-bound pure Python in threads | Yes, test it: this is the case it's for |
| I/O-bound (web requests, DB calls) | Little to gain; asyncio or threads with the GIL already overlap I/O |
| Already using `multiprocessing` for CPU work | Maybe: threads share memory and avoid pickling, but check native deps first |
| Heavy NumPy or other native code that releases the GIL | Already parallel in the hot loops; gains come from the Python glue |

3.14 also adds `concurrent.interpreters` (PEP 734), which runs isolated interpreters in one process, each with its own GIL. It's another route to multi-core parallelism with a "share nothing by default" model. The release notes are clear that it's young: starting interpreters isn't optimised yet, and there are few ways to share objects between them.

## In short

Free-threaded Python is now a supported choice. Threads running pure-Python CPU work scale across cores, at a single-thread cost of a few percent. Install `3.14t`, check that the GIL is *actually* off after your imports, protect shared state with locks, and keep iterators thread-local.
