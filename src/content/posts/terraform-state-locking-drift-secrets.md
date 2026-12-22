---
title: "Terraform state done right: remote backends, locking, secrets in state and catching drift"
dek: "Terraform's state file is its memory of what it built, and most painful Terraform incidents trace back to it: two applies racing, a lost or corrupted file, secrets sitting in plaintext, or reality drifting from the code. This post explains what state is for and how to store, lock, protect and reconcile it, using HashiCorp's documentation."
date: 2026-08-17
topic: cloud
tags: [terraform, infrastructure-as-code, state, devops, cloud-security]
takeaways:
  - "State maps each resource in your configuration to a real object; Terraform refreshes it before every operation and uses it to compute changes. Keep it remote, versioned and access-controlled, never in Git."
  - "Locking stops concurrent writes: the S3 backend now locks natively with use_lockfile (the DynamoDB table option is deprecated); never disable locking, and use force-unlock only with the lock ID when you're sure no run is active."
  - "Marking values sensitive only redacts output; they're still in state. Use ephemeral variables and write-only arguments to keep secrets out of state and plan files, and run plan -detailed-exitcode on a schedule to detect drift, reconciling deliberate changes with -refresh-only."
sources:
  - title: "State"
    publisher: HashiCorp Terraform documentation
    url: https://developer.hashicorp.com/terraform/language/state
  - title: "State locking"
    publisher: HashiCorp Terraform documentation
    url: https://developer.hashicorp.com/terraform/language/state/locking
  - title: "Manage sensitive data in your configuration"
    publisher: HashiCorp Terraform documentation
    url: https://developer.hashicorp.com/terraform/language/state/sensitive-data
  - title: "Backend type: s3"
    publisher: HashiCorp Terraform documentation
    url: https://developer.hashicorp.com/terraform/language/backend/s3
  - title: "terraform plan command"
    publisher: HashiCorp Terraform documentation
    url: https://developer.hashicorp.com/terraform/cli/commands/plan
---

Terraform configuration says what you **want**. The **state** says what Terraform **built**: which real VPC, database or DNS record corresponds to each resource block. Lose the state and Terraform no longer knows it owns anything. Let two people write it at once and it can be corrupted. Leave it readable and anyone can see the database passwords inside it.

Here's how to handle each of those, from HashiCorp's own documentation.

## What state is for

HashiCorp's docs describe state's primary purpose as storing **bindings** between objects in remote systems and resource instances in your configuration. When Terraform creates something, it records that object's identity against the resource. Later changes update or delete that same object.

State also caches attributes and metadata (dependencies, for example) that make planning large infrastructures feasible. **Before any operation, Terraform refreshes state** against the real infrastructure, then compares configuration with state to decide what to change.

So state is not a cache you can regenerate. It's the source of truth for ownership.

## Store it remotely, versioned and restricted

By default, state is a local `terraform.tfstate` file in plaintext. For anything shared:

- **Use a remote backend** (S3, GCS, Azure Storage, HCP Terraform and others). With remote state, Terraform holds it in memory only while running.
- **Turn on versioning.** The S3 backend docs "highly recommend" bucket versioning so you can recover from accidental deletion or human error. Being able to restore yesterday's state is often the difference between an annoyance and an outage.
- **Encrypt at rest and restrict access.** The S3 backend can encrypt state (`encrypt = true`) and uses TLS in transit. Use IAM policies scoped to exactly the state object paths each pipeline needs, including the lock file.
- **Never commit state to Git.** HashiCorp tells you to treat the state file as sensitive and keep it out of Git workflows.

```hcl
terraform {
  backend "s3" {
    bucket       = "acme-tf-state"
    key          = "prod/network/terraform.tfstate"
    region       = "eu-west-1"
    encrypt      = true
    use_lockfile = true
  }
}
```

**Split state by blast radius.** One state per environment and per layer (network, data, apps) keeps plans fast, limits who needs access to what, and means a bad apply touches less.

## Locking: one writer at a time

Two concurrent applies against the same state can interleave and corrupt it, or each make changes based on stale information. If the backend supports it, Terraform **locks state automatically** for every operation that could write it, and **stops if it can't get the lock**.

