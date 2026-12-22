---
title: "Hardening container images and pods: minimal bases, non-root users, build secrets and the Restricted profile"
dek: "A typical container image ships a full Linux userland, runs as root and has every capability the runtime allows, none of which the application needs. Each extra package is a CVE to triage and a tool for an attacker. This guide covers building small images, keeping secrets out of layers, and running pods under Kubernetes' Restricted security standard."
date: 2026-06-01
topic: security
tags: [containers, docker, kubernetes, security, supply-chain]
takeaways:
  - "Build with multi-stage Dockerfiles onto a minimal or distroless base pinned by digest; images without shells or package managers improve scanner signal and leave attackers fewer tools."
  - "Never pass secrets with ARG or ENV (they persist in the image); use BuildKit secret mounts, and run as a non-root USER."
  - "Enforce Kubernetes' Restricted pod security standard: runAsNonRoot, allowPrivilegeEscalation false, drop ALL capabilities (only NET_BIND_SERVICE may be added back), and an explicit RuntimeDefault seccomp profile."
sources:
  - title: "Building best practices"
    publisher: Docker documentation
    url: https://docs.docker.com/build/building/best-practices/
  - title: "Build secrets"
    publisher: Docker documentation
    url: https://docs.docker.com/build/building/secrets/
  - title: "Pod Security Standards"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/concepts/security/pod-security-standards/
further:
  - title: "Distroless container images"
    publisher: GoogleContainerTools on GitHub
    url: https://github.com/GoogleContainerTools/distroless
---

Run a vulnerability scanner on a typical production image and you'll often get hundreds of findings, most in packages the application never touches: a shell, a package manager, compilers, network tools, libraries pulled in by a convenience install. Each one is noise for whoever triages the report, and a tool waiting for an attacker who gets code execution in the container. Hardening is mostly about **removing** things: from the image, from the user's privileges and from the kernel's attack surface.

## 1. Build small: multi-stage and minimal bases

Docker's best-practices guide puts it directly: use **multi-stage builds** to "reduce the size of your final image", choose a **minimal base image** that meets your needs, and don't install packages "just because they might be nice to have."

```dockerfile
# syntax=docker/dockerfile:1
FROM golang:1.24 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -o /out/api ./cmd/api

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/api /api
USER nonroot:nonroot
ENTRYPOINT ["/api"]
```

The build stage has compilers and tools. The final stage has only the binary.

**Distroless** images take this furthest. They contain the application and its runtime dependencies, and "do not contain package managers, shells or any other programs you would expect to find in a standard Linux distribution." The project's stated benefit is better **scanner signal-to-noise**: findings refer to software you actually run. An attacker who gets in finds no shell, no `curl` and no package manager to install one. For debugging, distroless publishes `:debug` variants with a busybox shell. Use them temporarily, never in production.

Other minimal options (Alpine, slim Debian variants, vendor-hardened bases) trade some size for convenience. The principle is the same: nothing the application doesn't need.

**Pin and rebuild.** Pin the base image **by digest** for reproducible builds, as Docker recommends, and **rebuild regularly** so security fixes in the base actually reach you. Tools that open pull requests when base digests change make this routine.

## 2. Keep secrets out of layers

Every `ARG`, `ENV` and file copied into a layer is part of the image, forever, for anyone who can pull it. Docker's docs are explicit: build arguments and environment variables "are inappropriate for passing secrets to your build, because they persist in the final image."

Use **BuildKit secret mounts**, which expose a secret to one `RUN` step without writing it to a layer:

```dockerfile
RUN --mount=type=secret,id=npm_token \
    NPM_TOKEN="$(cat /run/secrets/npm_token)" npm ci
```

```bash
docker build --secret id=npm_token,env=NPM_TOKEN .
```

Add a **`.dockerignore`** too, so `.env`, `.git`, local credentials and build output never enter the build context.

## 3. Don't run as root

Docker's guidance: "If a service can run without privileges, use `USER` to change to a non-root user." Root in a container isn't automatically root on the host, but it makes every container escape bug and misconfigured mount far more dangerous. Most web services need no root privileges at all. Distroless `:nonroot` tags and a `USER` line in your own Dockerfile handle it.

If the app needs to bind port 80 or 443, prefer listening on a high port and mapping it, rather than adding privileges.

## 4. Enforce it in Kubernetes: the Restricted profile

Kubernetes defines three **Pod Security Standards**: **Privileged** (unrestricted), **Baseline** (prevents known privilege escalations) and **Restricted** ("heavily restricted policy, following current Pod hardening best practices"). Restricted requires:

- **Non-root:** `runAsNonRoot: true`.
- **No privilege escalation:** `allowPrivilegeEscalation: false`, which blocks setuid-style escalation.
- **Capabilities:** drop **ALL**, and add back nothing except **`NET_BIND_SERVICE`**.
- **Seccomp:** the profile must be explicitly **`RuntimeDefault`** or **`Localhost`**. Unconfined, or no profile at all, is prohibited.
- **Volumes:** only safe types such as `configMap`, `secret`, `emptyDir`, `projected`, `persistentVolumeClaim` and CSI. No `hostPath`.

```yaml
apiVersion: apps/v1
kind: Deployment
metadata: { name: api }
spec:
  template:
    spec:
      securityContext:
        runAsNonRoot: true
        seccompProfile: { type: RuntimeDefault }
      containers:
      - name: api
        image: registry.example.com/api@sha256:…
        securityContext:
          allowPrivilegeEscalation: false
          readOnlyRootFilesystem: true
          capabilities: { drop: ["ALL"] }
        volumeMounts:
        - { name: tmp, mountPath: /tmp }
      volumes:
      - { name: tmp, emptyDir: {} }
```

`readOnlyRootFilesystem` isn't required by Restricted, but it's a cheap extra: an attacker can't drop tools into the filesystem, and an `emptyDir` covers legitimate scratch space.

Enforce the standard per namespace with the built-in **Pod Security Admission** labels, starting in `warn` or `audit` mode to find violators before switching to `enforce`:

```bash
kubectl label namespace payments \
  pod-security.kubernetes.io/enforce=restricted \
  pod-security.kubernetes.io/warn=restricted
```

## 5. Close the loop in CI

- **Scan images** in CI and on a schedule. New CVEs appear in old images. Fail builds on fixable critical issues in packages you actually ship.
- **Generate an SBOM** per image, so "are we affected?" is a query, not an investigation.
- **Sign and attest** images, and admit only signed images built by your pipeline.
- **Watch base image updates** and rebuild promptly.

## A checklist

- [ ] Multi-stage build, minimal or distroless final stage, base pinned by digest
- [ ] No secrets in `ARG`, `ENV` or layers. BuildKit secret mounts and a `.dockerignore`
- [ ] Non-root `USER` in the image
- [ ] Pods meet the Restricted standard: non-root, no privilege escalation, drop ALL, RuntimeDefault seccomp
- [ ] Read-only root filesystem, with `emptyDir` for scratch space
- [ ] Namespaces labelled for Pod Security Admission enforcement
- [ ] Image scanning, SBOMs and signatures in CI, with regular rebuilds

## In short

Ship only what the application needs: multi-stage builds onto minimal or distroless bases, pinned by digest and rebuilt often. Keep secrets out of layers with BuildKit secret mounts, run as a non-root user, and enforce Kubernetes' Restricted standard (non-root, no privilege escalation, all capabilities dropped, an explicit seccomp profile) with Pod Security Admission. Fewer packages and privileges mean fewer findings to triage and fewer tools for an attacker.
