---
title: "Sandboxing coding agents: filesystem and network boundaries instead of permission prompts"
dek: "Asking a human to approve every command makes coding agents slow and makes approvals meaningless. A sandbox with a writable project folder and an allowlisted network proxy lets an agent work freely while capping the damage a bad command or a prompt injection can do. Here's how to design one."
date: 2026-01-03
topic: security
tags: [agents, sandboxing, security, linux, prompt-injection]
takeaways:
  - "Permission prompts don't scale: frequent approvals cause approval fatigue, so the safety they promise fades exactly when the agent is busiest."
  - "You need both boundaries: filesystem isolation stops an agent from touching what it shouldn't, network isolation stops it from sending what it read anywhere."
  - "Keep credentials outside the sandbox and let a proxy add them to approved operations, so even a fully hijacked agent never holds a token."
sources:
  - title: "Beyond permission prompts: making Claude Code more secure and autonomous"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/claude-code-sandboxing
  - title: "bubblewrap"
    publisher: containers on GitHub
    url: https://github.com/containers/bubblewrap
  - title: "LLM06:2025 Excessive Agency"
    publisher: OWASP GenAI Security Project
    url: https://genai.owasp.org/llmrisk/llm062025-excessive-agency/
---

A coding agent runs shell commands: it installs packages, runs tests, edits files and calls `git`. Each of those can go wrong in two ways. The agent can make an honest mistake (`rm -rf` in the wrong folder), or it can be **steered** by text it read: a README, an issue comment or a dependency's install script containing instructions aimed at the agent. Prompt injection turns any text the agent reads into potential commands.

The first defence most tools reached for was the **permission prompt**: ask the human before every command. It doesn't hold up. Anthropic's engineering team describes the problem as approval fatigue. After the 30th prompt in a session, people stop reading and click approve, so the safeguard fails exactly when the agent is busiest.

The alternative is a **sandbox**: decide up front where the agent may write and what it may reach, enforce that in the operating system, and let the agent work freely inside. Anthropic reported that sandboxing reduced permission prompts by 84% in internal use of Claude Code.

## The two boundaries

A useful agent sandbox has exactly two walls, and it needs both.

**Filesystem isolation** limits where the agent can *write* (and, for secrets, read):

- Read-write: the project directory, plus a scratch or temp directory.
- Read-only: system libraries and toolchains.
- Hidden: `~/.ssh`, `~/.aws`, cloud credential files, browser profiles, other projects and shell history.

**Network isolation** limits what the agent can *reach*:

- Allowed: the package registries and APIs the task needs (`registry.npmjs.org`, `pypi.org`, your Git host).
- Blocked by default: everything else, with new domains requiring explicit approval.

Why both? Anthropic's write-up puts it simply. Without network isolation, a compromised agent could send out sensitive files like SSH keys. Without filesystem isolation, it could escape the sandbox and reach the network anyway, for example by editing a shell profile or a tool config that later runs outside the sandbox. Each wall covers the other's gap.

The two together also address the **lethal trifecta**: private data, untrusted content and an exfiltration channel. A prompt-injected agent that can read secrets and talk to any server is a data breach waiting to happen. Remove the secrets from its filesystem view and the open network from its reach, and the injection has nothing to steal and nowhere to send it.

## How it's built

You don't need a VM for a local sandbox. Modern operating systems provide the primitives:

- **Linux: namespaces, usually via bubblewrap.** bubblewrap is the unprivileged sandboxing tool behind Flatpak. It uses user namespaces to build a fresh mount namespace in which only what you bind-mount exists, read-only or read-write, and a network namespace containing only a loopback interface.
- **macOS: Seatbelt sandbox profiles**, which restrict file and network access per process.

Claude Code's sandbox runtime uses exactly these two, and it is open source. Network traffic goes through a **proxy running outside the sandbox**. The sandboxed process can only reach the proxy, and the proxy enforces the domain allowlist and asks the user about new domains.

The bubblewrap README makes an important point: it "is not a complete, ready-made sandbox with a specific security policy". It's a building block, and the protection comes entirely from the arguments you give it. A sketch of the shape:

```bash
bwrap \
  --ro-bind /usr /usr --symlink usr/lib /lib --symlink usr/bin /bin \
  --proc /proc --dev /dev --tmpfs /tmp \
  --bind "$PROJECT" "$PROJECT" \
  --unshare-all --share-net \
  --new-session --die-with-parent \
  --setenv HTTPS_PROXY http://127.0.0.1:3128 \
  -- bash -c "$AGENT_COMMAND"
```

Here `$PROJECT` is the only writable real directory, and `--unshare-all --share-net` creates new namespaces but re-shares the network so the agent can reach the proxy. A real policy needs more care. In this sketch, the network is still shared with the host, and only the proxy setting steers traffic. A strict design gives the sandbox its own network namespace and a socket to the proxy, so there's no direct route out at all. Anything you mount inside, such as a D-Bus or Docker socket, can be an escape route. Treat every mount as a decision.

## Keep credentials out of the sandbox

The strongest design has no secrets inside at all. Anthropic describes this for Claude Code on the web:

- The agent runs in an isolated cloud sandbox.
- Git credentials and signing keys stay **outside**.
- A proxy receives the agent's git operations, checks them against policy (for example, pushes only to the configured branch), and only then attaches the real authentication token.

The same pattern works for any API. The agent gets a scoped placeholder, and a proxy outside the sandbox swaps in the real credential for requests that pass policy. Even a fully hijacked agent can't leak a token it never had.

## What a sandbox doesn't do

- **It doesn't make actions correct.** An agent can still delete files inside the project or push a bad commit to an allowed branch. Version control and review remain the safety net.
- **Allowed domains can still leak data.** If the agent can reach a code host or a paste-friendly API, an injection can try to use it. Keep the allowlist minimal and per-task.
- **It doesn't replace least privilege.** OWASP's "Excessive Agency" risk names three root causes: excessive functionality, excessive permissions and excessive autonomy. A sandbox limits the blast radius, but you should still give agents only the tools and scopes the task needs, and enforce authorization in downstream systems, not in the model's judgement.
- **It's not a container you trust forever.** Kernel and sandbox escapes exist. For untrusted workloads at scale, add stronger isolation such as gVisor, Firecracker microVMs or separate machines.

## A practical policy

1. Writable: the working tree and `/tmp`. Everything else read-only or hidden.
2. Hidden: credential directories, other repositories, home-directory dotfiles.
3. Network: deny by default. Allow registries and the Git host through a proxy that logs every connection.
4. Secrets: injected by the proxy, never mounted.
5. Human approval: reserved for actions that cross the boundary (a new domain, a push to a protected branch, a production deploy), so prompts are rare and therefore read.

## In short

Permission prompts ask a tired human to be the security boundary. A sandbox makes the operating system the boundary: a writable project, a hidden home directory, a network that only reaches an allowlisting proxy, and credentials that live outside. Inside those walls the agent can work at full speed. Prompt injection and honest mistakes can only do bounded damage, and the few prompts that remain are worth reading.