- With the **S3 backend**, enable **native locking** with `use_lockfile = true`, which writes a `<key>.tflock` object next to the state. The older `dynamodb_table` locking option is now marked **deprecated**.
- You *can* pass `-lock=false`. The docs say plainly that they don't recommend it.
- If a crashed run leaves a stale lock, `terraform force-unlock <LOCK_ID>` releases it. The ID acts as a nonce so you unlock the right lock. Use it only once you're sure no run still holds it, or you've just created the race locking exists to prevent.

In CI, serialize applies per state (one pipeline concurrency group per workspace) so lock contention is the exception, not the norm.

## Secrets in state: "sensitive" isn't enough

The docs are direct: state and plan files can contain sensitive values like initial database passwords or API tokens, and local state stores them **in plaintext**.

**`sensitive = true`** on variables and outputs **redacts them from CLI output** and the HCP Terraform UI, and anything derived from a sensitive value is treated as sensitive too. But the value is **still stored in state**, and `terraform output -json` or `-raw` prints it in plain text. Redaction protects logs, not the state file.

To keep secrets **out** of state and plan files, newer Terraform versions provide:

- **Ephemeral variables and outputs** (`ephemeral = true`): available during the run, never persisted. Combine with `sensitive = true` for redaction too.
- **Ephemeral resources**, such as generating or fetching a secret for the duration of a run.
- **Write-only arguments** on supporting resources (for example `password_wo` on a database). The provider uses the value to create or update the resource, and Terraform discards it without storing it in plan or state. A companion version argument (`password_wo_version`) tells Terraform when to send a new value.

```hcl
ephemeral "random_password" "db" { length = 32 }

resource "aws_db_instance" "main" {
  # ...
  password_wo         = ephemeral.random_password.db.result
  password_wo_version = 1
}
```

Better still, have Terraform create a **reference** to a secret (a secrets-manager entry, or IAM auth for the database) rather than handling the secret value at all. Whatever remains in state, protect the state with encryption, tight access and audit logging, as HashiCorp's best practices list.

## Drift: when reality and code disagree

**Drift** happens when someone changes infrastructure outside Terraform: a console hotfix during an incident, another tool, an auto-remediation. The next plan proposes to "fix" it, sometimes by reverting an emergency change, sometimes by destroying and recreating.

Detect it continuously instead of discovering it during a deploy:

```bash
terraform plan -detailed-exitcode -lock=false   # read-only check
# exit 0 = no changes, 1 = error, 2 = changes present (drift or unapplied code)
```

Run that on a schedule for each state and alert on exit code 2. Skipping the lock is reasonable for a plan that's never applied. If you do take the lock, keep check runs from colliding with real applies.

When drift is found, decide which side is right:

- **The code is right:** apply normally to put reality back.
- **The change was deliberate** (made during an incident, say): update the configuration to match, and use **refresh-only mode** (`terraform plan -refresh-only`, then `apply -refresh-only`) to update state and outputs to the real objects **without changing infrastructure**. The docs describe exactly this incident-reconciliation use case.

Long term, reduce drift at the source: restrict console write access in production, route emergency changes through a fast path that ends in a pull request, and tag resources as Terraform-managed.

## A checklist

- [ ] Remote backend with versioning, encryption and least-privilege access. No state in Git
- [ ] Locking on (`use_lockfile` for S3), `-lock=false` never used for applies, and applies serialized per state in CI
- [ ] State split per environment and layer
- [ ] Secrets kept out of state with ephemeral values and write-only arguments where supported, and `sensitive` used for redaction
- [ ] Scheduled `plan -detailed-exitcode` drift checks with alerts
- [ ] Deliberate out-of-band changes reconciled in code, plus `-refresh-only`

## In short

Terraform state is the binding between your code and real resources, refreshed before every run and used to compute changes. Store it remotely, versioned, encrypted and tightly scoped, and never in Git. Keep locking on (S3 now locks natively with `use_lockfile`) and force-unlock only with care. `sensitive` redacts output but still stores values, so use ephemeral values and write-only arguments to keep secrets out of state. Check for drift on a schedule with `plan -detailed-exitcode`, and reconcile deliberate changes with refresh-only mode.
