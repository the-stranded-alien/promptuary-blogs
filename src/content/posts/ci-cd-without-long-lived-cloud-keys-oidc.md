---
title: "CI/CD without long-lived cloud keys: OIDC federation from GitHub Actions to AWS and Google Cloud"
dek: "A cloud access key stored as a CI secret is a standing credential that leaks through logs, compromised dependencies and forks. OIDC federation replaces it with a token minted per job and exchanged for credentials that expire with the job. Here's how the trust works, and the claim conditions that decide whether it's actually secure."
date: 2026-03-11
topic: security
tags: [ci-cd, github-actions, aws, gcp, identity]
takeaways:
  - "With OIDC, each CI job gets a signed JWT describing the repository, branch and environment; the cloud verifies it and issues short-lived credentials, so there's no secret to steal."
  - "Security lives in the trust policy: pin the audience and an exact subject (repository plus branch or environment); a wildcard like repo:org/repo:* lets any branch or pull request assume the role."
  - "Pair each deploy role with least privilege and a protected environment, and delete the old static keys once everything has moved."
sources:
  - title: "OpenID Connect (security concepts)"
    publisher: GitHub Docs
    url: https://docs.github.com/en/actions/concepts/security/openid-connect
  - title: "Configuring OpenID Connect in Amazon Web Services"
    publisher: GitHub Docs
    url: https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws
  - title: "Workload Identity Federation"
    publisher: Google Cloud documentation
    url: https://docs.cloud.google.com/iam/docs/workload-identity-federation
---

Look at the secrets of a typical repository and you'll find `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`, or a Google service-account JSON key, created years ago and never rotated. Every workflow that runs, every third-party action it uses and every dependency that executes during the build is one step from that key. Google's docs put it plainly: service account keys "are powerful credentials, and can present a security risk if they are not managed correctly."

The alternative is **workload identity federation over OIDC**. CI doesn't *hold* a cloud credential. It proves *who it is* for each job, and the cloud issues credentials that expire with the job.

## How the exchange works

GitHub's docs describe four steps:

1. You configure a **trust relationship** in the cloud: "tokens from GitHub's OIDC provider, for these workflows, may assume this role."
2. For each job, GitHub's OIDC provider issues a **signed JWT** whose claims identify the workflow run.
3. A step requests that token and presents it to the cloud's token service.
4. The cloud verifies the signature and claims and returns a **short-lived access token**, valid for that job only.

```text
GitHub Actions job ──(OIDC JWT: repo, ref, environment)──▶ AWS STS / Google STS
                   ◀──────── short-lived cloud credentials ──────────
```

The benefits, per GitHub: no long-lived cloud secrets stored in GitHub, access managed with the cloud's own IAM, and credentials that rotate automatically because they only live for one job.

## The claims are the security boundary

The token identifies the run through claims. The ones that matter:

- `sub` (subject): repository plus context, such as `repo:octo-org/octo-repo:ref:refs/heads/main` for a branch or `repo:octo-org/octo-repo:environment:prod` for an environment.
- `aud` (audience): who the token is for.
- Others such as `environment`, `ref` and `repository` can be used in conditions too.

Everything depends on **which claims your cloud requires**. A trust policy that only checks the issuer accepts tokens from *any* repository on GitHub. A subject wildcard is also dangerous: GitHub's AWS guide shows `repo:octo-org/octo-repo:*`, which lets any branch, pull request merge ref or environment in that repository assume the role. Anyone who can push a branch, or open a PR that runs workflows, can then deploy to production.

## AWS: identity provider plus a tight trust policy

Register `https://token.actions.githubusercontent.com` as an IAM OIDC identity provider with audience `sts.amazonaws.com`, then create a deploy role trusting it:

```json
{
  "Effect": "Allow",
  "Principal": { "Federated": "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com" },
  "Action": "sts:AssumeRoleWithWebIdentity",
  "Condition": {
    "StringEquals": {
      "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
      "token.actions.githubusercontent.com:sub": "repo:acme/payments:environment:production"
    }
  }
}
```

In the workflow, grant permission to request the token and use the official action:

```yaml
permissions:
  id-token: write      # allow this job to request the OIDC token
  contents: read

jobs:
  deploy:
    environment: production
    runs-on: ubuntu-latest
    steps:
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::123456789012:role/payments-deploy
          aws-region: eu-west-1
      - run: ./deploy.sh
```

Using an **environment** in the subject, not just a branch, is the strongest pattern. GitHub environments can require reviewers, restrict which branches may deploy, and hold their own protection rules, so the cloud only trusts runs that passed those gates.

## Google Cloud: workload identity pools and attribute conditions

Google's equivalent is a **workload identity pool** with an OIDC provider for GitHub. Two pieces matter:

- **Attribute mappings** copy token claims into Google attributes using CEL expressions (for example, `attribute.repository = assertion.repository`).
- **Attribute conditions** are CEL expressions that must be true for the token to be accepted.

```text
attribute.repository == "acme/payments" && assertion.ref == "refs/heads/main"
```

Google's docs recommend limiting access with attributes and conditions, because granting a role to every identity in a pool is risky. Then grant the federated principal access to a specific service account or resource, not the whole project.

## Make the role itself small

Federation removes the stolen-key problem, not the over-privileged-role problem. A workflow that can deploy anything can still be abused by a malicious dependency *during the job*. So:

- **One role per purpose.** Separate deploy roles per service and environment, each with only the permissions that deployment needs.
- **No federation for untrusted triggers.** Don't let workflows triggered by forks or `pull_request_target` assume deploy roles. Restrict by environment or ref in the subject.
- **Pin third-party actions** to a commit SHA, since they run with access to the job's credentials.
- **Log and alert** on role assumptions in your cloud's audit trail. Unexpected subjects are a signal.

## Migration checklist

- [ ] List every static cloud credential in CI secrets, and what each is used for
- [ ] Create one federated role or service account per deployment target
- [ ] Trust policy pins audience **and** an exact subject (prefer `environment:<name>`)
- [ ] Environments protected with required reviewers and branch rules
- [ ] Workflows set `permissions: id-token: write` only on jobs that need it
- [ ] Old keys deactivated, monitored for use, then deleted
- [ ] Audit logs checked for role assumptions after the switch

## In short

OIDC federation lets CI prove who it is with a signed, per-job token and receive credentials that expire with the job, so there's no long-lived key to leak. The token's claims are your security boundary: pin the audience and an exact subject, preferably a protected environment, keep each role minimal, keep untrusted triggers away from deploy roles, and delete the static keys you no longer need.
