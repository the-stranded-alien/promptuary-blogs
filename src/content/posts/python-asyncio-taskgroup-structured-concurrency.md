---
title: "Structured concurrency in Python: TaskGroup, timeouts and ExceptionGroups instead of gather and orphan tasks"
dek: "Async Python code fails in quiet ways: a task garbage-collected mid-flight, a gather that leaves siblings running after an error, a timeout that doesn't cancel what it should. asyncio.TaskGroup and asyncio.timeout make task lifetimes follow the code's structure. This post shows how, and how to handle the ExceptionGroups they raise."
date: 2026-05-11
topic: engineering
tags: [python, asyncio, concurrency, reliability, backend]
takeaways:
  - "With TaskGroup, every task started in the block finishes before the block exits; if one fails, the others are cancelled and the errors are raised together as an ExceptionGroup."
  - "asyncio.gather leaves sibling tasks running after the first error (unless gather itself is cancelled); and a bare create_task can be garbage-collected mid-execution because the loop keeps only weak references."
  - "Use async with asyncio.timeout(...) to bound a whole block; handle grouped errors with except*, and keep fan-out bounded with a semaphore."
sources:
  - title: "Coroutines and Tasks (TaskGroup, timeout, gather, create_task)"
    publisher: Python documentation
    url: https://docs.python.org/3/library/asyncio-task.html
  - title: "PEP 654: Exception Groups and except*"
    publisher: Python Enhancement Proposals
    url: https://peps.python.org/pep-0654/
  - title: "What's New In Python 3.11"
    publisher: Python documentation
    url: https://docs.python.org/3/whatsnew/3.11.html
---

Async Python makes it easy to start work concurrently, and surprisingly easy to lose track of it. Three bugs show up again and again in production services:

1. A task started with `asyncio.create_task()` and never stored **silently disappears**. The docs warn that the event loop keeps only weak references to tasks, so an unreferenced task "may get garbage collected at any time, even before it's done."
2. `asyncio.gather()` raises the first exception, but **the other awaitables keep running**. They aren't cancelled unless the `gather` itself is cancelled. You've returned an error to the caller while database writes and API calls continue in the background.
3. A timeout around one call doesn't cover cleanup, retries or sibling work, so requests overrun their budget.

**Structured concurrency** fixes all three with one rule: concurrent tasks live inside a block, and the block doesn't exit until they're all finished. Python 3.11 added the tools for it.

## TaskGroup

```python
import asyncio

async def load_dashboard(user_id: str) -> dict:
    async with asyncio.TaskGroup() as tg:
        profile = tg.create_task(fetch_profile(user_id))
        orders = tg.create_task(fetch_orders(user_id))
        alerts = tg.create_task(fetch_alerts(user_id))
    # Here, all three are done, successfully.
    return {"profile": profile.result(), "orders": orders.result(), "alerts": alerts.result()}
```

The semantics, from the asyncio docs:

- The `async with` block **waits for every task** created in the group before exiting.
- If any task fails with an exception other than `CancelledError`, **the remaining tasks are cancelled**. If the block's own body is still running, it's cancelled too.
- Once everything has finished, the failures are raised together as an **`ExceptionGroup`**.
- `KeyboardInterrupt` and `SystemExit` still cancel the rest, but are re-raised as themselves rather than wrapped.

The docs describe this as "stronger safety guarantees than `gather`". When `fetch_orders` fails, `fetch_profile` and `fetch_alerts` are cancelled, not left running, and you get the error only after they've stopped. The group also holds strong references to its tasks, so none can be garbage-collected mid-flight.

## Handling ExceptionGroups with except*

Because several tasks can fail at once, a TaskGroup raises an `ExceptionGroup`, introduced by **PEP 654** with the `except*` syntax:

```python
try:
    data = await load_dashboard(user_id)
except* TimeoutError:
    return degraded_response()
except* PermissionError as eg:
    log.warning("denied: %s", eg.exceptions)
    raise HTTPForbidden()
```

