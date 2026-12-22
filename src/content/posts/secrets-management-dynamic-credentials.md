---
title: "Secrets management beyond .env files: dynamic credentials, rotation and catching leaks before they ship"
dek: "Most breaches involving credentials don't need clever attacks: a key committed to git, a password in an environment variable dumped in a crash log, a database login shared by twenty services and never rotated. This guide covers where secrets should live, how dynamic per-workload credentials change the game, how to rotate without downtime, and how to stop leaks at the push."
date: 2026-05-20
topic: security
tags: [secrets, security, vault, devops, credentials]
takeaways:
  - "Centralize secrets, scope access per workload, and prefer short-lived dynamic credentials issued on demand and revoked when their lease ends, so each service instance has its own traceable login."
  - "Rotate with overlap: stage the new credential, deploy consumers, then retire the old one; and remember a vault TTL doesn't expire a credential at the backing service unless something revokes it."
  - "Avoid environment variables for secrets where feasible (they leak via process listings, child processes and crash dumps), and scan at every stage: editor, pre-commit, CI, and push protection."
sources:
  - title: "Secrets Management Cheat Sheet"
    publisher: OWASP
    url: https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html
  - title: "Database secrets engine"
    publisher: HashiCorp Vault documentation
    url: https://developer.hashicorp.com/vault/docs/secrets/databases
  - title: "About push protection"
    publisher: GitHub Docs
    url: https://docs.github.com/en/code-security/secret-scanning/introduction/about-push-protection
---

Look at how secrets actually leak and the pattern is mundane: an API key in a committed `.env` file, a database password printed by a debug log, a long-lived cloud key copied into a CI system and forgotten, one shared database user for every service so nobody knows which one ran the bad query. Good secrets management is less about cryptography than about **lifecycle**: where secrets live, who can read them, how long they last and how quickly you can replace them.

## Centralize, then scope

OWASP's cheat sheet starts with **centralization**: one secrets platform (a vault, your cloud's secret manager or your orchestrator's secret store) instead of secrets scattered across config files, CI variables and wikis. Centralizing gives you consistent policy, rotation and an **audit trail** of who read what.

Then scope access tightly:

- **Per workload, per path.** The payments service can read `payments/*`, nothing else.
- **Separate administrators from consumers.** The people who run the vault shouldn't routinely read production secrets.
- **Protect the vault's own root credentials** in a separate, independent place. If the master key is stored in the vault, you have a bootstrap problem.

## Dynamic credentials: a login per workload, with an expiry

Static secrets (one database password shared by every instance, valid until someone changes it) are the root of most damage. **Dynamic secrets** invert that: credentials are created **on demand**, for one client, with a **lease**, and revoked when the lease ends.

HashiCorp Vault's database secrets engine is a well-known implementation:

- A service asks Vault for database credentials. Vault creates a **new database user** with the role's permissions and returns it with a lease.
- Each client gets **its own** credentials, so nothing is hard-coded, and a suspicious query can be traced to a specific service instance by its SQL username.
- When the lease expires or is revoked, Vault **drops the user**.

Your cloud's IAM works the same way for cloud APIs: workload identity and role assumption issue short-lived tokens instead of stored keys. In CI, OIDC federation does the same for deployments.

Two subtleties OWASP calls out:

- **Restarting a client doesn't revoke its credentials.** Revoke explicitly when workloads are decommissioned.
- **A TTL in the vault doesn't, by itself, expire the credential at the backing service.** Something must actually revoke it there, and it's worth checking that this works.

## Rotation without downtime

Not everything can be dynamic. Third-party API keys and some legacy systems need **static** secrets, rotated on a schedule and immediately on suspected compromise. OWASP suggests basing frequency on privilege and exposure rather than a fixed calendar.

The safe pattern is **overlap**:

1. **Create** the new credential while the old one is still valid. Many providers allow two active keys for exactly this.
2. **Distribute** it: update the vault, and let consumers pick it up by re-reading or restarting.
3. **Verify** every consumer is using the new one (from audit logs or the provider's last-used timestamps).
4. **Revoke** the old credential.

If a service allows only one active credential, stage and test the new one before promoting it, and schedule the switch. Vault-style **static roles** automate this for a fixed database user by rotating its password on a schedule. Vault's docs warn not to use static roles for root database credentials. The root password used to manage other users should be rotated so only Vault knows it.

## How secrets reach the application

- **Avoid environment variables where feasible.** OWASP lists the leak paths: process listings, child processes that inherit the environment, crash dumps and logs. Never put secrets in Dockerfile `ENV` or `ARG`, which end up in image metadata and layers.
- **Prefer mounted files** from the orchestrator, **in-memory injection**, or a **sidecar or agent** that fetches and refreshes secrets.
- **Fetch at runtime, not build time.** A secret baked into an image or a frontend bundle is effectively public.
- **Keep runtime secrets out of CI.** The pipeline deploys, and the deployed service fetches its own secrets with its own identity.

## Catching leaks before they ship

Secrets will end up in code sometimes. Catch them as early as possible, at more than one layer:

- **In the editor and at pre-commit**, with a scanner hook. It's the cheapest moment to fix one.
- **In CI**, scanning every change, with more than one tool if you can, since detectors differ.
- **At the push.** GitHub **push protection** blocks supported secrets before they reach a repository. For pushes to public repositories from personal accounts, it's enabled by default. On repositories, anyone with write access can bypass it by giving a reason ("used in tests", "false positive", "I'll fix it later"), and the bypass is recorded as an alert. Admins can restrict who may bypass.
- **Use standard fake secrets in tests**, agreed across the organization, so scanners can ignore them and real ones stand out.

When a secret *does* leak: **revoke first**, then rotate, then clean up history. Removing a commit doesn't un-leak a key that was public for five minutes. Then use the audit log to find out who accessed it and when.

## Audit and alert

Log every secret read, creation, rotation, revocation, authentication failure and policy change, centrally, and **never log the secret values themselves**. Alert on anomalies: a secret read from an unexpected network, a workload suddenly reading paths it never touched, a spike in failed authentications.

## A checklist

- [ ] Secrets live in one managed platform with per-workload, per-path policies
- [ ] Databases and cloud APIs use dynamic, short-lived credentials where supported
- [ ] Static secrets have an owner, a rotation schedule and an overlap-based rotation runbook
- [ ] No secrets in images, Dockerfile `ENV`/`ARG`, frontend bundles or (where feasible) environment variables
- [ ] Scanning in pre-commit and CI, and push protection on
- [ ] Access to secrets is audited and anomalies alert
- [ ] A tested "secret leaked" runbook: revoke, rotate, investigate

## In short

Treat secrets as things with a lifecycle. Centralize them, scope access per workload, and prefer dynamic credentials that are unique, short-lived and revoked automatically. Rotate static secrets with an overlap window, deliver them through mounted files or sidecars rather than environment variables and images, and scan for leaks at every stage up to the push. When one leaks anyway, revoke first and use the audit trail to see what happened.
