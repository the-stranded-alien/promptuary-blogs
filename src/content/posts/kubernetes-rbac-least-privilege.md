---
title: "Kubernetes RBAC without accidental cluster-admin: least privilege and the permissions that escalate"
dek: "Kubernetes RBAC is simple to write and easy to get dangerously wrong: some ordinary-looking permissions, like creating pods or reading secrets, quietly grant far more. This post covers how Roles and bindings combine, the escalation paths the Kubernetes docs warn about, and a practical review process for users, CI systems and service accounts."
date: 2026-08-12
topic: security
tags: [kubernetes, rbac, least-privilege, cloud-security, access-control]
takeaways:
  - "RBAC is purely additive with no deny rules: Roles grant within a namespace, ClusterRoles grant cluster-scoped or everywhere, and a RoleBinding can reuse a ClusterRole inside one namespace. Prefer namespaced RoleBindings and avoid wildcards."
  - "Several permissions are escalation paths: get, list or watch on secrets reveals contents; creating pods grants every mounted secret and the power of any ServiceAccount in the namespace; escalate, bind, impersonate, nodes/proxy, TokenRequest, webhook configs and PersistentVolume creation all reach further than they look."
  - "Disable service account token automounting where it isn't needed, keep powerful workloads off shared nodes, never add users to system:masters, and review bindings regularly with kubectl auth can-i."
sources:
  - title: "Using RBAC Authorization"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/reference/access-authn-authz/rbac/
  - title: "Role Based Access Control Good Practices"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/concepts/security/rbac-good-practices/
  - title: "Configure Service Accounts for Pods"
    publisher: Kubernetes documentation
    url: https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/
---

Kubernetes RBAC looks like a simple allow-list: who can do which verbs on which resources. In practice, clusters accumulate permissions that are far more powerful than they appear: a CI pipeline that can create pods anywhere, an operator with `*` on everything, a debugging role that can read secrets. Many of these are effectively cluster-admin under another name.

This post covers the model and then the escalation paths the Kubernetes project itself documents.

## The model in four objects

- **Role:** permissions inside **one namespace**.
- **ClusterRole:** permissions on **cluster-scoped** resources (nodes, namespaces), non-resource URLs, or namespaced resources **across all namespaces**, depending on how it's bound.
- **RoleBinding:** grants a Role, **or a ClusterRole**, to subjects **within one namespace**.
- **ClusterRoleBinding:** grants a ClusterRole **cluster-wide**.

Subjects are users, groups or ServiceAccounts. A few properties matter for security:

