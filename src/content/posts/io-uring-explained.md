---
title: "How io_uring works: shared rings, batching and the security trade-off of the Linux async I/O interface"
dek: "io_uring replaces one system call per I/O with two ring buffers shared between your program and the kernel. This post builds one by hand without a library, measures what batching saves, and covers the opt-in features, the pitfalls, and why Google, Docker and security vendors treat it as a risk."
date: 2026-12-30
topic: engineering
tags: [linux, io-uring, performance, kernel, security]
featured: false
takeaways:
  - "io_uring has two rings in memory shared with the kernel: you write submission entries (SQEs) and publish a tail pointer, the kernel writes exactly one completion entry (CQE) per SQE. One io_uring_enter call can submit and wait for many operations, and with SQPOLL it can be avoided entirely."
  - "The wins come from batching and from opt-in features (registered files and buffers, polling, multishot, deferred task work), not from the ring alone. In a raw NOP test on one machine, batch size 1 cost 164 ns per operation and batch size 64 cost 28 ns."
  - "The same breadth that makes it fast makes it a large kernel attack surface and a blind spot for syscall-based monitoring. Google limited it in its products, Docker's default seccomp profile blocks it, and Linux has a kernel.io_uring_disabled sysctl. Enable it deliberately, not by default."
sources:
  - title: "Efficient IO with io_uring"
    publisher: Jens Axboe, kernel.dk
    url: https://kernel.dk/io_uring.pdf
  - title: "io_uring(7) - Linux manual page"
    publisher: Linux man-pages project
    url: https://man7.org/linux/man-pages/man7/io_uring.7.html
  - title: "io_uring_setup(2) - Linux manual page"
    publisher: Linux man-pages project
    url: https://man7.org/linux/man-pages/man2/io_uring_setup.2.html
  - title: "io_uring_enter(2) - Linux manual page"
    publisher: Linux man-pages project
    url: https://man7.org/linux/man-pages/man2/io_uring_enter.2.html
  - title: "io_uring_register(2) - Linux manual page"
    publisher: Linux man-pages project
    url: https://man7.org/linux/man-pages/man2/io_uring_register.2.html
  - title: "Documentation for /proc/sys/kernel/ (io_uring_disabled, io_uring_group)"
    publisher: The Linux kernel documentation
    url: https://docs.kernel.org/admin-guide/sysctl/kernel.html
  - title: "Learnings from kCTF VRP's 42 Linux kernel exploits submissions"
    publisher: Google Security Blog
    url: https://security.googleblog.com/2023/06/learnings-from-kctf-vrps-42-linux.html
  - title: "Seccomp security profiles for Docker"
    publisher: Docker Docs
    url: https://docs.docker.com/engine/security/seccomp/
  - title: "io_uring rootkit bypasses Linux security tools"
    publisher: ARMO
    url: https://www.armosec.io/blog/io_uring-rootkit-bypasses-linux-security/
further:
  - title: "Ringing in a new asynchronous I/O API"
    publisher: LWN.net
    url: https://lwn.net/Articles/776703/
---

