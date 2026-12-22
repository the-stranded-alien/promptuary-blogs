---
title: "Service-to-service identity without shared secrets: mTLS, SPIFFE and attested workloads"
dek: "Inside most networks, services trust each other because of where traffic comes from, or because they share an API key. Zero trust says neither is enough. This post explains how workloads get short-lived cryptographic identities with SPIFFE and SPIRE, how mutual TLS uses them, and how a mesh like Istio turns identity into authorization policy."
date: 2026-07-08
topic: security
tags: [zero-trust, mtls, spiffe, service-mesh, identity]
takeaways:
  - "Zero trust (NIST SP 800-207) grants no implicit trust based on network location; every caller is authenticated and authorized before a session starts."
  - "SPIFFE gives each workload an identity like spiffe://trust-domain/path, delivered as short-lived X.509 or JWT SVIDs through a local Workload API; SPIRE issues them after attesting the node and the process, so no secret has to be pre-provisioned."
  - "Mutual TLS proves both ends' identities; in Istio, move PeerAuthentication from PERMISSIVE to STRICT, then write AuthorizationPolicies on caller principals, remembering that with no policy everything is allowed."
sources:
  - title: "SP 800-207: Zero Trust Architecture"
    publisher: NIST
    url: https://csrc.nist.gov/pubs/sp/800/207/final
  - title: "SPIFFE overview"
    publisher: SPIFFE
    url: https://spiffe.io/docs/latest/spiffe-about/overview/
  - title: "SPIRE concepts"
    publisher: SPIFFE
    url: https://spiffe.io/docs/latest/spire-about/spire-concepts/
  - title: "Istio security concepts"
    publisher: Istio documentation
    url: https://istio.io/latest/docs/concepts/security/
further:
  - title: "The SPIFFE Identity and Verifiable Identity Document"
    publisher: SPIFFE standards on GitHub
    url: https://github.com/spiffe/spiffe/blob/main/standards/SPIFFE-ID.md
---

How does your orders service know a request really came from the checkout service? In many systems the honest answer is "it came from inside the VPC" or "it had the shared API key". The first means any compromised workload on the network is trusted. The second means a key copied into a dozen config files, rarely rotated and impossible to attribute.

NIST's *Zero Trust Architecture* (SP 800-207) states the alternative: "there is no implicit trust granted to assets or user accounts" based on network location, and authentication and authorization happen before a session is established. For service-to-service traffic, that means every workload needs a **verifiable identity**, and every connection needs to **prove** it.

## SPIFFE: a standard identity for workloads

**SPIFFE** (Secure Production Identity Framework For Everyone) is a set of open standards for identifying software in dynamic environments: containers, VMs and serverless, across clouds.

**The ID** is a URI: a trust domain plus a path.

```text
spiffe://staging.example.com/payments/mysql
spiffe://prod.example.com/ns/checkout/sa/checkout-api
```

**The document** that proves it is an **SVID** (SPIFFE Verifiable Identity Document), "the mechanism through which a workload communicates its identity". It comes in two main forms:

- **X.509-SVID:** a certificate carrying the SPIFFE ID, used for mutual TLS.
- **JWT-SVID:** a signed token, for cases where TLS can't be terminated end to end, such as through some proxies.

SVIDs are **short-lived** and **rotated automatically**. Workloads get them from a local **Workload API** rather than from files or environment variables.

## SPIRE: issuing identities by attestation

The hard part of workload identity is bootstrapping: how does a new container prove who it is *without* already having a secret? **SPIRE**, the reference implementation, answers with **attestation**:

- A **SPIRE Server** is the signing authority for the trust domain. It holds registration entries and signing keys.
- A **SPIRE Agent** on each node first proves the **node's** identity (**node attestation**), using evidence like a cloud instance identity document, a TPM-backed key, a join token or a Kubernetes service account token.
- When a workload calls the Workload API, the agent identifies the calling **process** through the kernel and gathers its properties (**workload attestation**): Unix user and group, binary path, or Kubernetes namespace and service account.
- If those properties match a registration entry, the agent returns the corresponding SVID.

The workload never presents a stored credential. Its identity comes from **what it verifiably is and where it runs**, and an attacker who copies a container image gets no identity with it.

## Mutual TLS: both sides prove who they are

Ordinary TLS authenticates the server to the client. **Mutual TLS** authenticates both: each side presents a certificate, and each verifies the other's against the trust domain's authority. With X.509-SVIDs:

- The client knows it reached the real `payments` service, not something that hijacked its DNS name.
- The server knows the caller is `checkout-api`, cryptographically, not by IP.
- The traffic is encrypted in transit inside the network, as it should be.

Doing this in every application (loading certificates, rotating them, verifying peer IDs) is work. That's why most teams get mTLS from a **service mesh** or a proxy sidecar, while SPIFFE provides the identity format underneath.

## In practice: Istio

Istio tunnels service traffic through proxies. The client-side proxy starts a mutual TLS handshake with the server-side proxy and checks that the server's identity is authorized for the target service. The Istio agent monitors certificate expiry and **rotates** workload certificates automatically.

Two resources control it.

**PeerAuthentication** sets whether mTLS is required:

- `PERMISSIVE` accepts both mTLS and plaintext, and is the default when unset. Good for migration, but it isn't zero trust.
- `STRICT` accepts only mTLS. This is the goal.
- `DISABLE` turns mTLS off. Avoid it unless you have another solution.

```yaml
apiVersion: security.istio.io/v1
kind: PeerAuthentication
metadata: { name: default, namespace: payments }
spec:
  mtls: { mode: STRICT }
```

**AuthorizationPolicy** uses the authenticated identity. With mTLS, the caller's identity is available as a **principal**:

```yaml
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata: { name: payments-api, namespace: payments }
spec:
  selector: { matchLabels: { app: payments-api } }
  action: ALLOW
  rules:
  - from:
    - source:
        principals: ["cluster.local/ns/checkout/sa/checkout-api"]
    to:
    - operation: { methods: ["POST"], paths: ["/v1/charges"] }
```

Two details from Istio's docs matter. **DENY policies are evaluated before ALLOW**, so an allow can't override a deny. And **if no policy applies to a workload, all requests are allowed**, so add a namespace-wide policy that denies by default once your allow rules are in place.

## A migration path

1. **Inventory who calls whom**, from mesh telemetry or flow logs.
2. **Turn on mTLS in PERMISSIVE mode** and confirm that traffic is actually using it.
3. **Switch namespaces to STRICT** one at a time, watching for plaintext callers (jobs outside the mesh, health checkers).
4. **Add AuthorizationPolicies** on principals, starting with the most sensitive services, then default-deny.
5. **Retire shared API keys** between internal services once identities and policies cover them.
6. **Extend beyond the cluster** with SPIFFE federation or JWT-SVIDs for VMs, other clusters and cloud APIs.

## Limits to keep in mind

- **Identity isn't authorization.** mTLS proves who's calling. You still need policies saying what each caller may do, and application-level checks for user-level permissions.
- **Network policies still help.** Identity-based authorization and L3/L4 network policies are complementary layers.
- **The control plane is critical.** The SPIRE server or mesh CA is now a high-value target. Protect it, and plan for its availability.

## In short

Zero trust replaces "trusted because it's on our network" with verified identity on every connection. SPIFFE standardizes workload identities as `spiffe://` URIs delivered as short-lived SVIDs, and SPIRE issues them by attesting the node and the process, with no pre-shared secret. Mutual TLS proves both ends, and a mesh like Istio automates it: move from PERMISSIVE to STRICT, write AuthorizationPolicies on caller principals, and add a default deny, since no policy means allow-all.