- **Purely additive.** There are no deny rules. A subject's permissions are the union of all its bindings, so removing access means finding and removing every grant.
- **Define once, bind per namespace.** Binding a ClusterRole with a **RoleBinding** limits it to that namespace. That's the clean way to give a team "edit" in their own namespace only.
- **`roleRef` is immutable.** You can let someone manage a binding's subjects without letting them switch which role it grants.
- **Service accounts start with nothing.** Default policies grant no permissions to service accounts outside `kube-system`, beyond API discovery. Everything they can do, someone granted.

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata: { name: deployer, namespace: shop }
rules:
- apiGroups: ["apps"]
  resources: ["deployments"]
  verbs: ["get", "list", "watch", "patch"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: { name: ci-deployer, namespace: shop }
subjects:
- kind: ServiceAccount
  name: ci
  namespace: shop
roleRef: { kind: Role, name: deployer, apiGroup: rbac.authorization.k8s.io }
```

## Built-in escalation prevention

The API server stops the obvious escalation: you can **create or update a role** only if you already have every permission in it, at the same scope, or have the **`escalate`** verb on roles. You can **create a binding** only if you already hold the referenced role's permissions, or have the **`bind`** verb on it. Without those verbs, holding "edit RBAC objects" doesn't let you grant yourself more than you have.

That makes `escalate` and `bind` exactly as powerful as they sound.

## Permissions that grant more than they appear to

The Kubernetes *RBAC Good Practices* page lists these privilege escalation risks.

**Reading secrets.** `get` on Secrets obviously reveals them. So do **`list` and `watch`**: a list response includes the full contents of every Secret returned. "List secrets to see their names" doesn't exist as a safe permission.

**Creating workloads.** Permission to create pods (or Deployments, Jobs, or anything that makes pods) in a namespace implicitly grants:

- every Secret, ConfigMap and volume that can be **mounted** into a pod there, and
- the permissions of **any ServiceAccount** in that namespace, because a pod can run as it.

So a CI system that can create pods in `kube-system` effectively has kube-system's most powerful service account. Namespace boundaries matter. Boundaries *within* a namespace are weak.

**Creating PersistentVolumes.** Arbitrary PVs include **hostPath** volumes, so a pod gets the node's filesystem, and from there other containers' data and kubelet credentials. Reserve PV creation for cluster operators and controllers. Others use PersistentVolumeClaims.

**`nodes/proxy`.** Grants access to the **kubelet API**, which allows **command execution in any pod on those nodes**, bypassing audit logging and admission control. Treat it as near-root.

**`escalate`, `bind`, `impersonate`.** The first two bypass the built-in protections above. `impersonate` lets a user act as other users or groups, including more privileged ones.

**CSRs and certificate approval.** Users who can create CertificateSigningRequests and approve them for the API server client signer can mint client certificates with arbitrary names, including names of system components.

**TokenRequest.** `create` on `serviceaccounts/token` issues tokens for existing service accounts, which means acting as them.

**Admission webhook configuration.** Control over validating or mutating webhook configurations means seeing every object admitted to the cluster, and with mutating webhooks, changing them.

**Patching namespaces.** Namespace labels drive Pod Security Admission levels and many NetworkPolicy selectors. Someone who can relabel their namespace may loosen its pod security policy or open network paths.

**Wildcards.** `*` on resources covers resources that don't exist yet, including future CRDs that may be sensitive. The docs recommend avoiding wildcards for that reason.

**`system:masters`.** Members **bypass RBAC entirely**, and removing bindings doesn't revoke that, because membership comes from the credential itself. No human user should be in it.

## Hardening workloads' credentials

- **Turn off token automounting** for pods that don't call the Kubernetes API (`automountServiceAccountToken: false` on the pod or ServiceAccount). Most application pods don't need a token at all.
- **One ServiceAccount per workload**, granted only what that workload uses. Never grant permissions to the namespace's `default` account.
- **Keep powerful pods (operators, controllers, CI runners) away from untrusted workloads**, using taints and tolerations, node affinity or anti-affinity. A container escape on a shared node otherwise reaches their tokens.
- **Minimize DaemonSets with powerful service accounts**, since they put that power on every node.

## A review process

1. **Inventory bindings.** List ClusterRoleBindings and RoleBindings, focusing on cluster-admin, wildcards, and the risky permissions above.
2. **Check effective access** for each important subject:

   ```bash
   kubectl auth can-i --list --as=system:serviceaccount:shop:ci -n shop
   kubectl auth can-i create pods --as=jane -n kube-system
   kubectl auth can-i get secrets --as=system:serviceaccount:monitoring:agent -A
   ```

3. **Remove `system:unauthenticated` grants** beyond what's strictly necessary.
4. **Replace cluster-admin for humans** with a low-privilege default and impersonation, or just-in-time elevation, for break-glass work. The docs suggest this pattern explicitly.
5. **Watch for reused names.** If a deleted user's name is reused, a new account can inherit the old bindings. Clean up bindings when people leave.
6. **Repeat on a schedule** and in code review: RBAC manifests deserve the same scrutiny as firewall rules.

## In short

Kubernetes RBAC is additive and namespace-scoped by design, so lean on RoleBindings, avoid wildcards and keep humans out of `system:masters`. Know the permissions that escalate: secret get, list and watch, pod and workload creation, PersistentVolume creation, `nodes/proxy`, `escalate`, `bind`, `impersonate`, CSR approval, TokenRequest, webhook configuration and namespace patching. Turn off token automounting where it isn't needed, isolate powerful workloads, and review effective access with `kubectl auth can-i` regularly.
