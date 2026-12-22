---
title: "Moving off ingress-nginx: a practical guide to the Kubernetes Gateway API"
dek: "The community ingress-nginx controller is retired in March 2026, with no security patches after that. The recommended path is the Gateway API. This guide explains its resource model, how Ingress concepts map onto it, and a migration plan that avoids surprises."
date: 2026-01-05
topic: cloud
tags: [kubernetes, networking, gateway-api, ingress, migration]
takeaways:
  - "ingress-nginx stops receiving releases, bug fixes and security patches in March 2026; existing deployments keep running but become an unpatched edge."
  - "Gateway API splits Ingress into role-owned resources: GatewayClass (provider), Gateway (operator: listeners, TLS) and HTTPRoute (app team: matching, splitting)."
  - "Annotations are the migration risk: ingress2gateway converts the standard parts, but annotation-driven behaviour has to be found, mapped to fields or filters, and tested."
sources:
  - title: "Ingress NGINX Retirement: What You Need to Know"
    publisher: Kubernetes Blog
    url: https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/
  - title: "Gateway API"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/concepts/services-networking/gateway/
  - title: "ingress2gateway"
    publisher: kubernetes-sigs on GitHub
    url: https://github.com/kubernetes-sigs/ingress2gateway
further:
  - title: "Ingress (note: the Ingress API is frozen)"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/concepts/services-networking/ingress/
---

For years, the default answer to "how do I get HTTP traffic into my cluster?" was the community **ingress-nginx** controller. In November 2025, Kubernetes SIG Network and the Security Response Committee announced its retirement. In March 2026 maintenance stops: "no further releases, no bugfixes, and no updates to resolve any security vulnerabilities". Existing deployments won't break, and images and Helm charts stay available, but the component on your cluster's front door stops getting security fixes.

The announcement explains why. The controller's flexibility became a liability. Features once considered helpful, like injecting arbitrary NGINX configuration through "snippets" annotations, came to be seen as serious security flaws, and the project had only one or two people maintaining it in their spare time. The recommendation is to start migrating to the **Gateway API** or another Ingress controller now.

## Step 0: find out if you're affected

The blog gives a one-liner, run with cluster-admin permissions:

```bash
kubectl get pods --all-namespaces --selector app.kubernetes.io/name=ingress-nginx
```

Also list your `IngressClass` objects and Ingress resources, since some platforms bundle ingress-nginx under a different name. Note that the retirement applies to the *community* controller (`kubernetes/ingress-nginx`). Other NGINX-based controllers are separate projects with their own lifecycles.

## Why Gateway API rather than another Ingress controller

The Ingress API itself is frozen. The Kubernetes docs say it is GA and won't be removed, but "is no longer being developed". Ingress was a small API: host, path and backend, with TLS bolted on. Everything else (rewrites, header matching, canaries, timeouts, auth) lived in **controller-specific annotations**, so your manifests were tied to one controller.

Gateway API was designed to fix that. The Kubernetes docs list its principles:

- **Role-oriented:** resources map to the people who own them: infrastructure provider, cluster operator and application developer.
- **Portable:** a standard set of custom resources supported by many implementations.
- **Expressive:** header matching, traffic weighting and similar features are first-class fields, where Ingress needed annotations.
- **Extensible:** custom resources can be attached at various layers.

## The resource model

| Resource | Owned by | Holds |
|---|---|---|
| `GatewayClass` | Infrastructure provider | Which controller implements gateways of this class |
| `Gateway` | Cluster operator | Listeners: ports, protocols, hostnames, TLS certificates, which routes may attach |
| `HTTPRoute` / `GRPCRoute` | Application team | Matching (paths, headers, methods), filters, backends and weights |

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: public
  namespace: infra
spec:
  gatewayClassName: example-class
  listeners:
  - name: https
    protocol: HTTPS
    port: 443
    hostname: "*.example.com"
    tls:
      certificateRefs:
      - name: wildcard-example-com
    allowedRoutes:
      namespaces:
        from: All
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: shop
  namespace: shop
