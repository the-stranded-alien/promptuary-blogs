---
title: "eBPF explained: safe kernel programs for observability, networking and runtime security"
dek: "eBPF lets you run small, verified programs inside the Linux kernel, attached to system calls, network events or any function, without writing a kernel module. It's why modern tracing, Kubernetes networking and runtime security tools can see everything with little overhead. This post explains how it works, what the verifier guarantees, and where it fits in your stack."
date: 2026-06-15
topic: cloud
tags: [ebpf, linux, observability, kubernetes, security]
takeaways:
  - "eBPF programs are event-driven: they attach to hooks (syscalls, tracepoints, kprobes and uprobes, network events), keep state in maps, and call a stable set of kernel helpers."
  - "Before loading, the verifier proves a program terminates, initializes what it reads and stays in bounds; a JIT then runs it at near-native speed. The verifier checks safety, not intent."
  - "In practice you use eBPF through tools: bpftrace for ad-hoc tracing, Cilium and Hubble for Kubernetes networking and flow visibility, and runtime security agents that watch process and file activity."
sources:
  - title: "What is eBPF?"
    publisher: ebpf.io
    url: https://ebpf.io/what-is-ebpf/
  - title: "eBPF verifier"
    publisher: Linux kernel documentation
    url: https://docs.kernel.org/bpf/verifier.html
  - title: "Introduction to Cilium & Hubble"
    publisher: Cilium documentation
    url: https://docs.cilium.io/en/stable/overview/intro/
further:
  - title: "The bpftrace one-liner tutorial"
    publisher: bpftrace
    url: https://bpftrace.org/tutorial-one-liners
---

The kernel sees everything: every file opened, every packet, every process started, every slow disk request. Historically, getting at that information meant either coarse tools (`/proc`, `strace`, `tcpdump`) with real overhead, or kernel modules: powerful, but one bug away from crashing the machine. **eBPF** is the third option, and it changed how observability, networking and security tools are built on Linux.

## What eBPF is

eBPF runs **sandboxed programs inside the Linux kernel**, adding or changing kernel behaviour at runtime **without editing kernel source or loading kernel modules**. (The name once stood for "extended Berkeley Packet Filter". It now stands for nothing in particular.)

The model has four parts:

- **Hooks.** Programs are event-driven and run when a hook fires: system calls, function entry and exit, kernel **tracepoints**, network events. **Kprobes** and **uprobes** attach to almost any kernel or user-space function when no predefined hook fits.
- **Maps.** Programs keep state, and share it with user space, in maps: hash tables, arrays, LRU maps, ring buffers, stack traces and more. A typical tool aggregates in a map in the kernel and reads summaries from user space, instead of copying every event out.
- **Helpers.** Programs can't call arbitrary kernel functions. They call a stable set of **helper functions** (map access, time, random numbers, process and cgroup context, packet manipulation), which keeps them portable across kernel versions.
- **Loading.** User space loads programs with the `bpf()` system call, usually through a library or a tool.

## The verifier: why it's safe

Before a program is attached, the kernel's **verifier** checks it. Per ebpf.io, it ensures that:

- the loading process has the required privileges,
- the program can't crash or harm the system,
- it always **runs to completion**, so loops need a provable exit,
- it never uses **uninitialized** variables or reads memory **out of bounds**,
- it stays within size and complexity limits.

The kernel docs describe how: first a control-flow check of the program's graph, then a **simulation of every possible path**, tracking the type of every register and stack slot. In secure mode, pointer arithmetic is rejected outright so kernel addresses can't leak to unprivileged users.

Once verified, a **JIT compiler** turns the bytecode into machine code, so programs run about as fast as native kernel code.

One important caveat, also from ebpf.io: **the verifier checks safety, not intent.** A verified program won't crash the kernel, but it can still observe sensitive data. Loading eBPF programs is a privileged operation, and should stay that way.

## Observability: seeing without instrumenting

eBPF lets you answer questions about a running system **without changing or restarting the application**. **bpftrace** makes this an interactive one-liner. From its tutorial, tracing every file open as it happens:

```bash
bpftrace -e 'tracepoint:syscalls:sys_enter_openat { printf("%s %s\n", comm, str(args.filename)); }'
```

and counting system calls by process, aggregated in a map in the kernel and printed on Ctrl-C:

```bash
bpftrace -e 'tracepoint:raw_syscalls:sys_enter { @[comm] = count(); }'
```

The same building blocks power continuous profilers (sampling stacks across every process), latency histograms for disk and network I/O, and auto-instrumentation that observes HTTP or gRPC traffic at the socket level for services you can't modify.

## Networking: Kubernetes without iptables sprawl

Networking is where eBPF started, and it's now the basis of several Kubernetes networking layers. **Cilium** describes itself as software for "transparently securing the network connectivity between application services", built on eBPF. Notable capabilities:

- **kube-proxy replacement:** service load balancing rewrites connections at the socket level, avoiding per-packet NAT through long iptables chains.
- **Identity-based policy:** workloads with the same labels share a security identity that travels with their traffic, so policies don't depend on ever-changing pod IPs, and can go up to L7 (HTTP methods and paths).
- **Hubble:** flow-level observability, showing which services talk to which, dropped connections, and HTTP error rates.

## Runtime security

Because eBPF sees process execution, file access and network connections as they happen, it's a natural fit for **runtime security**: detecting a shell spawned in a container that shouldn't have one, a process reading credential files, or an unexpected outbound connection. Some tools can also **enforce**, blocking the action rather than only reporting it.

## Practical notes

- **Kernel version matters.** eBPF features have arrived steadily over many kernel releases. Check your distribution's kernel against your tools' requirements, especially on older long-term-support releases.
- **Privileges.** eBPF tools generally run as privileged agents (DaemonSets in Kubernetes). Treat them as part of your trusted computing base: pin versions, review what they collect, and restrict who can deploy them.
- **Overhead is low, not zero.** Probes on very hot paths (every syscall on a busy host) cost CPU. Aggregate in the kernel and sample where you can.
- **Start with tools, not raw programs.** Writing eBPF directly is rewarding but specialized. bpftrace, profilers, Cilium and established security agents cover most needs.

## In short

eBPF runs small, verified programs in the Linux kernel, attached to syscalls, tracepoints, probes and network events, with maps for state and helpers for kernel access. The verifier guarantees termination and memory safety, and a JIT makes them fast, but it doesn't judge intent, so loading them remains privileged. It powers low-overhead tracing (bpftrace, profilers), Kubernetes networking and flow visibility (Cilium, Hubble), and runtime security monitoring, all without modifying the applications being watched.
