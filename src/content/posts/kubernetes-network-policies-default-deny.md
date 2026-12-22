---
title: "Kubernetes network policies in practice: default deny, the selector trap, and what policies can't do"
dek: "By default every pod in a Kubernetes cluster can talk to every other pod, so one compromised container can reach your databases, admin APIs and metadata endpoints. NetworkPolicies fix that, if you know their rules: they're additive allow-lists, both ends must agree, and one YAML indentation changes AND to OR. This guide builds a default-deny setup step by step."
date: 2026-06-22
topic: security
tags: [kubernetes, network-policy, security, zero-trust, cloud]
takeaways:
  - "Pods are non-isolated by default; a pod becomes isolated for ingress or egress only when a policy selects it for that direction, and policies only take effect with a network plugin that enforces them."
  - "Policies are additive allow-lists with no deny rules, and a connection needs both the sender's egress and the receiver's ingress to allow it; start each namespace with default-deny and add explicit allows, including DNS."
  - "namespaceSelector and podSelector in one from entry mean AND; as two list items they mean OR. That one dash is a classic over-permissive mistake."
sources:
  - title: "Network Policies"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/concepts/services-networking/network-policies/
  - title: "Pod Security Standards"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/concepts/security/pod-security-standards/
  - title: "Introduction to Cilium & Hubble"
    publisher: Cilium documentation
    url: https://docs.cilium.io/en/stable/overview/intro/
---

A freshly created Kubernetes cluster is a flat network: any pod can open a connection to any other pod, in any namespace. That's convenient, and it means a single compromised workload (a vulnerable dependency, an SSRF bug, a malicious image) can scan and reach everything: databases, internal admin APIs, other teams' services. **NetworkPolicies** are Kubernetes' built-in way to change that, and they have a few rules that surprise almost everyone the first time.

## The rules

From the Kubernetes documentation:

- **Pods are non-isolated by default.** All ingress and egress is allowed until a policy says otherwise.
- **Isolation is per direction.** A pod becomes isolated for **ingress** when a policy that selects it lists `Ingress` in `policyTypes`, and likewise for **egress**. The two are independent.
- **Policies are additive.** Several policies that select the same pod combine as the **union** of what they allow. There are **no deny rules** and no ordering.
- **Both ends must allow it.** A connection from pod A to pod B needs A's egress rules *and* B's ingress rules to permit it (if each is isolated in that direction).
- **You need an enforcing network plugin.** Creating a NetworkPolicy in a cluster whose network plugin doesn't support it has **no effect**, with no error. Check that yours does.
- **Layers 3 and 4 only.** Rules match IPs, namespaces, pod labels and ports for TCP, UDP and SCTP. Not HTTP paths, not TLS identities.
- **Node traffic is special.** Traffic between a pod and its own node is always allowed.

## Step 1: default deny per namespace

Start each application namespace by denying everything, in both directions:

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: default-deny-all, namespace: payments }
spec:
  podSelector: {}          # every pod in the namespace
  policyTypes: [Ingress, Egress]
```

An empty `podSelector` selects all pods, and listing both types with no rules allows nothing. Note that the API has no cluster-wide default: the docs list "default policies which are applied to all namespaces or pods" among the things NetworkPolicy can't do, so you need one of these per namespace (or a tool that creates them).

## Step 2: allow DNS

With egress denied, pods can't even resolve names, and everything fails in confusing ways. Allow DNS to your cluster's DNS pods explicitly:

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: allow-dns, namespace: payments }
spec:
  podSelector: {}
  policyTypes: [Egress]
  egress:
  - to:
    - namespaceSelector:
        matchLabels: { kubernetes.io/metadata.name: kube-system }
      podSelector:
        matchLabels: { k8s-app: kube-dns }   # check the labels your DNS pods use
    ports:
    - { protocol: UDP, port: 53 }
    - { protocol: TCP, port: 53 }
```

`kubernetes.io/metadata.name` is a standard label Kubernetes sets on every namespace, with the namespace's name as its value, which is how you target a namespace by name.

## Step 3: allow what each service needs

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: api-to-db, namespace: payments }
spec:
  podSelector: { matchLabels: { app: postgres } }
  policyTypes: [Ingress]
  ingress:
  - from:
    - podSelector: { matchLabels: { app: payments-api } }
    ports:
    - { protocol: TCP, port: 5432 }
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: api-egress-db, namespace: payments }
spec:
  podSelector: { matchLabels: { app: payments-api } }
  policyTypes: [Egress]
  egress:
  - to:
    - podSelector: { matchLabels: { app: postgres } }
    ports:
    - { protocol: TCP, port: 5432 }
```

Both halves are needed: the database's ingress allows the API, and the API's egress allows the database.

## The selector trap: AND vs OR

This is the most common mistake, and it's one dash. **One** `from` entry with both selectors means **AND**:

```yaml
ingress:
- from:
  - namespaceSelector: { matchLabels: { team: billing } }
    podSelector: { matchLabels: { role: client } }
```

This allows pods labelled `role=client` **in** namespaces labelled `team=billing`.

**Two** list entries mean **OR**:

```yaml
ingress:
- from:
  - namespaceSelector: { matchLabels: { team: billing } }
  - podSelector: { matchLabels: { role: client } }
```

This allows **any pod** in `team=billing` namespaces, **or** `role=client` pods in the policy's own namespace. That's much broader, and it looks almost identical. The docs suggest checking with `kubectl describe` when in doubt, and it's worth a test too.

## Egress to the outside world

For traffic leaving the cluster, `ipBlock` allows CIDR ranges, with `except` for carve-outs. Two important uses:

- **Allow only what's needed**: your payment provider's ranges, not `0.0.0.0/0`. When providers publish ranges that change, an egress proxy or gateway is often easier to manage than CIDR lists.
- **Block cloud metadata endpoints** (such as `169.254.169.254`) for workloads that don't need them, a cheap defense against SSRF reaching instance credentials. Since there are no deny rules, you do this by *not* allowing it: allow `0.0.0.0/0` `except` the metadata address, or better, allow only specific ranges.

## What NetworkPolicy can't do

The documentation lists features the API doesn't have. The ones that matter most in practice:

- **No explicit deny rules.** Everything is an allow-list.
- **Nothing TLS-related.** No mTLS, no identity beyond labels. Use a service mesh for that.
- **No targeting services by name.** Use pod and namespace labels.
- **No logging** of blocked or allowed connections.
- **No cluster-wide defaults.**
- **No forcing traffic through a common gateway.**

Many CNI plugins extend the model. Cilium, for example, adds identity-based policies that can match L7 attributes like HTTP methods and paths, and **Hubble** gives flow visibility, which fills the logging gap when you're debugging what a policy blocks.

## Rolling it out safely

1. **Confirm enforcement**: apply a deny policy in a test namespace and check traffic actually stops.
2. **Observe first**: use flow logs from your CNI (or a mesh) to learn who talks to whom.
3. **Default-deny one namespace at a time**, with DNS and known flows allowed. Watch for errors.
4. **Keep policies in git with the app**, so a new dependency and its policy change ship together.
5. **Test policies in CI** with a connectivity check: can A reach B, and can't C reach B?

## In short

Kubernetes networking is flat until you add NetworkPolicies, and they only work with an enforcing network plugin. Policies are additive allow-lists per direction, and a connection needs the sender's egress and the receiver's ingress to agree. Start each namespace with default deny, allow DNS explicitly, then add narrow allows per service. Watch the AND/OR selector trap, restrict egress (including cloud metadata), and reach for your CNI's extensions or a mesh for L7 rules, TLS identity and flow logs.
