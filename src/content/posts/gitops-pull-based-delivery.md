---
title: "GitOps explained: declarative state, pull-based agents and continuous reconciliation"
dek: "GitOps is more than 'deploy from Git'. It's a model where agents inside the cluster pull a declared desired state and keep correcting drift, instead of CI pipelines pushing changes in. This post explains the four OpenGitOps principles, how Argo CD and Flux implement them, how to structure repositories and secrets, and the trade-offs to plan for."
date: 2026-10-07
topic: cloud
tags: [gitops, kubernetes, argo-cd, flux, continuous-delivery]
takeaways:
  - "The four OpenGitOps principles: desired state is declarative, stored versioned and immutable, pulled automatically by software agents, and continuously reconciled against the actual system."
  - "Pull-based agents (Argo CD, Flux) run inside the cluster, compare live state with Git on an interval, flag drift as OutOfSync and revert manual changes, so CI no longer needs cluster credentials."
  - "Git becomes the audit log and rollback mechanism, but you must keep secrets out of plain Git, split app code from environment config, and decide deliberately between automatic and manual sync."
sources:
  - title: "OpenGitOps principles"
    publisher: OpenGitOps (CNCF GitOps Working Group)
    url: https://opengitops.dev/
  - title: "Argo CD: Declarative GitOps CD for Kubernetes"
    publisher: Argo Project documentation
    url: https://argo-cd.readthedocs.io/en/stable/
  - title: "Flux core concepts"
    publisher: Flux documentation
    url: https://fluxcd.io/flux/concepts/
further:
  - title: "Generating Applications with ApplicationSet"
    publisher: Argo CD documentation
    url: https://argo-cd.readthedocs.io/en/stable/user-guide/application-set/
  - title: "Automate image updates to Git"
    publisher: Flux documentation
    url: https://fluxcd.io/flux/guides/image-update/
  - title: "SOPS: Secrets OPerationS"
    publisher: SOPS project
    url: https://getsops.io/
  - title: "External Secrets Operator"
    publisher: External Secrets project
    url: https://external-secrets.io/latest/
---

In a traditional pipeline, CI builds an image and then **pushes** it into production: `kubectl apply`, `helm upgrade`, a deploy script with admin credentials. It works, until someone hot-fixes a setting by hand, a deploy half-fails, or you need to know exactly what's running and why. Then the cluster's real state and anyone's idea of it drift apart.

**GitOps** flips the direction. The desired state of the system lives in a Git repository, and an agent **inside** the environment keeps pulling it and making reality match. Deploying becomes a commit, and rolling back becomes a revert.

## The four principles

The OpenGitOps project, run by a CNCF working group, defines GitOps with four principles:

1. **Declarative.** A system managed by GitOps must have its desired state expressed declaratively: *what* should exist (Kubernetes manifests, Helm values, Kustomize overlays), not the steps to get there.
2. **Versioned and immutable.** Desired state is stored in a way that enforces immutability and versioning and keeps a complete history. Git is the usual choice, and OCI registries also qualify.
3. **Pulled automatically.** Software agents automatically pull the desired state declarations from the source.
4. **Continuously reconciled.** Agents continuously observe the actual system state and attempt to apply the desired state.

Note what's *not* in the list: "Git" by name, or "CI". The principles are about the **loop**: declare, store immutably, pull, reconcile, repeat. A one-off `kubectl apply` from a pipeline meets the first two and misses the last two.

## Push versus pull

| | Push-based CD | Pull-based GitOps |
|---|---|---|
| Who applies changes | CI pipeline from outside | Agent inside the cluster |
| Credentials | CI holds cluster-admin credentials | Agent needs read access to the repo, and acts with in-cluster permissions |
| Drift | Undetected until the next deploy | Detected and corrected on every reconcile |
| Source of truth | Whatever last ran | The repository |
| Rollback | Re-run an old pipeline | `git revert` |

The security benefit is easy to miss. With push, your CI system, often the most exposed part of the toolchain, holds the keys to production. With pull, CI only needs to push an image and update a manifest. The powerful credentials stay inside the cluster.