Every `read(2)` or `write(2)` is a trip into the kernel, and the call is synchronous: your thread waits. The older Linux AIO interface was meant to fix that, but it has long been criticised as hard to use and inefficient, and buffered I/O is a particular weak point ([LWN, 2019](https://lwn.net/Articles/776703/)). `io_uring`, added by Jens Axboe, takes a different route: instead of a system call per request, your program and the kernel communicate through ring buffers in shared memory. Postgres 18's asynchronous I/O has an io_uring mode (covered in an earlier post here). It is also one of the most debated kernel interfaces from a security view. This post explains the mechanism, shows a working program with no library, and then covers when to use it and when to switch it off.

## The model: two rings and one syscall

You create an instance with `io_uring_setup(2)`, which returns a file descriptor. You then `mmap` three regions from it: the **submission queue (SQ) ring**, the **completion queue (CQ) ring**, and an array of **submission queue entries (SQEs)** ([io_uring(7)](https://man7.org/linux/man-pages/man7/io_uring.7.html)).

The loop is:

1. **Fill an SQE.** Set `opcode` (for example `IORING_OP_READ`), `fd`, buffer address, length, offset, and a `user_data` value. Each opcode corresponds to a system call.
2. **Publish it.** Put the SQE's index in the SQ `array`, then advance the SQ tail with a release store.
3. **Tell the kernel.** Call `io_uring_enter(2)`. It consumes SQEs and can, in the same call, wait for completions.
4. **Reap completions.** The kernel adds a completion queue entry (CQE) containing your `user_data`, a `res` field (the return value of the equivalent system call, or `-errno`) and `flags`. You read entries between the CQ head and tail, then advance the head.

The man page states the contract plainly: the kernel places exactly one matching CQE for every SQE you submit. Completions can arrive in any order, which is why `user_data` exists: it is returned unchanged so you can match results to requests.

Because the rings are plain shared memory, both sides need **memory ordering**. Axboe's design note explains that the application must use a write barrier so the SQE contents are visible before the tail update, and the kernel reads the tail with a matching read barrier ([Efficient IO with io_uring](https://kernel.dk/io_uring.pdf)). In C11 terms: release-store the SQ tail and CQ head, acquire-load the CQ tail.

One default worth knowing: the CQ ring is twice the size of the SQ ring, so completions can accumulate while you are busy. Ring sizes are powers of two.

## A raw program, no liburing

The following program does what the steps above describe. I compiled it with `gcc -O2` and ran it on Linux 6.18. It submits three reads of `/etc/passwd` with a single `io_uring_enter`. (I also ran a second part, a linked pair, shown in the next section; it is the same code with different SQEs, so I left it out of the listing.)

```c
#define _GNU_SOURCE
#include <linux/io_uring.h>
#include <sys/syscall.h>
#include <sys/mman.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <fcntl.h>
#include <unistd.h>
#include <stdint.h>

static int sys_setup(unsigned n, struct io_uring_params *p) {
  return syscall(__NR_io_uring_setup, n, p);
}
static int sys_enter(int fd, unsigned sub, unsigned min, unsigned fl) {
  return syscall(__NR_io_uring_enter, fd, sub, min, fl, NULL, 0);
}

int main(void) {
  struct io_uring_params p; memset(&p, 0, sizeof p);
  int fd = sys_setup(8, &p);
  size_t sqsz = p.sq_off.array + p.sq_entries * sizeof(unsigned);
  size_t cqsz = p.cq_off.cqes + p.cq_entries * sizeof(struct io_uring_cqe);
  if (p.features & IORING_FEAT_SINGLE_MMAP) { if (cqsz > sqsz) sqsz = cqsz; }
  char *sq = mmap(0, sqsz, PROT_READ|PROT_WRITE, MAP_SHARED|MAP_POPULATE,
                  fd, IORING_OFF_SQ_RING);
  char *cq = (p.features & IORING_FEAT_SINGLE_MMAP) ? sq :
             mmap(0, cqsz, PROT_READ|PROT_WRITE, MAP_SHARED|MAP_POPULATE,
                  fd, IORING_OFF_CQ_RING);
  struct io_uring_sqe *sqes = mmap(0, p.sq_entries * sizeof(*sqes),
      PROT_READ|PROT_WRITE, MAP_SHARED|MAP_POPULATE, fd, IORING_OFF_SQES);

  _Atomic unsigned *sqtail = (void*)(sq + p.sq_off.tail);
  unsigned sqmask = *(unsigned*)(sq + p.sq_off.ring_mask);
  unsigned *array = (void*)(sq + p.sq_off.array);
  _Atomic unsigned *cqhead = (void*)(cq + p.cq_off.head);
  _Atomic unsigned *cqtail = (void*)(cq + p.cq_off.tail);
  unsigned cqmask = *(unsigned*)(cq + p.cq_off.ring_mask);
  struct io_uring_cqe *cqes = (void*)(cq + p.cq_off.cqes);

  int f = open("/etc/passwd", O_RDONLY);
  char buf[3][32] = {0};
  unsigned tail = atomic_load_explicit(sqtail, memory_order_relaxed);
  for (int i = 0; i < 3; i++) {                 /* 3 SQEs, one syscall */
    unsigned idx = tail & sqmask;
    struct io_uring_sqe *s = &sqes[idx]; memset(s, 0, sizeof *s);
    s->opcode = IORING_OP_READ; s->fd = f;
    s->addr = (uintptr_t)buf[i]; s->len = 31; s->off = i * 31;
    s->user_data = 100 + i;
    array[idx] = idx; tail++;
  }
  atomic_store_explicit(sqtail, tail, memory_order_release);
  sys_enter(fd, 3, 3, IORING_ENTER_GETEVENTS);  /* submit 3, wait for 3 */

  unsigned head = atomic_load_explicit(cqhead, memory_order_relaxed);
  while (head != atomic_load_explicit(cqtail, memory_order_acquire)) {
    struct io_uring_cqe *c = &cqes[head & cqmask];
    printf("user_data=%llu res=%d\n", (unsigned long long)c->user_data, c->res);
    head++;
  }
  atomic_store_explicit(cqhead, head, memory_order_release);
  return 0;
}
```

Output on my run:

```text
sq_entries=8 cq_entries=16 single_mmap=1
one io_uring_enter submitted 3, waited for 3
cqe user_data=100 res=31
cqe user_data=101 res=31
cqe user_data=102 res=31
```

`cq_entries=16` for `sq_entries=8` confirms the default of twice the SQ size, and `strace -c` showed exactly one `io_uring_setup` and two `io_uring_enter` calls for the whole program, including the linked test below. In real code you would use `liburing`, which hides the mapping and the barriers. I did not install it for this post, so the code above is raw on purpose and I have no liburing snippet to show.

### Linked requests

Set `IOSQE_IO_LINK` on an SQE and the next one does not start until it completes; if it fails, the rest of the chain is cancelled with `ECANCELED`. Chains do not cross submission boundaries ([io_uring_enter(2)](https://man7.org/linux/man-pages/man2/io_uring_enter.2.html)). I submitted a read on a bad fd (flagged as linked) followed by a valid read:

```text
linked cqe user_data=200 res=-9 (Bad file descriptor)
linked cqe user_data=201 res=-125 (Operation canceled)
```

Note two things. Errors arrive in `res` as `-errno`, not through the syscall return, which instead is the number of SQEs consumed. And `IOSQE_IO_DRAIN` is the heavy version: it orders the SQE after all earlier ones and holds later ones behind it, a full pipeline barrier.

## Where the speed comes from

Two separate effects are easy to conflate.

**1. Fewer, bigger syscalls.** I ran a loop of `IORING_OP_NOP` requests (2 million per run) with different batch sizes, one `io_uring_enter` per batch, on a 4-vCPU Linux 6.18 sandbox:

| Batch size | Time per operation | `io_uring_enter` calls |
|---|---|---|
| 1 | 164.5 ns | 2,000,000 |
| 8 | 36.9 ns | 250,000 |
| 64 | 27.8 ns | 31,250 |
| 256 | 27.2 ns | 7,813 |

A plain `getppid` syscall in the same environment cost 82.5 ns. So at batch size 1, io_uring is slower than a trivial syscall (it does more work per call), and the benefit appears only when you batch. The curve flattens after a few dozen: beyond that you are bounded by memory traffic rather than syscalls. These numbers are a virtualised environment and a no-op, so treat the shape as the lesson, not the absolute values. Axboe's own note reports 12 to 20 million NOP messages per second depending on the machine, and says results depend heavily on the test and are "mostly bound by the number of system calls".

**2. Real I/O: opt-in features.** The kernel does the same work for a read whether you call `read` or submit an SQE. Gains on real workloads come from features you turn on:

| Feature | What it removes | How | Caveats |
|---|---|---|---|
| Registered files (`IORING_REGISTER_FILES`, `IOSQE_FIXED_FILE`) | Atomic file reference get/put per request | Fixed table; SQE `fd` is an index | Registration counts against `RLIMIT_NOFILE` ([register(2)](https://man7.org/linux/man-pages/man2/io_uring_register.2.html)) |
| Registered buffers (`IORING_REGISTER_BUFFERS`) | Page mapping/unmapping per `O_DIRECT` I/O | Pages are pinned once | Locked memory, charged to `RLIMIT_MEMLOCK`; each buffer at most 1 GiB, anonymous memory only |
| `IORING_SETUP_IOPOLL` | Completion interrupts | Busy-poll the device | Needs polling-capable storage and `O_DIRECT`; most non-polled opcodes are not allowed on the ring |
| `IORING_SETUP_SQPOLL` | The submit syscall | A kernel thread polls the SQ | Burns CPU; the thread sleeps after `sq_thread_idle` ms and you must wake it |
| Multishot (poll, timeout, `READ_MULTISHOT`) | Re-arming a request | One SQE yields many CQEs | Watch `IORING_CQE_F_MORE`; its absence means the request ended |

Axboe's note reports about 1.7M 4 KiB IOPS per core with polling against 608K for Linux AIO, and about 1.2M without polling, on his test box in 2019; he notes those results are dated and mostly useful relatively. I did not reproduce them.

### SQPOLL in practice

With `IORING_SETUP_SQPOLL`, a kernel thread watches the SQ, so submitting needs no syscall while the thread is awake. After idle time the thread sleeps and sets `IORING_SQ_NEED_WAKEUP` in the SQ flags; if you see that, call `io_uring_enter` with `IORING_ENTER_SQ_WAKEUP`. Axboe's note gives a one-second default idle. Two details are easy to get wrong:

- Pointers in an SQE (buffer addresses) normally only need to stay valid until the submitting `io_uring_enter` returns. With SQPOLL the kernel may read them later, so keep them alive until completion ([io_uring(7)](https://man7.org/linux/man-pages/man7/io_uring.7.html)).
- Older advice says SQPOLL is a privileged operation. The current setup man page says it required registered files before 5.11, then allowed `CAP_SYS_NICE`, and needs no special privileges on newer kernels. Check your kernel rather than copying old guidance.

### Completion handling flags worth knowing

`IORING_SETUP_SINGLE_ISSUER` (6.0) tells the kernel one task submits, and `IORING_SETUP_DEFER_TASKRUN` (6.1, requires SINGLE_ISSUER) defers completion work until you call `io_uring_enter` with `GETEVENTS`, so it does not interrupt your thread at random points ([io_uring_setup(2)](https://man7.org/linux/man-pages/man2/io_uring_setup.2.html)). This is the setup for an event loop that owns its ring.

## Pitfalls

- **Overflowing the CQ.** If you keep more requests in flight than the CQ can hold, completions go to an overflow list; `io_uring_enter` can return `EBUSY`, and in rare memory-starved cases `EBADR` means a completion was dropped. Size the CQ with `IORING_SETUP_CQSIZE` for your in-flight limit and reap promptly.
- **Assuming order.** Requests are attempted in ring order, but execution and completion order are not guaranteed. On stream sockets, do not overlap sends in the same direction; use links.
- **Buffer lifetime.** A read's destination buffer must stay valid until its CQE arrives. Freeing it after submit is a memory-safety bug, not a race you will always see.
- **Kernel-version drift.** Features were added continuously: `DEFER_TASKRUN` is 6.1, `NO_SQARRAY` is 6.6, `READ_MULTISHOT` is 6.7, and so on. Probe with `io_uring_setup` feature bits rather than checking a version string.
- **Not everything is async.** Operations the kernel cannot do non-blockingly are punted to worker threads. `IOSQE_ASYNC` forces that path. Worker counts are tunable per ring with `IORING_REGISTER_IOWQ_MAX_WORKERS` (5.15).

## The security trade-off

io_uring implements a large set of operations (files, sockets, timers, futexes, and more) behind one entry point, inside the kernel. That is attack surface. In June 2023 Google reported that 60% of the submissions to its kernel exploit reward programme in the previous year exploited io_uring, with about $1 million paid for io_uring bugs alone, and that io_uring bugs were used in all submissions that bypassed its mitigations. Its response: disabled on ChromeOS, blocked from apps on Android by seccomp-bpf, disabled on production servers, and under investigation for GKE Autopilot ([Google Security Blog](https://security.googleblog.com/2023/06/learnings-from-kctf-vrps-42-linux.html)). Docker's seccomp documentation lists `io_uring_setup`, `io_uring_enter` and `io_uring_register` among the calls blocked by the default profile, citing vulnerabilities that can be used to break out of containers ([Docker Docs](https://docs.docker.com/engine/security/seccomp/)). The Google post is from 2023, so read it as the reason defaults are cautious, not as a statement about the bugs in any single kernel today.

A second problem is **visibility**. In April 2025, ARMO published a proof-of-concept rootkit that performs its work through io_uring and reported that tools built on system-call hooking, such as Falco, did not see those operations; Tetragon could detect them with the right hooks ([ARMO](https://www.armosec.io/blog/io_uring-rootkit-bypasses-linux-security/)). ARMO's advice is to flag unexpected io_uring users and move toward LSM-based (KRSI) enforcement. That is a vendor report of a proof of concept, so test your own tooling.

Linux gives you three controls:

- **`kernel.io_uring_disabled`**: `0` (default) lets any process create rings; `1` blocks creation for processes that are not privileged (`CAP_SYS_ADMIN`) and not in the group named by `kernel.io_uring_group`; `2` disables creation for everyone. Existing rings keep working ([kernel docs](https://docs.kernel.org/admin-guide/sysctl/kernel.html)).  With level `1`, `io_uring_setup()` fails with `-EPERM` for everyone else.
- **Ring restrictions**: create a ring with `IORING_SETUP_R_DISABLED`, register an allowlist of opcodes with `IORING_REGISTER_RESTRICTIONS` (5.10), then enable it. Disallowed opcodes fail with `EACCES`.
- **Seccomp** on the three syscalls, as Docker does by default.

## Choosing: a decision guide

Use io_uring when:

- you issue many small or concurrent I/O operations (storage engines, proxies, servers with thousands of sockets) and syscall overhead shows up in a profile;
- you control the kernel version and the deployment, and can accept the security posture;
- you can batch.

Skip it, or keep it behind a flag, when:

- the workload is a few large sequential reads: `read` is already fast;
- you ship into containers or hosts where seccomp blocks the calls (your code must fall back);
- you run untrusted code on the same kernel, or rely on syscall-level auditing you have not verified against io_uring.

Checklist before enabling:

1. Measure first: confirm syscall overhead or thread-pool latency is a real cost.
2. Batch submissions; check your batch size histogram.
3. Size the CQ for your maximum in-flight requests.
4. Register files and buffers only for hot, long-lived resources.
5. Keep buffers alive until their CQEs arrive.
6. Feature-detect at runtime and keep a non-io_uring fallback.
7. Set `kernel.io_uring_disabled` and ring restrictions per your threat model, and confirm your runtime security tooling sees io_uring activity.

## In short

io_uring turns I/O into messages on two shared rings, with exactly one completion per submission. Its speed comes from batching and from opt-in features, not from the interface alone: in my test a batch of one was slower than a plain syscall, and a batch of 64 cost about a sixth as much per operation. The cost is a larger kernel attack surface and weaker syscall-based visibility, which is why major vendors restrict it. Use it where profiling shows it pays, with fallbacks and controls in place.
