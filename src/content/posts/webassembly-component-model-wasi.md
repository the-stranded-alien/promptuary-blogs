---
title: "The WebAssembly Component Model and WASI: typed, sandboxed plugins in any language"
dek: "Core WebAssembly modules can only pass numbers to each other, which made Wasm outside the browser awkward. The Component Model adds typed interfaces in WIT, a canonical ABI and shared-nothing isolation, and WASI builds a capability-based system interface on top. This post explains how components, worlds and capabilities fit together, and where they're a better fit than containers or native plugins."
date: 2026-08-24
topic: engineering
tags: [webassembly, wasi, plugins, sandboxing, component-model]
takeaways:
  - "Core Wasm functions only take and return integers and floats, so strings and structs need hand-rolled memory conventions; components wrap modules with typed imports and exports described in WIT and lowered by a Canonical ABI."
  - "Components are shared-nothing: they can't export memory, so they interact only through typed calls, which keeps sandboxing strong and lets Rust, Go, Python or JS components compose. A world lists exactly what a component imports and exports."
  - "WASI is capability-based: a component starts with no access to the outside world, and each capability (files, network, clocks) is an explicit import the host chooses to grant. WASI 0.2 set the component foundation, and 0.3 (June 2026) adds native async."
sources:
  - title: "Why the Component Model?"
    publisher: Bytecode Alliance, Component Model documentation
    url: https://component-model.bytecodealliance.org/design/why-component-model.html
  - title: "An Overview of WIT"
    publisher: Bytecode Alliance, Component Model documentation
    url: https://component-model.bytecodealliance.org/design/wit.html
  - title: "WASI: Introduction, Releases and Security"
    publisher: WASI.dev
    url: https://wasi.dev/
further:
  - title: "WASI roadmap"
    publisher: WASI.dev
    url: https://wasi.dev/roadmap
  - title: "WASI security model"
    publisher: WASI.dev
    url: https://wasi.dev/security
---

WebAssembly gives you a compact, fast, sandboxed instruction format that many languages compile to. In the browser that's been enough. Outside it (plugins, serverless functions, database user-defined functions, proxy filters) a plain Wasm module runs into an awkward limit: **it can barely talk to anything**.

The **Component Model** and **WASI** are the standards that fix this. Together they let you ship a sandboxed piece of code, written in almost any language, with a typed interface and exactly the permissions you grant it.

## The problem with core modules

A core WebAssembly module's functions can only take and return **integers and floats** (`i32`, `i64`, `f32`, `f64`). Anything richer, like a string, a list of records or an error, has to be encoded as numbers, usually as a pointer and length into the module's **linear memory**, with both sides agreeing on layout by convention. The type system can't check that convention, and every language pair needs its own glue.

## Components: typed interfaces around modules

A **component** is a binary format that wraps core modules and restricts them to communicating through **typed imports and exports**. Two pieces make that work:

- **WIT (Wasm Interface Type)**, an interface definition language that describes **contracts, not behavior**.
- The **Canonical ABI**, which defines exactly how WIT types are laid out in bits when they cross the boundary, so tooling (not you) generates the glue.

WIT has the types you'd expect from a modern IDL: `string`, `list<T>`, `option<T>`, `result<T, E>`, tuples, **records**, **variants**, **enums**, **flags**, and **resources** (handles to host- or component-owned objects with methods). Recent versions add `stream<T>` and `future<T>` for async.

```wit
package acme:images@1.0.0;

interface thumbnail {
    record options { max-width: u32, max-height: u32, quality: u8 }
    variant error { unsupported-format(string), too-large, internal(string) }

    make: func(image: list<u8>, opts: options) -> result<list<u8>, error>;
}

world thumbnailer {
    import wasi:logging/logging@0.1.0;    // illustrative import
    export thumbnail;
}
```

A **world** is a component's complete contract: what it **exports** (provides) and what it **imports** (needs). Interfaces group related types and functions, and packages group interfaces and worlds under a versioned ID.

## Shared-nothing by design

A component **can't export its memory**, so components can't reach into each other's memory. Everything crosses the boundary as typed values through the Canonical ABI. That has two consequences:

- **Isolation is strong.** A bug or compromise in one component can't corrupt another's memory.
- **Mixed memory models interoperate.** A garbage-collected language and a linear-memory language can call each other, because neither sees the other's representation.

Because components only depend on WIT interfaces, a component in **Go** can call one written in **Rust** or **C** without knowing what it was written in. Components can be **composed**: one component's exports satisfy another's imports, producing a larger component. Since every interaction is an explicit import or export, you can **statically inspect** the graph, for example to confirm that a component handling personal data has no network import.

## WASI: a system interface built on capabilities

Components need a way to do I/O. **WASI** (the WebAssembly System Interface) is a set of standard WIT interfaces for files, clocks, randomness, sockets, HTTP, CLI environments and more, defined by the WASI subgroup of the W3C WebAssembly Community Group.

Its security model is the most important part. In WASI's own words, code has **no ambient authority**: a component starts with no access to the outside world and can only do what the host explicitly grants. Compare a normal process, which inherits everything its user can reach (all their files, the network, environment variables) unless you add sandboxing on top.

- In **WASI 0.1**, modules received preopened file descriptors and could only operate on those.
- In **WASI 0.2** and later, each capability (filesystem, network, environment, clocks, randomness) is a **separate import in the component's world**. The host instantiates the component with only the imports it grants. The capability surface is **visible in the binary**, so you can check it before running anything.

### Versions

- **WASI 0.1** (Preview 1): the POSIX-flavored module API, still widely supported by runtimes.
- **WASI 0.2** (released end of January 2024): the Component Model foundation, with WIT interfaces, composability and cross-language interop.
- **WASI 0.3** (shipped June 11, 2026): native **async** in the Component Model (`async func`, `stream<T>`, `future<T>`), with WASI interfaces refactored around it. Runtime and toolchain support is rolling out, and many toolchains still target 0.2, so check yours.

## Where components fit

| Need | Why components help |
|---|---|
| **Plugin systems** (editors, databases, proxies, SaaS extensions) | Run untrusted third-party code in-process with a typed API and no ambient access. Plugin authors pick their language |
| **Multi-language SDKs** | Implement the core once and call it from many languages through WIT, instead of maintaining parallel ports |
| **Serverless and edge functions** | Small binaries, fast start-up, and explicit capabilities per function |
| **Policy and data processing** | User-defined functions that provably can't make network calls |

And where they don't (yet):

- **Heavy native dependencies or GPU work** usually aren't available inside the sandbox.
- **Toolchain maturity varies by language.** WASI.dev keeps a per-language support page. Check it before committing to a stack.
- **Containers are still the right unit** for whole services with their own OS-level dependencies. Components are finer-grained: a function or library, not a machine.

## A mental model

- **Core module:** compiled code plus linear memory, speaking only numbers.
- **Component:** modules wrapped with a typed WIT contract, sharing nothing.
- **World:** the component's complete list of imports and exports, which is also its permission manifest.
- **WASI:** the standard set of system interfaces a host may choose to supply.
- **Host:** the runtime embedding (Wasmtime, jco and others) that decides which imports to satisfy.

## In short

Core Wasm modules can only exchange numbers. The Component Model wraps them in typed, shared-nothing components with WIT contracts and a Canonical ABI, so components in different languages can call and compose with each other safely. WASI adds system interfaces with capability-based security: nothing is accessible unless the host grants that import, and the grants are visible in the binary. WASI 0.2 laid the foundation, and 0.3 adds native async. Components shine for plugins, multi-language libraries and sandboxed functions, and complement containers rather than replace them.