## How the agents work

### Argo CD

Argo CD runs as a **Kubernetes controller** that continuously compares each application's **live state** with the **target state** defined in Git. When they differ, the application is marked **OutOfSync**. Argo CD shows the diff and can sync, **automatically or manually**.

It supports plain YAML, Helm, Kustomize, Jsonnet and plugins, and adds what teams need at scale: a web UI showing health and drift, SSO, RBAC and multi-tenancy, multi-cluster management, rollback to any committed configuration, webhooks from Git hosts to trigger faster syncs, and **PreSync, Sync and PostSync hooks** for things like database migrations or blue/green and canary steps.

### Flux

Flux breaks the same idea into composable controllers and custom resources:

- **Sources** define *where* desired state comes from: `GitRepository`, `OCIRepository`, `HelmRepository` or `Bucket`, with credentials and version selectors. Flux checks the origin on an interval and produces a new artifact when something matching changes.
- **Kustomization** resources reconcile a set of manifests into the cluster, every five minutes by default (`.spec.interval`). Manual edits in the cluster are **reverted** unless reconciliation is suspended or the change is committed to Git.
- **HelmRelease** resources keep a Helm release matching its definition.
- **Bootstrap** installs Flux itself the GitOps way, so Flux manages its own components from the repository.

Both tools implement all four principles. The choice is mostly about workflow: Argo CD is application-centric with a strong UI, while Flux is a toolkit of controllers that composes well with other automation.

## Structuring repositories

A common and sensible layout separates **application code** from **environment configuration**:

- **App repos** hold source code. CI builds, tests and publishes an immutable, tagged image.
- **Config repo(s)** hold the desired state per environment, often a base plus Kustomize overlays or Helm values per environment (`dev`, `staging`, `prod`).
- **Promotion** is a change to the config repo: bump the image tag in `staging`, then, after checks, in `prod`. Each promotion is a reviewable pull request with an author, an approval and a history.

Tips:

- **Pin by digest or immutable tag**, never `latest`. "Versioned and immutable" applies to what the manifests point at, too.
- Let a bot open the promotion PRs (image update automation) so humans review rather than hand-edit.
- Keep per-environment differences small and explicit, so you can see what makes prod unlike staging.

## Secrets

Git history is forever and widely cloned, so **plaintext secrets must never go in**. The usual options:

- **Encrypted in Git**, decrypted in-cluster: tools like SOPS keep the ciphertext versioned alongside everything else.
- **References in Git**, values elsewhere: an operator like External Secrets syncs from a secrets manager (cloud KMS-backed stores, Vault) using a declarative pointer.

Either way, what's in Git declares *that* a secret exists and where it comes from, and the agent resolves it.

## Trade-offs to plan for

- **Automatic versus manual sync.** Automatic sync with drift correction is the purest form, and the right default for most environments. Some teams require a manual sync or approval for production. Decide per environment, deliberately.
- **Emergency changes.** In an incident, someone will want to `kubectl edit`. Self-healing will revert it. Either make the fix through Git (fast-tracked review), or explicitly suspend reconciliation for that resource and record that you did.
- **Not everything is declarative.** Database migrations, one-off jobs and stateful data need hooks or separate processes. Argo CD's sync hooks exist for exactly this.
- **Reconcile intervals and feedback.** Interval-based polling adds latency. Use webhooks for speed, and wire sync and health status back into PRs and chat so people see the result of a merge.
- **Repository sprawl.** Many clusters times many apps produces lots of config. Invest early in conventions, generators (Argo CD ApplicationSets, Flux Kustomization hierarchies) and ownership.

## In short

GitOps means declaring the system's desired state, storing it versioned and immutable, and letting agents inside the environment pull and continuously reconcile it. Argo CD (live versus target state, OutOfSync, sync hooks, strong UI) and Flux (sources, Kustomizations, HelmReleases, self-bootstrap) both implement that loop. Done well, Git becomes your audit log and rollback button, and CI no longer holds production credentials. Plan for secrets, emergency changes, non-declarative steps and repository structure, and decide sync policy per environment.