Each `except*` clause handles the matching subset of the group, and runs at most once. Unmatched exceptions continue to propagate. A plain `except ValueError:` **won't** catch a `ValueError` wrapped in a group, which is a common surprise when migrating from `gather`. Update error handling at the same time.

## Timeouts for a whole block

`asyncio.timeout()` (also 3.11) bounds everything inside it:

```python
async def handle(request):
    try:
        async with asyncio.timeout(2.0):              # the whole request budget
            async with asyncio.TaskGroup() as tg:
                a = tg.create_task(call_service_a())
                b = tg.create_task(call_service_b())
            return combine(a.result(), b.result())
    except TimeoutError:
        return fallback()
```

When the deadline passes, the code inside is cancelled, which cancels the TaskGroup and all its tasks, and the cancellation is converted into `TimeoutError` at the `async with` boundary. Catch it outside the context manager. `asyncio.timeout_at()` takes an absolute deadline, useful for propagating one request deadline through several layers. `Timeout.reschedule()` lets you extend or shorten it.

Older code uses `asyncio.wait_for()`. Since 3.12 it's implemented on top of `asyncio.timeout()`, but the context-manager form is clearer when several awaits share one budget.

## Bounding fan-out

A TaskGroup will happily start 10,000 tasks. If each opens a connection, that's an outage. Bound concurrency with a semaphore:

```python
async def fetch_all(urls: list[str], limit: int = 20) -> list[bytes]:
    sem = asyncio.Semaphore(limit)
    async def one(url: str) -> bytes:
        async with sem:
            return await fetch(url)
    async with asyncio.TaskGroup() as tg:
        tasks = [tg.create_task(one(u)) for u in urls]
    return [t.result() for t in tasks]
```

## When gather or bare tasks are still right

- **`gather(..., return_exceptions=True)`** is right when you *want* every result, failures included, and failures shouldn't cancel the others: for example, a health check that reports on ten dependencies.
- **Fire-and-forget background tasks** (a metrics flush, a cache warm-up) are sometimes needed. Keep a strong reference, as the docs show, and log failures yourself:

```python
background = set()
task = asyncio.create_task(warm_cache())
background.add(task)
task.add_done_callback(background.discard)
```

Without the set, the task can vanish. Without awaiting it, its exceptions are never retrieved, so add a done-callback that logs them. Better still, give long-lived background work an owner: a TaskGroup created at application start-up, whose lifetime matches the app's.

## Cancellation hygiene

Structured concurrency relies on cancellation, so code must cooperate:

- **Don't swallow `CancelledError`.** If you catch it to clean up, re-raise it.
- **Clean up in `finally`** or with `async with` resources, so cancelled tasks close connections and release locks.
- **Shield sparingly.** `asyncio.shield()` protects an operation from cancellation, which is occasionally right (finishing a commit) but easy to overuse.

## A migration checklist

- [ ] Replace `gather` used for "all must succeed" fan-out with `TaskGroup`
- [ ] Replace untracked `create_task` calls with TaskGroups, or keep strong references and log failures
- [ ] Update `except` clauses to `except*` where TaskGroup errors propagate
- [ ] Put request-level budgets in `asyncio.timeout()` blocks
- [ ] Bound fan-out with semaphores
- [ ] Audit `except CancelledError` and `except BaseException` blocks for swallowed cancellations

## In short

Structured concurrency ties task lifetimes to code blocks. `asyncio.TaskGroup` waits for all its tasks, cancels siblings when one fails, and raises errors together as an `ExceptionGroup` handled with `except*`. `asyncio.timeout()` bounds a whole block of concurrent work. Together they remove orphaned tasks, runaway siblings and leaky timeouts. Keep `gather(return_exceptions=True)` for collect-everything cases, and give any background task a strong reference and an owner.