spec:
  parentRefs:
  - name: public
    namespace: infra
  hostnames: ["shop.example.com"]
  rules:
  - matches:
    - path: {type: PathPrefix, value: /api}
    backendRefs:
    - {name: shop-api, port: 8080, weight: 90}
    - {name: shop-api-canary, port: 8080, weight: 10}
```

Two things that were awkward with Ingress are now plain fields: TLS lives on the `Gateway` listener, owned by whoever owns certificates, and a canary is two weighted `backendRefs`. The docs describe the relationship as a **bidirectional trust model**: a route names the Gateway it wants (`parentRefs`), and the Gateway's `allowedRoutes` decides which namespaces may attach. An app team can't attach to a gateway the operator didn't open to them.

## Mapping Ingress concepts

| Ingress | Gateway API |
|---|---|
| `ingressClassName` | `GatewayClass` + a `Gateway` that uses it |
| `spec.tls` per Ingress | `tls` on the Gateway listener |
| `rules[].host` | `HTTPRoute.hostnames` |
| `paths[]` with `pathType` | `rules[].matches[].path` (`Exact`, `PathPrefix`) |
| Canary annotations | `backendRefs` with `weight` |
| Rewrite / redirect / header annotations | Route **filters** (`URLRewrite`, `RequestRedirect`, `RequestHeaderModifier`) |
| Snippet annotations | No standard equivalent; reimplement deliberately or drop |

## A migration plan

**1. Inventory annotations, not just Ingresses.** The resources are easy to convert. The *behaviour* hides in annotations: rewrites, body-size limits, timeouts, CORS, auth-url, rate limits, sticky sessions and snippets. Export every Ingress and count which annotations you use. That list is your real migration scope.

**2. Generate a first draft with ingress2gateway.**

```bash
ingress2gateway print --providers=ingress-nginx
```

It reads your Ingress resources and prints equivalent Gateway API YAML, with warnings for what it couldn't translate. The project is explicit that it "is not intended to copy annotations": treat its output as a starting point, and work through every warning.

**3. Pick an implementation and check conformance.** Gateway API is a specification. Many controllers implement it, with different support for extended features. Check which features you need, such as filters, gRPC routing or session persistence, against the implementation you choose.

**4. Run both side by side.** Install the new controller with its own load balancer, apply the Gateway and routes, and test through the new address before touching DNS. Compare responses for your important paths: status codes, redirects, headers, body-size limits and timeouts. Implementations differ in defaults, so test them rather than assuming.

**5. Shift traffic gradually.** Move DNS (or weighted DNS) a little at a time, watch error rates and latency, and keep the old controller running until you're confident. Then remove it, so you aren't left running an unpatched edge component by accident.

**6. Rebuild the ownership model.** The migration is a chance to fix *who owns what*: the platform team owns Gateways and certificates, app teams own routes, and RBAC enforces it. Don't recreate one giant shared object that everyone edits.

## Things to watch

- **Snippets don't port.** If you relied on raw NGINX config, decide what each snippet did and find a supported way, or decide you don't need it. This is also a security improvement: arbitrary config injection is exactly what the retirement notice called out.
- **Default timeouts and limits change.** Request body size, idle timeouts and buffering defaults differ between controllers. Set them explicitly.
- **Cross-namespace references are deliberate.** Gateway API requires explicit permission before a route in one namespace can point at resources in another. Plan namespaces with that in mind.

## In short

ingress-nginx stops receiving security fixes in March 2026, and the Ingress API itself is frozen. Gateway API replaces annotation sprawl with typed, role-owned resources: Gateways for listeners and TLS, routes for matching, filters and weighted backends. Inventory your annotations, draft with ingress2gateway, run old and new side by side, shift traffic gradually, and take the chance to set clear ownership of your cluster's front door.
